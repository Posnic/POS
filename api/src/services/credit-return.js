'use strict';

const { ObjectId } = require('mongodb');
const { walletSnapshot, walletUnitConflict } = require('../helpers/customer-wallet');
const { registerRefundAllocation } = require('./register-return-balance');
const { counterPolicy, toMinor, fromMinor } = require('../utils/currency');

function check(ok) {
  if (!ok)
    throw Object.assign(new Error('Review the original wallet payment before refunding.'), {
      status: 409,
    });
}

// Internal reviewed return only. No browser-provided account, currency or
// tender determines the credit. The existing refund session owns every write.
async function inspectReturn(db, sale, options = {}, finishing) {
  check(require('./loyalty-checkout').localCounterPoints());
  const { license, branch_id, multi_payment: split } = sale;
  check(
    license &&
      branch_id &&
      ObjectId.isValid(String(sale.customer_id)) &&
      !sale._syncMeta?.src &&
      !sale.wallet_settlement &&
      !sale.payment_pending &&
      !sale.tip_amount &&
      !sale.is_deleted &&
      !sale.del_status &&
      !sale.payment_correction_pending &&
      !sale.register_review_required &&
      !sale.hold_edit_pending &&
      sale.payment_status === 'Paid'
  );
  const branch = await db.collection('branches').findOne(
    {
      _id: branch_id,
      license,
      is_deleted: { $ne: true },
      module_credit_enable: true,
    },
    options
  );
  check(branch);
  const unit = counterPolicy(branch);
  check(
    unit.currencyCode &&
      unit.currencyCode === (sale.currencyCode || sale.currency_code) &&
      unit.currencyDigits === sale.currencyDigits
  );
  const minor = (value) => toMinor(value, unit);
  const major = (value) => fromMinor(value, unit);
  const exact = (value) => Number.isFinite(value) && value > 0 && major(minor(value)) === value;
  check(
    split &&
      exact(split.Wallet) &&
      sale.wallet_amount === split.Wallet &&
      exact(sale.sales_total) &&
      Object.keys(split).every((k) => ['Wallet', 'Cash'].includes(k)) &&
      (Object.hasOwn(split, 'Cash')
        ? exact(split.Cash) && ['Cash, Wallet', 'Wallet, Cash'].includes(sale.payment_mode)
        : sale.payment_mode === 'Wallet') &&
      minor(split.Wallet) + minor(split.Cash ?? 0) === minor(sale.sales_total)
  );

  const customer_id = new ObjectId(sale.customer_id);
  const ledger = db.collection('transaction');
  const scope = { license, customer_id };
  const account = await db.collection('customers').findOne(
    {
      _id: customer_id,
      license,
      is_deleted: { $ne: true },
    },
    options
  );
  check(
    account &&
      !account._syncMeta?.src &&
      (!account.branch_id || String(account.branch_id) === String(branch_id))
  );
  check(!(await walletUnitConflict(ledger, customer_id, license, branch_id, unit, scope, options)));
  const snapshot = await walletSnapshot(ledger, customer_id, license, null, options);
  const history = account.wallet_history;
  check(
    Number.isFinite(account.balance) &&
      (!history ||
        (history.entries === snapshot.wallet_history.entries &&
          history.highest === snapshot.wallet_history.highest &&
          (history.manual_v1 === undefined ||
            history.manual_v1 === snapshot.wallet_history.manual_v1)))
  );

  const prior = sale.items_return ?? [];
  const journal = sale.return_refund_transactions ?? [];
  check(
    Array.isArray(prior) &&
      Array.isArray(journal) &&
      prior.length === journal.length &&
      (prior.length
        ? ['PartialReturn', 'FullReturn'].includes(sale.sale_process)
        : sale.sale_process === 'Add')
  );
  const entries = await ledger
    .find(
      { license, sale_id: sale._id },
      {
        ...options,
        projection: {
          type: 1,
          customer_id: 1,
          branch_id: 1,
          amount: 1,
          wallet_unit_v1: 1,
          currencyCode: 1,
          currencyDigits: 1,
          currencySymbol: 1,
          pending: 1,
          sale_total: 1,
          return_id: 1,
        },
      }
    )
    .limit(prior.length + 2)
    .toArray();
  check(
    entries.every(
      (e) =>
        String(e.customer_id) === String(customer_id) &&
        String(e.branch_id) === String(branch_id) &&
        e.wallet_unit_v1 === true &&
        e.currencyCode === unit.currencyCode &&
        e.currencyDigits === unit.currencyDigits &&
        e.pending === 0 &&
        e.sale_total === sale.sales_total
    )
  );
  const debit = entries.find((e) => e.type === 'out');
  check(debit && debit.amount === split.Wallet);
  const credits = new Map(entries.filter((e) => e !== debit).map((e) => [String(e._id), e]));
  let refunded = 0,
    missing = 0;
  function allocate(amount) {
    check(exact(amount) && refunded + minor(amount) <= minor(sale.sales_total));
    const { allocation } = registerRefundAllocation(
      { ...sale, items_return_total: major(refunded) },
      amount,
      sale.currencyDigits
    );
    check(
      allocation &&
        allocation.Wallet >= 0 &&
        (allocation.Cash ?? 0) >= 0 &&
        minor(allocation.Wallet) + minor(allocation.Cash ?? 0) === minor(amount)
    );
    refunded += minor(amount);
    return allocation;
  }
  const matches = (a, b) => a?.Wallet === b.Wallet && a.Cash === b.Cash;
  for (const [i, block] of prior.entries()) {
    const previous = block.returnArray;
    const record = journal[i];
    const share = allocate(previous.itemsTotalAmount);
    const id = String(previous.returnObjId);
    check(
      record.return_id === previous.returnId &&
        String(record.return_obj_id) === id &&
        record.amount === previous.itemsTotalAmount &&
        matches(previous.refund_allocation, share) &&
        matches(record.refund_allocation, share)
    );
    if (share.Wallet) {
      const credit = credits.get(id);
      if (!credit && record === finishing && previous.returnObjId instanceof ObjectId) {
        missing = share.Wallet;
        continue;
      }
      check(
        credit?.type === 'in' &&
          credit.amount === share.Wallet &&
          credit.return_id === previous.returnId
      );
      credits.delete(id);
    }
  }
  check(!credits.size && major(refunded) === (sale.items_return_total ?? 0));
  const balance = minor(snapshot.balance) + minor(missing);
  check(
    Number.isSafeInteger(balance) &&
      (minor(account.balance) === minor(snapshot.balance) ||
        (finishing &&
          !missing &&
          minor(account.balance) + minor(finishing.refund_allocation.Wallet) === balance))
  );
  return { allocate, matches, account, ledger, debit, scope, minor, major, missing, balance };
}

