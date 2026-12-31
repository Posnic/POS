'use strict';

const { createHash } = require('node:crypto');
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
  const current = new Promise((resolve) => {
    release = resolve;
  });
  writes.set(key, current);
  try {
    if (previous) await previous;
    return await operation();
  } finally {
    release();
    if (writes.get(key) === current) writes.delete(key);
  }
}

// Compare the financial identity of manual entries, independent of arrival
// order. Stream only the required fields, never attachment bytes or notes.
// This is a consistency check, not permission to merge or replay a payment.
async function manualDigest(collection, customerId, license, options) {
  const rows = collection.find(
    {
      customer_id: new ObjectId(customerId),
      license,
      sale_id: { $in: ['', null] },
    },
    {
      ...options,
      projection: { _id: 1, branch_id: 1, type: 1, amount: 1 },
      sort: { _id: 1 },
      batchSize: 512,
    }
  );
  const hash = createHash('sha256');
  for await (const row of rows) {
    hash.update(
      JSON.stringify([
        String(row._id),
        row.branch_id == null ? null : String(row.branch_id),
        row.type,
        row.amount,
      ]) + '\n'
    );
  }
  return hash.digest('hex');
}

async function walletTotals(transactionCollection, customerId, license, branchId, options = {}) {
  // Sale-linked entries have their own lifecycle. Track only manual wallet
  // entries here, in the same pass that calculates the full customer balance.
  const standalone = { $eq: [{ $ifNull: ['$sale_id', ''] }, ''] };
  const aggregateResult = await transactionCollection
    .aggregate(
      [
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
      ],
      options
    )
    .toArray();
  const { balance = 0, entries = 0, highest } = aggregateResult[0] || {};
  return {
    balance,
    wallet_history: { entries, highest: highest == null ? null : String(highest) },
  };
}

async function walletSnapshot(collection, customerId, license, branchId, options = {}) {
  const snapshot = await walletTotals(collection, customerId, license, branchId, options);
  // Branch-only reads check available funds. Only the full customer record
  // carries a history reference shared with other tills.
  if (!branchId && snapshot.wallet_history.entries) {
    snapshot.wallet_history.manual_v1 = await manualDigest(
      collection,
      customerId,
      license,
      options
    );
  }
  return snapshot;
}

// A deposit can reach the originating till before its customer snapshot.
// The customer can still have no remote source at this point. Check any
// wallet with a stored history reference, including a known empty history.
function needsWalletCheck(customer) {
  return customer._syncMeta?.src != null || customer.wallet_history !== undefined;
}

async function walletMismatch(customer, transactions, license) {
  if (!needsWalletCheck(customer)) return false;
  const stored = Number(customer.balance ?? 0);
  const local = await walletTotals(transactions, customer._id, license);
  if (!Number.isFinite(stored) || stored !== local.balance) return true;
  // Older senders only supplied a balance. Newer snapshots also catch
  // offsetting entries missing on a peer. Equality cannot prove full parity.
  const expected = customer.wallet_history;
  if (expected === undefined) return false;
  if (
    expected?.entries !== local.wallet_history.entries ||
    expected?.highest !== local.wallet_history.highest
  )
    return true;
  if (expected.manual_v1 === undefined) return false;
  return expected.manual_v1 !== (await manualDigest(transactions, customer._id, license));
}

// Read the authorized outlet once per page or settlement, independent of
// the browser cache. Never use the requested bill amount to infer a currency.
async function walletCurrency(branches, branchId, license) {
  const branch = await branches.findOne(
    { _id: new ObjectId(branchId), license, is_deleted: { $ne: true } },
    {
      projection: {
        currency: 1,
        currency_type: 1,
        currency_text: 1,
        currency_value: 1,
        currencyCode: 1,
        currency_code: 1,
        currencySymbol: 1,
        currency_symbol: 1,
        currencyDigits: 1,
        currency_digits: 1,
      },
    }
  );
  if (!branch) return null;
  const { currencyCode, currencyDigits } = require('../utils/currency').counterPolicy(branch);
  const { currency_type } = require('../utils/currency-label').checkoutCurrency(branch);
  return { currencyCode, currencyDigits, currencySymbol: currency_type };
}

