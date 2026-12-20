'use strict';

const { ObjectId } = require('mongodb');
const { expiredReview, funds } = require('./wallet-checkout');
const Money = require('../utils/currency');
const fingerprint = require('../utils/order-request-fingerprint');

// The issuing API alone owns the ledger. A synced receipt or balance is
// insufficient authority to create credit on a different installation.
async function readLedger(db, sale, context) {
  if (!ObjectId.isValid(String(sale.customer_id))) return null;
  const customer_id = new ObjectId(String(sale.customer_id));
  const identity = { license: sale.license, branch_id: sale.branch_id, customer_id, sale_id: sale._id };
  const rows = await db.collection('transaction').find(identity).toArray();
  const original = rows.filter(row => row.type === 'out');
  if (original.length !== 1 || original[0].amount !== sale.wallet_amount ||
      original[0].sale_total !== sale.sales_total || original[0].pending !== 0 ||
      original[0].description !== 'Add sale wallet') return null;
  const credits = (sale.items_return || []).map(row => row.returnArray)
    .filter(row => row.refund_allocation?.Wallet > 0);
  if (rows.length !== credits.length + 1 || credits.some(entry => !rows.some(row =>
    row.type === 'in' && String(row._id) === String(entry.returnObjId) &&
    row.amount === entry.refund_allocation.Wallet))) return null;
  const balance = await funds(db, context, customer_id, true);
  if (!balance) return null;
  return { ...balance, identity, debitId: original[0]._id };
}

async function inspect(db, sale, context) {
  const balance = await readLedger(db, sale, context);
  if (!balance) return null;
  const { identity } = balance;
  const { customer_id } = identity;
  // Checking availability never deletes a claim. The write repeats the
  // expiry predicate atomically, so a checkout that just bound wins.
  if (await db.collection('wallet_checkouts').findOne({
    _id: customer_id, license: sale.license, $nor: [expiredReview(new Date())],
  }, { projection: { _id: 1 } })) return { pending: true };
  return { ...balance, identity, version: fingerprint({
    buyer: String(customer_id), debit: String(balance.debitId), balance: balance.amount,
    previous: balance.buyer.lastWalletSale,
  }) };
}

async function account(db, sale, context) {
  const result = await inspect(db, sale, context);
  return result?.pending ? null : result;
}

async function reserve(db, sale, branchSettings, payload, returnId, transfer) {
  const context = { branchSettings, branchId: sale.branch_id, licenseId: sale.license };
  const current = await account(db, sale, context);
  if (!current || current.version !== payload.wallet_revision) return null;
  const { identity, buyer } = current;
  const amount = payload.refund_allocation.Wallet;
  const after = Money.fromMinor(current.amount + Money.toMinor(amount, branchSettings), branchSettings);
  // Only the internal exchange coordinator may nominate a replacement.
  // Validate its debit before committing any part of the original return.
  let debit;
  if (transfer) {
    const offer = require('./wallet-checkout').walletOffer({ partial_balance: true, balance: after },
      transfer.total, branchSettings);
    if (!offer || offer.amount !== transfer.amount || transfer.customer !== String(identity.customer_id) ||
        !(transfer.saleId instanceof ObjectId)) return null;
    debit = { sale_id: transfer.saleId, token: transfer.token ?? new ObjectId(), total: transfer.total,
      paid: transfer.total, status: 'Paid', pending: 0, amount: offer.amount, before: after,
      previous: buyer.lastWalletSale ?? null, after: Money.fromMinor(
        Money.toMinor(after, branchSettings) - Money.toMinor(offer.amount, branchSettings), branchSettings) };
  }
  const date = new Date();
  const claims = db.collection('wallet_checkouts');
  const key = { _id: identity.customer_id, license: identity.license, refund_id: returnId };
  // No expiry on bound credits. Keep uncertain results for reconciliation,
  // never take a fresh reservation or resubmit the return after a timeout.
  try {
    await claims.replaceOne({ _id: identity.customer_id, license: identity.license, ...expiredReview(date) },
      { ...key, branch_id: identity.branch_id, refund_sale_id: sale._id,
        date, amount, before: buyer.balance, after }, { upsert: true });
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
  const release = () => claims.deleteOne({ ...key, started: { $exists: false } });
  // A different wallet operation may have finished between the last read
  // and acquisition. Refuse before touching the receipt or restoring stock.
  let locked;
  try {
    locked = await funds(db, context, identity.customer_id, true);
  } catch (error) {
    await release();
    throw error;
  }
  if (!locked || locked.amount !== current.amount || locked.buyer.balance !== buyer.balance ||
      String(locked.buyer.lastWalletSale ?? '') !== String(buyer.lastWalletSale ?? '')) {
    await release();
    return null;
  }
  return {
    release,
    async complete() {
      const started = await claims.updateOne({ ...key, started: { $exists: false } },
        { $set: { started: new Date() } });
      if (!started.matchedCount) return false;
      if (amount > 0) {
        const ledger = { ...identity, _id: returnId, amount, type: 'in', pending: 0 };
        await db.collection('transaction').updateOne(ledger, { $setOnInsert: {
          ...ledger, customer_name: sale.customer_name, description: 'Sale return wallet',
          date, updated_date: date, created_date: date, transaction_image: 'category.svg',
        } }, { upsert: true });
        const result = await db.collection('customers').updateOne({
          _id: identity.customer_id, license: identity.license, is_deleted: { $ne: true },
          balance: buyer.balance, lastWalletSale: buyer.lastWalletSale ?? null,
        }, { $set: { balance: after, updated_date: date } });
        if (!result.matchedCount) return false;
      }
      if (debit) {
        // Keep ownership across the credit and debit. This bound claim never
        // expires, even when inserting the replacement loses its response.
        const bound = await claims.replaceOne({ ...key, started: { $exists: true } }, {
          _id: identity.customer_id, license: identity.license, branch_id: identity.branch_id,
          ...debit, date: new Date(),
        });
        return bound.matchedCount === 1;
      }
      return (await claims.deleteOne(key)).deletedCount === 1;
    },
  };
}

module.exports = { inspect, account, reserve, readLedger };
