'use strict';

const { ObjectId } = require('mongodb');

// Keep this process's posts, removals and bill submissions for one wallet in
// order. A different customer can proceed immediately. This is not a lock
// across independent installations or API processes.
const writes = new Map();
async function withWalletWrite(license, customerId, operation) {
  if (!customerId) return operation();
  const key = String(license).toLowerCase() + '/' + String(customerId).toLowerCase();
  const previous = writes.get(key);
  let release;
  const current = new Promise(resolve => { release = resolve; });
  writes.set(key, current);
  try {
    if (previous) await previous;
    return await operation();
  } finally {
    release();
    if (writes.get(key) === current) writes.delete(key);
  }
}

async function walletSnapshot(transactionCollection, customerId, license, branchId, options = {}) {
  // Sale-linked entries have their own lifecycle. Track only manual wallet
  // entries here, in the same pass that calculates the full customer balance.
  const standalone = { $eq: [{ $ifNull: ['$sale_id', ''] }, ''] };
  const aggregateResult = await transactionCollection
    .aggregate([
      {
        $match: {
          customer_id: new ObjectId(customerId),
          license,
          ...(branchId ? { branch_id: new ObjectId(branchId) } : {}),
        },
      },
      {
        $group: {
          _id: null,
          entries: { $sum: { $cond: [standalone, 1, 0] } },
          highest: { $max: { $cond: [standalone, '$_id', null] } },
          totalIn: {
            $sum: { $cond: [{ $eq: ['$type', 'in'] }, '$amount', 0] },
          },
          totalOut: {
            $sum: { $cond: [{ $eq: ['$type', 'out'] }, '$amount', 0] },
          },
        },
      },
      {
        $addFields: {
          balance: { $subtract: ['$totalIn', '$totalOut'] },
        },
      },
    ], options)
    .toArray();
  const { balance = 0, entries = 0, highest } = aggregateResult[0] || {};
  return { balance, wallet_history: { entries, highest: highest == null ? null : String(highest) } };
}

// Customer snapshots travel between tills without the wallet history. Never
// rebuild a synced balance from a local ledger that disagrees with it.
async function walletMismatch(customer, transactions, license) {
  if (customer._syncMeta?.src == null) return false;
  const stored = Number(customer.balance ?? 0);
  const local = await walletSnapshot(transactions, customer._id, license);
  if (!Number.isFinite(stored) || stored !== local.balance) return true;
  // Older senders only supplied a balance. Newer snapshots also catch
  // offsetting entries missing on a peer. Equality cannot prove full parity.
  const expected = customer.wallet_history;
  return expected !== undefined && (expected?.entries !== local.wallet_history.entries ||
    expected?.highest !== local.wallet_history.highest);
}

module.exports = { walletSnapshot, walletMismatch, withWalletWrite };