// A deposit in another currency cannot fund a sale in this outlet.
// Check stamped units and unresolved older funds. Never backfill old rows
// from the outlet's current currency or take currency data from a form.
async function walletUnitConflict(...args) {
  return Boolean(await inspectWalletUnits(false, ...args));
}

// Return only display-safe units from one conflicting entry, never ledger data.
function walletUnitDifference(...args) {
  return inspectWalletUnits(true, ...args);
}

async function inspectWalletUnits(
  review,
  collection,
  customerId,
  license,
  branchId,
  outlet,
  filters,
  options = {}
) {
  if (!outlet) return {};
  const scope = filters || {
    customer_id: new ObjectId(customerId),
    license,
    branch_id: new ObjectId(branchId),
  };
  const different = {
    wallet_unit_v1: true,
    $or: [
      { currencyCode: { $ne: outlet.currencyCode } },
      { currencyDigits: { $ne: outlet.currencyDigits } },
      ...(!outlet.currencyCode ? [{ currencySymbol: { $ne: outlet.currencySymbol } }] : []),
    ],
  };
  const legacy = { wallet_unit_v1: { $ne: true }, amount: { $ne: 0 } };
  const fields = {
    ...options,
    projection: { wallet_unit_v1: 1, currencyCode: 1, currencyDigits: 1, _id: 0 },
  };
  let conflict = await collection.findOne({ $and: [scope], $or: [different, legacy] }, fields);
  // A stamped conflict already blocks checkout. For the owner's report,
  // check unresolved deposits before offering any indicative exchange rate,
  // regardless of which matching document the database returned first.
  if (conflict && (review || conflict.wallet_unit_v1 !== true)) {
    // Never assign today's currency to an old balance. Fully offset historical
    // entries can stay archived. Do not offset amounts across different outlets.
    const sum = (type) => ({
      $sum: {
        $cond: [
          { $eq: ['$type', type] },
          { $convert: { input: '$amount', to: 'decimal', onError: null } },
          0,
        ],
      },
    });
    const unresolved = await collection
      .aggregate(
        [
          { $match: { $and: [scope, legacy] } },
          {
            $group: {
              _id: '$branch_id',
              invalid: {
                $max: {
                  $cond: [
                    {
                      $and: [
                        { $in: ['$type', ['in', 'out']] },
                        { $isNumber: '$amount' },
                        { $gte: ['$amount', 0] },
                      ],
                    },
                    0,
                    1,
                  ],
                },
              },
              incoming: sum('in'),
              outgoing: sum('out'),
            },
          },
          { $match: { $or: [{ invalid: 1 }, { $expr: { $ne: ['$incoming', '$outgoing'] } }] } },
          { $limit: 1 },
          { $project: { _id: 0, invalid: 1 } },
        ],
        options
      )
      .toArray();
    if (unresolved.length)
      return {
        unverified: true,
        entry: { code: null, digits: null },
        outlet: displayWalletUnit(outlet),
      };
    if (conflict.wallet_unit_v1 !== true)
      conflict = await collection.findOne({ $and: [scope, different] }, fields);
  }
  if (!conflict) return null;
  return { entry: displayWalletUnit(conflict), outlet: displayWalletUnit(outlet) };
}

function displayWalletUnit({ currencyCode, currencyDigits }) {
  return {
    code: typeof currencyCode === 'string' && /^[A-Z]{3}$/.test(currencyCode) ? currencyCode : null,
    digits:
      Number.isInteger(currencyDigits) && currencyDigits >= 0 && currencyDigits <= 4
        ? currencyDigits
        : null,
  };
}

// Historical amounts without a recorded precision use the existing bill
// snapshot rule (hundredths). A bare symbol cannot prove a different ISO code.
function walletBillCurrency(bill, outlet) {
  // Mongoose exposes fields through accessors. Copy the currency fields
  // explicitly so an edit sees the same snapshot as a native ledger read.
  const code = bill.currencyCode || bill.currency_code;
  const digits = bill.currencyDigits ?? bill.currency_digits;
  const saved = require('../utils/currency').snapshot({
    currencyCode: code,
    currencyDigits: digits,
    currencySymbol: bill.currencySymbol ?? bill.currency_symbol,
    currency: bill.currency,
    currency_type: bill.currency_type,
    currency_text: bill.currency_text,
  });
  const symbol = saved.currencySymbol;
  const currencyChanged =
    !outlet ||
    (!!code && code !== saved.currencyCode) ||
    (digits != null && digits !== saved.currencyDigits) ||
    saved.currencyDigits !== outlet.currencyDigits ||
    (saved.currencyCode
      ? saved.currencyCode !== outlet.currencyCode
      : !!symbol && symbol !== outlet.currencySymbol);
  return {
    currencyCode: saved.currencyCode,
    currencyDigits: saved.currencyDigits,
    currencySymbol: symbol,
    currencyChanged,
  };
}