async function creditReturn(db, sale, row, review, options) {
  check(options.session?.inTransaction() && sale.sale_process !== 'FullReturn');
  const { allocate, matches, account, ledger, debit, scope, minor, major } = await inspectReturn(
    db,
    sale,
    options
  );
  const { customer_id, license } = scope;
  const allocation = allocate(row.itemsTotalAmount);
  check(matches(review, allocation));
  if (allocation.Wallet) {
    await ledger.insertOne(creditEntry(sale, row, allocation.Wallet, debit, scope), options);
    const balance = major(minor(account.balance) + minor(allocation.Wallet));
    const changed = await db
      .collection('customers')
      .updateOne(
        { _id: customer_id, license, balance: account.balance, is_deleted: { $ne: true } },
        { $set: { balance, updated_date: row.returnDate } },
        options
      );
    check(changed.matchedCount === 1);
  }
  return allocation;
}

// Match the repository's two-minute lease. Never take over another user's
// lock or release a replacement that arrived after our read.
function canResume(sale, actor) {
  const lock = sale.return_refund_lock;
  return (
    !lock ||
    (lock.locked_at instanceof Date &&
      lock.locked_at.getTime() < Date.now() - 120000 &&
      String(lock.locked_by) === String(actor) &&
      lock.signature === sale.return_refund_transactions?.at(-1)?.signature)
  );
}

// For legacy closures only. The current shift authorizes the cashier and
// device, but only the original closed shift can prove the cash posting.
async function earlierShift(db, sale, record, registerId, deviceId) {
  if (
    !record?.refund_allocation?.Wallet ||
    !record.drawer_settlement?.id ||
    !ObjectId.isValid(String(registerId)) ||
    !ObjectId.isValid(String(record.cashregister_id)) ||
    String(registerId) === String(record.cashregister_id) ||
    !deviceId ||
    deviceId === 'unknown' ||
    !(record.created_at instanceof Date) ||
    !ObjectId.isValid(String(sale.user_id)) ||
    String(record.created_by) !== String(sale.user_id)
  )
    return false;
  const { localRegister } = require('../utils/register-authority');
  const actor = new ObjectId(String(sale.user_id));
  const scope = {
    ...localRegister,
    license: sale.license,
    branch_id: sale.branch_id,
    current_user_id: actor,
    lock_device_id: deviceId,
    currencyCode: sale.currencyCode || sale.currency_code,
    currencyDigits: sale.currencyDigits,
  };
  const registers = db.collection('cashregister');
  const current = await registers.findOne(
    {
      ...scope,
      _id: new ObjectId(registerId),
      register_status: 'Opened',
    },
    { projection: { register_id: 1, register_opendate: 1 } }
  );
  if (!current?.register_id || !(current.register_opendate instanceof Date)) return false;
  return Boolean(
    await registers.findOne(
      {
        ...scope,
        _id: new ObjectId(record.cashregister_id),
        register_id: current.register_id,
        register_status: 'Closed',
        register_opendate: { $lte: record.created_at },
        register_closedate: { $gte: record.created_at, $lte: current.register_opendate },
        refund_postings: {
          $elemMatch: {
            invoice_id: sale._id,
            refund_id: record.return_id,
            amount: record.amount,
            settlement_id: record.drawer_settlement.id,
            actor,
          },
        },
      },
      { projection: { _id: 1 } }
    )
  );
}

