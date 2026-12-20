'use strict';

const { ObjectId } = require('mongodb');
const { SALE_STATUS } = require('../constants');
const Money = require('../utils/currency');
const { withBranchScope } = require('./branch-scope');
const { scopeBranch } = require('./data-sharing');

const changed = 'Check the customer wallet and review the payment again.';
const busy = 'A wallet payment is pending. Check the previous sale before paying again.';

async function funds(db, context, id, allowZero = false) {
  const license = new ObjectId(context.licenseId);
  const branch = await scopeBranch('customers', new ObjectId(context.branchId), context);
  const match = withBranchScope({ _id: id, license, is_deleted: { $ne: true } }, branch);
  const buyer = await db.collection('customers').findOne(match, {
    projection: { balance: 1, partial_balance: 1, lastWalletSale: 1 },
  });
  if (!buyer || ![true, 'true'].includes(buyer.partial_balance) || !(buyer.balance > 0 || (allowZero && buyer.balance === 0))) return null;
  // Match the customer account screen: the ledger is customer-wide within
  // this license. Never substitute currentBalance, points or outstanding debt.
  const [row] = await db.collection('transaction').aggregate([
    { $match: { customer_id: id, license, type: { $in: ['in', 'out'] } } },
    { $group: { _id: null, total: { $sum: { $cond: [
      { $eq: ['$type', 'in'] }, '$amount', { $multiply: [-1, '$amount'] },
    ] } } } },
  ]).toArray();
  const money = context.branchSettings;
  const amount = Money.toMinor(buyer.balance, money);
  if (!row || amount < (allowZero ? 0 : 1) || amount !== Money.toMinor(row.total, money)) return null;
  return { amount, buyer };
}

function walletOffer(buyer, due, money) {
  if (![true, 'true'].includes(buyer?.partial_balance) || !(buyer.balance > 0) || !(due > 0)) return;
  const fundsMinor = Money.toMinor(buyer.balance, money);
  const total = Money.toMinor(due, money);
  const debit = Math.min(total, fundsMinor);
  if (debit <= 0 || Money.fromMinor(total, money) !== due) return;
  return {
    available: Money.fromMinor(fundsMinor, money),
    amount: Money.fromMinor(debit, money),
    remaining: Money.fromMinor(total - debit, money),
  };
}

// A crashed checkout can leave a short-lived review. An attached sale or
// refund remains protected even if a legacy row still carries a deadline.
function expiredReview(date) {
  return {
    expires: { $lte: date }, token: { $type: 'objectId' }, request: { $type: 'string' },
    sale_id: { $exists: false }, refund_id: { $exists: false },
    refund_sale_id: { $exists: false }, started: { $exists: false },
  };
}