// Direct checkout and later bill settlement use the same branch ledger.
// Preview only at tender review. Reuse the same eligibility, precision,
// snapshot and available-funds checks that run again before posting.
async function counterWalletOffer(db, { license, branchId, customer, currency, total, onHold }) {
  const money = require('../utils/currency');
  const available = customer?.balance;
  if (!Number.isFinite(available) || available <= 0 || !Number.isFinite(total) || total <= 0)
    return null;
  const units = money.toMinor(total, currency);
  if (!Number.isSafeInteger(units) || money.fromMinor(units, currency) !== total) return null;
  const plan = await checkoutWallet(db, {
    license,
    branchId,
    customerId: customer._id,
    displayed: available,
    currency,
    total,
    paid: total,
    onHold,
  });
  if (!plan) return null;
  return {
    available,
    amount: plan.amount,
    remaining: money.fromMinor(units - money.toMinor(plan.amount, currency), currency),
    currency: currency.currencyCode,
    digits: currency.currencyDigits,
  };
}

// The amount displayed by the till is a freshness check, never a grant.
async function checkoutWallet(
  db,
  { license, branchId, customerId, displayed, currency, sale, total, paid, onHold }
) {
  // A preview may explain a hold without exposing any ledger entries.
  const held = (reason) => {
    onHold?.(reason);
    return null;
  };
  if (
    !ObjectId.isValid(String(customerId)) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    !Number.isFinite(paid) ||
    paid <= 0
  )
    return null;
  const outlet = await walletCurrency(db.collection('branches'), branchId, license);
  if (
    !outlet ||
    !(outlet.currencyCode || outlet.currencySymbol) ||
    walletBillCurrency(currency, outlet).currencyChanged ||
    (sale && walletBillCurrency(sale, outlet).currencyChanged)
  )
    return held('currency');
  const key = { _id: new ObjectId(customerId), license, is_deleted: { $ne: true } };
  const customer = await db.collection('customers').findOne(key, {
    projection: { balance: 1, wallet_history: 1, '_syncMeta.src': 1 },
  });
  const ledger = db.collection('transaction');
  if (!customer) return null;
  if (await walletMismatch(customer, ledger, license)) return held('history');
  // Preserving a payment on an edit spends no new credit. Still check the
  // original bill and any recorded units without assigning a legacy currency.
  const recordedOnly =
    sale?.wallet_amount > 0
      ? { customer_id: key._id, license, branch_id: branchId, wallet_unit_v1: true }
      : undefined;
  if (await walletUnitConflict(ledger, customerId, license, branchId, outlet, recordedOnly))
    return held('currency');
  const money = require('../utils/currency');
  // Classic hides the checkbox after credit has been collected. An edit
  // must neither spend today's available balance nor undo the old payment.
  if (sale?.wallet_amount > 0) {
    const amount = Number(sale.wallet_amount);
    const received = Number(sale.partial_balance ?? sale.paid_amount);
    if (
      String(sale.customer_id) !== String(customerId) ||
      String(sale.branch_id) !== String(branchId) ||
      String(sale.license) !== String(license) ||
      !Number.isFinite(received) ||
      received < amount ||
      paid < received ||
      paid > total ||
      money.fromMinor(money.toMinor(amount, outlet), outlet) !== amount
    )
      return null;
    const entries = await ledger
      .find(
        { sale_id: sale._id, license, branch_id: branchId },
        {
          projection: { customer_id: 1, type: 1, amount: 1, pending: 1, sale_total: 1 },
        }
      )
      .limit(2)
      .toArray();
    const [entry] = entries;
    if (
      entries.length !== 1 ||
      entry.type !== 'out' ||
      entry.amount !== amount ||
      String(entry.customer_id) !== String(customerId)
    )
      return null;
    return {
      preserved: true,
      amount,
      entryId: entry._id,
      previous: amount,
      pending: entry.pending,
      saleTotal: entry.sale_total,
    };
  }
  const available = (await walletSnapshot(ledger, customerId, license, branchId)).balance;
  const units = money.toMinor(available, outlet);
  if (
    !Number.isFinite(customer.balance) ||
    units <= 0 ||
    money.fromMinor(units, outlet) !== Number(displayed) ||
    money.toMinor(customer.balance, outlet) !== units
  )
    return null;
  const amount = Math.min(units, money.toMinor(total, outlet));
  if (amount <= 0 || amount > money.toMinor(paid, outlet)) return null;
  // An edit replaces a pre-existing debit. Do not create a second one or
  // silently transfer it to another customer.
  let previous = 0,
    entryId;
  if (sale) {
    const entry = await ledger.findOne({
      sale_id: sale._id,
      license,
      branch_id: branchId,
      customer_id: key._id,
      type: 'out',
    });
    if (!entry || entry.amount !== (sale.wallet_amount ?? 0) || entry.amount < 0) return null;
    entryId = entry._id;
    previous = money.toMinor(entry.amount, outlet);
  }
  return {
    outlet,
    entryId,
    previous: money.fromMinor(previous, outlet),
    amount: money.fromMinor(amount, outlet),
    filter: { ...key, balance: customer.balance },
    remaining: money.fromMinor(units + previous - amount, outlet),
  };
}