// A standalone server cannot group the invoice, drawer and wallet in one
// transaction. Only the final recorded return can be resumed. The stable
// credit id survives a lost insert reply, and the balance is never incremented
// from a retry. Read-only receipt lookups never call this function.
async function finishReturn(
  db,
  { saleId, license, branchId, requestId, actor, registerId, token, earlierDevice }
) {
  const sales = db.collection('sales');
  const filter = {
    _id: saleId,
    license,
    branch_id: branchId,
    'refund_reconciliation_pending.wallet_ready': true,
    ...(token && { 'return_refund_lock.token': token }),
  };
  const sale = await sales.findOne(filter);
  check(sale && (token || canResume(sale, actor)));
  if (!token)
    filter.return_refund_lock = sale.return_refund_lock
      ? { $eq: sale.return_refund_lock }
      : { $exists: false };
  const record = sale.return_refund_transactions?.at(-1);
  const row = sale?.items_return?.at(-1)?.returnArray;
  check(
    record &&
      row &&
      requestId &&
      actor &&
      record.till_request_id === requestId &&
      record.return_id === sale.refund_reconciliation_pending.return_id &&
      String(record.created_by) === String(actor) &&
      String(row.cashregister_id || '') === String(record.cashregister_id || '')
  );
  if (earlierDevice) {
    check(
      !token &&
        String(sale.user_id) === String(actor) &&
        (await earlierShift(db, sale, record, registerId, earlierDevice))
    );
  } else {
    check(String(record.cashregister_id || '') === String(registerId || ''));
  }
  if (registerId && !earlierDevice) {
    check(
      record.drawer_settlement?.id &&
        (await db.collection('cashregister').findOne(
          {
            _id: new ObjectId(registerId),
            license,
            branch_id: branchId,
            ...require('../utils/register-authority').localRegister,
            register_status: 'Opened',
            current_user_id: new ObjectId(String(actor)),
            refund_postings: {
              $elemMatch: {
                invoice_id: saleId,
                refund_id: record.return_id,
                amount: record.amount,
                settlement_id: record.drawer_settlement.id,
                actor: new ObjectId(String(actor)),
              },
            },
          },
          { projection: { _id: 1 } }
        ))
    );
  }
  const { account, ledger, debit, scope, minor, major, missing, balance } = await inspectReturn(
    db,
    sale,
    {},
    record
  );
  if (missing) await ledger.insertOne(creditEntry(sale, row, missing, debit, scope));
  if (minor(account.balance) !== balance) {
    const changed = await db.collection('customers').updateOne(
      {
        _id: scope.customer_id,
        license,
        is_deleted: { $ne: true },
        balance: account.balance,
      },
      { $set: { balance: major(balance), updated_date: new Date() } }
    );
    check(changed.matchedCount === 1);
  }
  // Require complete debit, credits and customer snapshot before publishing
  // success, including after an interrupted balance write.
  await inspectReturn(db, sale);
  const saved = await sales.updateOne(
    {
      ...filter,
      'refund_reconciliation_pending.return_id': record.return_id,
      return_refund_transactions: { $eq: sale.return_refund_transactions },
      ...require('../utils/refund-version').writeFilter(sale),
    },
    {
      $unset: { refund_reconciliation_pending: '', return_refund_lock: '' },
      $currentDate: { updated_date: true },
    }
  );
  check(saved.matchedCount === 1);
  return {
    return_id: record.return_id,
    return_amount: record.amount,
    refund_allocation: record.refund_allocation,
    ...(earlierDevice && { earlierShift: true }),
  };
}

function creditEntry(sale, row, amount, debit, scope) {
  return {
    ...scope,
    _id: row.returnObjId,
    branch_id: sale.branch_id,
    sale_id: sale._id,
    return_id: row.returnId,
    type: 'in',
    amount,
    pending: 0,
    sale_total: sale.sales_total,
    currencyCode: debit.currencyCode,
    currencyDigits: debit.currencyDigits,
    currencySymbol: debit.currencySymbol,
    wallet_unit_v1: true,
    description: 'Sale return',
    updated_date: row.returnDate,
  };
}

async function prepareReturn(db, sale, row, review) {
  const { allocate, matches } = await inspectReturn(db, sale);
  const allocation = allocate(row.itemsTotalAmount);
  check(matches(review, allocation));
  return allocation;
}

async function reviewReturn(db, sale) {
  try {
    const { allocate } = await inspectReturn(db, sale);
    return allocate;
  } catch (error) {
    if (error.status !== 409) throw error;
  }
}

module.exports = {
  creditReturn,
  reviewReturn,
  prepareReturn,
  finishReturn,
  canResume,
  earlierShift,
};