function walletCheckout(db, context, data) {
  const license = new ObjectId(context.licenseId);
  const branch_id = new ObjectId(context.branchId);
  const money = context.branchSettings;
  const id = ObjectId.isValid(String(data.customer_id)) ? new ObjectId(data.customer_id) : null;
  const claims = db.collection('wallet_checkouts');
  const token = new ObjectId();
  const key = { _id: id, license, branch_id, token };
  let acquired = false, bound = false;
  return {
    async reserve(doc, due) {
      const paid = Number(data.partial_balance);
      if (!id || !data.idempotencyKey || !['Paid', 'Partialy Paid'].includes(doc.payment_status) ||
          ![true, 'true'].includes(data.partial_check) || data.unpaid === 'true' ||
          !Number.isFinite(due) || due <= 0 || due !== doc.sales_total ||
          !Number.isFinite(paid) || paid <= 0 || paid > due || Number(data.sales_total) !== due ||
          Money.fromMinor(Money.toMinor(paid, money), money) !== paid ||
          (paid === due) !== (doc.payment_status === 'Paid')) return changed;
      try {
        const date = new Date();
        // Only an abandoned, unbound review can be replaced. Binding checks
        // the owner token again before any sale can be inserted.
        await claims.replaceOne(
          { _id: id, license, ...expiredReview(date) },
          { ...key, request: data.idempotencyKey, date, expires: new Date(date.getTime() + 120000) },
          { upsert: true }
        );
        acquired = true;
      } catch (error) {
        if (error.code !== 11000) throw error;
        const prior = await claims.findOne({ _id: id, license });
        if (!prior || prior.request === data.idempotencyKey) throw new Error(busy, { cause: error });
        return busy;
      }
      const account = await funds(db, context, id);
      if (!account) return changed;
      const offer = walletOffer(account.buyer, due, money);
      if (!offer || data.wallet_amount !== offer.amount || Number(data.customer_current_balance) !== offer.available)
        return changed;
      const debit = offer.amount;
      const amount = Money.toMinor(debit, money);
      const methods = data.multi_payment;
      if (!methods || Array.isArray(methods) || typeof methods !== 'object' ||
          Object.hasOwn(methods, 'Wallet') || Object.values(methods).some(value =>
            typeof value !== 'number' || !Number.isFinite(value) || value <= 0 ||
            Money.fromMinor(Money.toMinor(value, money), money) !== value)) return changed;
      const tender = Object.values(methods).reduce((sum, value) => sum + Money.toMinor(value, money), 0);
      if (amount + tender !== Money.toMinor(paid, money)) return changed;
      const pending = Money.fromMinor(Money.toMinor(due, money) - Money.toMinor(paid, money), money);
      doc.payment_pending = pending;
      doc.wallet_amount = debit;
      doc.multi_payment = data.multi_payment = { ...methods, Wallet: debit };
      doc.payment_mode = data.payment_mode = Object.keys(doc.multi_payment).join(', ');
      const priced = await claims.updateOne(key, { $set: {
        before: account.buyer.balance, previous: account.buyer.lastWalletSale ?? null,
        after: Money.fromMinor(account.amount - amount, money), amount: debit, total: due, pending, paid, status: doc.payment_status,
      } });
      if (!priced.matchedCount) throw Error(busy);
    },
    async bind(doc) {
      doc._id ??= new ObjectId();
      const result = await claims.updateOne({
        ...key, sale_id: { $exists: false }, amount: doc.wallet_amount, total: doc.sales_total,
      }, { $set: { sale_id: doc._id }, $unset: { expires: '' } });
      if (!result.matchedCount) throw Error(busy);
      bound = true;
    },
    async insertFailed(error, saleId) {
      if (!bound || !saleId || (error.code !== 11000 && error.name !== 'ValidationError')) return;
      if (!await db.collection('sales').findOne({ _id: saleId, license, branch_id }))
        await claims.deleteOne({ ...key, sale_id: saleId });
    },
    async release() {
      if (acquired && !bound) await claims.deleteOne({ ...key, sale_id: { $exists: false } });
    },
  };
}

async function finishWallet(db, context, saleId) {
  const license = new ObjectId(context.licenseId);
  const branch_id = new ObjectId(context.branchId);
  const sale_id = new ObjectId(saleId);
  const sale = await db.collection('sales').findOne({ _id: sale_id, license, branch_id });
  if (!sale || !sale.customer_id) throw Error(busy);
  if (!sale.wallet_amount) return; // A historical sale did not apply the wallet.
  const customer_id = new ObjectId(sale.customer_id);
  const claims = db.collection('wallet_checkouts');
  const claim = await claims.findOne({ _id: customer_id, license, branch_id, sale_id });
  if (!claim) return;
  if (sale.payment_status !== claim.status || sale.is_deleted || sale.wallet_amount !== claim.amount ||
      [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED].includes(sale.status) ||
      sale.partial_balance !== claim.paid || sale.payment_pending !== claim.pending ||
      sale.sales_total !== claim.total || sale.multi_payment?.Wallet !== claim.amount) throw Error(busy);
  const row = { _id: claim.token, sale_id, license, branch_id, customer_id,
    amount: claim.amount, type: 'out', pending: claim.pending, sale_total: claim.total };
  await db.collection('transaction').updateOne(row, { $setOnInsert: {
    ...row, customer_name: sale.customer_name, description: 'Add sale wallet',
    date: claim.date, updated_date: claim.date, created_date: claim.date, transaction_image: 'category.svg',
  } }, { upsert: true });
  const customers = db.collection('customers');
  const selector = { _id: customer_id, license, is_deleted: { $ne: true } };
  const change = await customers.updateOne({
    ...selector, balance: claim.before, lastWalletSale: claim.previous,
  }, { $set: { balance: claim.after, lastWalletSale: sale_id, updated_date: claim.date } });
  if (!change.matchedCount && !await customers.findOne({ ...selector, lastWalletSale: sale_id }))
    throw Error(busy);
  await claims.deleteOne({ _id: customer_id, token: claim.token, sale_id, license, branch_id });
  return claim.after;
}

module.exports = { expiredReview, funds, walletCheckout, finishWallet, walletOffer };