// Settlement debits may share the sale's _id. Retain the original entry
// inside the sale backup, never as a competing recycle_bin document.
async function settlementForRemoval(db, sale) {
  const { license, branch_id, customer_id, wallet_settlement } = sale;
  const conflict = () =>
    Object.assign(new Error('Check the original wallet before deleting this sale.'), {
      statusCode: 409,
    });
  if (!license || !branch_id || !customer_id || !(wallet_settlement?.amount > 0)) throw conflict();
  const ledger = db.collection('transaction');
  const scope = { license, branch_id, customer_id, sale_id: sale._id };
  const entries = await ledger.find(scope).limit(2).toArray();
  const entry = entries[0];
  const total = wallet_settlement.total_debit ?? wallet_settlement.amount;
  if (
    wallet_settlement.total_debit != null &&
    (total !== sale.wallet_amount ||
      total < wallet_settlement.amount ||
      String(entry?._id) !== String(wallet_settlement.debit_id))
  )
    throw conflict();
  if (
    entries.length !== 1 ||
    entry.type !== 'out' ||
    entry.amount !== total ||
    !(entry.updated_date instanceof Date) ||
    +entry.updated_date !== +wallet_settlement.at
  )
    throw conflict();
  const owner = await db
    .collection('customers')
    .findOne({ _id: customer_id, license, is_deleted: { $ne: true } });
  if (!owner || (await walletMismatch(owner, ledger, license))) throw conflict();
  return entry;
}

async function reverseSettlement(db, sale, entry) {
  const { license, branch_id, customer_id } = sale;
  return withWalletWrite(license, customer_id, async () => {
    const ledger = db.collection('transaction');
    const writeTogether = require('../utils/write-stock-movement');
    await writeTogether(async (options) => {
      const result = await ledger.deleteOne(
        {
          _id: entry._id,
          license,
          branch_id,
          customer_id,
          sale_id: sale._id,
          type: 'out',
          amount: entry.amount,
          updated_date: entry.updated_date,
        },
        options
      );
      if (result.deletedCount !== 1) throw Error('order_changed');
      const balance = await walletSnapshot(ledger, customer_id, license, null, options);
      const saved = await db
        .collection('customers')
        .updateOne(
          { _id: customer_id, license, is_deleted: { $ne: true } },
          { $set: { ...balance, updated_date: new Date() } },
          options
        );
      if (!saved.matchedCount) throw Error('order_changed');
    });
  });
}

module.exports = {
  counterWalletOffer,
  checkoutWallet,
  walletUnitDifference,
  walletUnitConflict,
  walletCurrency,
  walletBillCurrency,
  walletSnapshot,
  needsWalletCheck,
  walletMismatch,
  withWalletWrite,
  settlementForRemoval,
  reverseSettlement,
};
