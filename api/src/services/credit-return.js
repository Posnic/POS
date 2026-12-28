'use strict';

const { ObjectId } = require('mongodb');
const { walletSnapshot, walletUnitConflict } = require('../helpers/customer-wallet');
const { registerRefundAllocation } = require('./register-return-balance');
const { counterPolicy, toMinor, fromMinor } = require('../utils/currency');

function check(ok) {
  if (!ok) throw Object.assign(new Error('Review the original wallet payment before refunding.'), { status: 409 });
}

// Internal reviewed return only. No browser-provided account, currency or
// tender determines the credit. The existing refund session owns every write.
async function inspectReturn(db, sale, options = {}) {
  check(require('./loyalty-checkout').localCounterPoints());
  const { license, branch_id, multi_payment: split } = sale;
  check(license && branch_id && ObjectId.isValid(String(sale.customer_id)) &&
    !sale._syncMeta?.src && !sale.wallet_settlement && !sale.payment_pending &&
    !sale.tip_amount && !sale.is_deleted && !sale.del_status && !sale.payment_correction_pending &&
    !sale.register_review_required && !sale.hold_edit_pending && sale.payment_status === 'Paid');
  const branch = await db.collection('branches').findOne({
    _id: branch_id, license, is_deleted: { $ne: true }, module_credit_enable: true,
  }, options);
  check(branch);
  const unit = counterPolicy(branch);
  check(unit.currencyCode && unit.currencyCode === (sale.currencyCode || sale.currency_code) &&
    unit.currencyDigits === sale.currencyDigits);
  const minor = value => toMinor(value, unit);
  const major = value => fromMinor(value, unit);
  const exact = value => Number.isFinite(value) && value > 0 && major(minor(value)) === value;
  check(split && exact(split.Wallet) && sale.wallet_amount === split.Wallet &&
    exact(sale.sales_total) && Object.keys(split).every(k => ['Wallet', 'Cash'].includes(k)) &&
    (Object.hasOwn(split, 'Cash') ? exact(split.Cash) && ['Cash, Wallet', 'Wallet, Cash'].includes(sale.payment_mode)
      : sale.payment_mode === 'Wallet') &&
    minor(split.Wallet) + minor(split.Cash ?? 0) === minor(sale.sales_total));

  const customer_id = new ObjectId(sale.customer_id);
  const ledger = db.collection('transaction');
  const scope = { license, customer_id };
  const account = await db.collection('customers').findOne({
    _id: customer_id, license, is_deleted: { $ne: true },
  }, options);
  check(account && !account._syncMeta?.src && (!account.branch_id || String(account.branch_id) === String(branch_id)));
  check(!await walletUnitConflict(ledger, customer_id, license, branch_id, unit, scope, options));
  const snapshot = await walletSnapshot(ledger, customer_id, license, null, options);
  const history = account.wallet_history;
  check(Number.isFinite(account.balance) && minor(snapshot.balance) === minor(account.balance) &&
    (!history || (history.entries === snapshot.wallet_history.entries &&
      history.highest === snapshot.wallet_history.highest &&
      (history.manual_v1 === undefined || history.manual_v1 === snapshot.wallet_history.manual_v1))));

  const prior = sale.items_return ?? [];
  const journal = sale.return_refund_transactions ?? [];
  check(Array.isArray(prior) && Array.isArray(journal) && prior.length === journal.length &&
    (prior.length ? ['PartialReturn', 'FullReturn'].includes(sale.sale_process) : sale.sale_process === 'Add'));
  const entries = await ledger.find({ license, sale_id: sale._id }, {
    ...options, projection: { type: 1, customer_id: 1, branch_id: 1, amount: 1, wallet_unit_v1: 1,
      currencyCode: 1, currencyDigits: 1, currencySymbol: 1, pending: 1, sale_total: 1, return_id: 1 },
  }).limit(prior.length + 2).toArray();
  check(entries.every(e => String(e.customer_id) === String(customer_id) && String(e.branch_id) === String(branch_id) &&
    e.wallet_unit_v1 === true && e.currencyCode === unit.currencyCode && e.currencyDigits === unit.currencyDigits &&
    e.pending === 0 && e.sale_total === sale.sales_total));
  const debit = entries.find(e => e.type === 'out');
  check(debit && debit.amount === split.Wallet);
  const credits = new Map(entries.filter(e => e !== debit).map(e => [String(e._id), e]));
  let refunded = 0;
  function allocate(amount) {
    check(exact(amount) && refunded + minor(amount) <= minor(sale.sales_total));
    const { allocation } = registerRefundAllocation({ ...sale, items_return_total: major(refunded) },
      amount, sale.currencyDigits);
    check(allocation && allocation.Wallet >= 0 && (allocation.Cash ?? 0) >= 0 &&
      minor(allocation.Wallet) + minor(allocation.Cash ?? 0) === minor(amount));
    refunded += minor(amount);
    return allocation;
  }
  const matches = (a, b) => a?.Wallet === b.Wallet && a.Cash === b.Cash;
  for (const [i, block] of prior.entries()) {
    const previous = block.returnArray;
    const record = journal[i];
    const share = allocate(previous.itemsTotalAmount);
    const id = String(previous.returnObjId);
    check(record.return_id === previous.returnId && String(record.return_obj_id) === id &&
      record.amount === previous.itemsTotalAmount && matches(previous.refund_allocation, share) &&
      matches(record.refund_allocation, share));
    if (share.Wallet) {
      const credit = credits.get(id);
      check(credit?.type === 'in' && credit.amount === share.Wallet && credit.return_id === previous.returnId);
      credits.delete(id);
    }
  }
  check(!credits.size && major(refunded) === (sale.items_return_total ?? 0));
  return { allocate, matches, account, ledger, debit, scope, minor, major };
}

async function creditReturn(db, sale, row, review, options) {
  check(options.session?.inTransaction() && sale.sale_process !== 'FullReturn');
  const { allocate, matches, account, ledger, debit, scope, minor, major } =
    await inspectReturn(db, sale, options);
  const { customer_id, license } = scope;
  const branch_id = sale.branch_id;
  const allocation = allocate(row.itemsTotalAmount);
  check(matches(review, allocation));
  if (allocation.Wallet) {
    await ledger.insertOne({
      ...scope, _id: row.returnObjId, branch_id, sale_id: sale._id, return_id: row.returnId,
      type: 'in', amount: allocation.Wallet, pending: 0, sale_total: sale.sales_total,
      currencyCode: debit.currencyCode, currencyDigits: debit.currencyDigits, currencySymbol: debit.currencySymbol,
      wallet_unit_v1: true, description: 'Sale return', updated_date: row.returnDate,
    }, options);
    const balance = major(minor(account.balance) + minor(allocation.Wallet));
    const changed = await db.collection('customers').updateOne(
      { _id: customer_id, license, balance: account.balance, is_deleted: { $ne: true } },
      { $set: { balance, updated_date: row.returnDate } }, options);
    check(changed.matchedCount === 1);
  }
  return allocation;
}

// Only offer a credit when the database can also commit the drawer and stock.
async function reviewReturn(db, sale) {
  const topology = db.client?.topology?.description;
  if (topology?.type !== 'Sharded' &&
      ![...(topology?.servers?.values() || [])].some(server => server.type === 'RSPrimary')) return;
  try {
    const { allocate } = await inspectReturn(db, sale);
    return allocate;
  } catch (error) {
    if (error.status !== 409) throw error;
  }
}

module.exports = { creditReturn, reviewReturn };
