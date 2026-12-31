'use strict';
const money = require('../utils/currency');
const objectId = (value) =>
  (typeof value === 'string' || value?._bsontype === 'ObjectId') &&
  /^[a-f0-9]{24}$/.test(String(value));
const same = (a, b) => objectId(a) && String(a) === String(b);
function exact(value, policy) {
  return (
    Number.isFinite(value) &&
    value >= 0 &&
    money.fromMinor(money.toMinor(value, policy), policy) === value
  );
}
function terms(origin, bill) {
  if (
    !/^[A-Z]{3}$/.test(bill.currencyCode) ||
    !Number.isInteger(bill.currencyDigits) ||
    bill.currencyDigits < 0 ||
    bill.currencyDigits > 4 ||
    !objectId(origin.sale_id) ||
    !objectId(origin.return_object_id) ||
    origin.return_id !== 'RFS' + origin.return_object_id ||
    typeof origin.number !== 'string' ||
    !origin.number.trim() ||
    origin.price !== bill.sales_total ||
    !(origin.price > 0 && origin.credit > 0)
  )
    return false;
  try {
    if (![origin.price, origin.credit, origin.difference].every((n) => exact(n, bill)))
      return false;
    const delta = money.toMinor(origin.price, bill) - money.toMinor(origin.credit, bill);
    return (
      origin.direction === (delta > 0 ? 'collect' : delta < 0 ? 'refund' : 'even') &&
      money.toMinor(origin.difference, bill) === Math.abs(delta)
    );
  } catch {
    return false;
  }
}
function cash(bill) {
  return (
    bill.payment_status === 'Paid' &&
    !bill.payment_pending &&
    !bill.payment_correction_pending &&
    !bill.is_deleted &&
    !bill.del_status &&
    !bill.hold_edit_pending &&
    !bill.customer_id &&
    !bill.wallet_amount &&
    bill.payment_mode === 'Cash' &&
    bill.multi_payment?.Cash === bill.sales_total &&
    Object.keys(bill.multi_payment).length === 1
  );
}
// Only trusted service options can attach an initial, incomplete link.
function initial(origin, bill, reserved) {
  if (
    !objectId(reserved) ||
    typeof origin.sale_id !== 'string' ||
    typeof origin.return_object_id !== 'string' ||
    !objectId(bill.branch_id) ||
    !bill.license ||
    !objectId(bill.created_by_id) ||
    !objectId(bill.cashregister_id) ||
    same(origin.sale_id, reserved) ||
    origin.completed !== false ||
    !cash(bill) ||
    !terms(origin, bill)
  )
    throw Error('Invalid cash exchange reference.');
  return origin;
}
// Read-only receipt evidence, never permission to post or replay an operation.
// A partial sync batch, unresolved side effect or conflicting link is unknown.
async function readCashPair(
  sales,
  { license, branch_id, actor, register, source, replacement, request }
) {
  if (
    !license ||
    (!objectId(license) && typeof license !== 'string') ||
    ![branch_id, actor, register, source, replacement, request].every(objectId) ||
    same(source, replacement)
  )
    return null;
  const rows = await sales
    .find(
      { license, branch_id, _id: { $in: [source, replacement] } },
      { readPreference: 'primary', readConcern: { level: 'majority' } }
    )
    .toArray();
  const original = rows.find((r) => same(r._id, source)),
    bill = rows.find((r) => same(r._id, replacement));
  const origin = bill?.exchange_origin;
  if (
    !original ||
    !origin ||
    origin.completed !== true ||
    !same(origin.sale_id, source) ||
    original.sales_id !== origin.number ||
    !bill.sales_id ||
    !same(bill.created_by_id, actor) ||
    !same(bill.cashregister_id, register) ||
    !terms(origin, bill) ||
    rows.some(
      (r) =>
        !cash(r) ||
        r.currencyCode !== bill.currencyCode ||
        r.currencyDigits !== bill.currencyDigits ||
        r.assist_posting_pending ||
        r.refund_reconciliation_pending ||
        r.return_refund_lock ||
        r.register_review_required
    )
  )
    return null;
  if (!Array.isArray(original.items_return) || !Array.isArray(original.return_refund_transactions))
    return null;
  const refunds = original.items_return
    .map((r) => r?.returnArray)
    .filter(
      (r) =>
        r &&
        (r.returnId === origin.return_id ||
          same(r.returnObjId, origin.return_object_id) ||
          same(r.exchange?.replacement_id, replacement))
    );
  const entries = original.return_refund_transactions.filter(
    (r) =>
      r &&
      (r.till_request_id === request ||
        r.return_id === origin.return_id ||
        same(r.return_obj_id, origin.return_object_id))
  );
  if (refunds.length !== 1 || entries.length !== 1) return null;
  const [refund] = refunds,
    [entry] = entries,
    link = refund.exchange;
  if (
    !link ||
    link.completed !== true ||
    !same(link.replacement_id, replacement) ||
    refund.review_required?.length ||
    refund.returnId !== origin.return_id ||
    !same(refund.returnObjId, origin.return_object_id) ||
    refund.itemsTotalAmount !== origin.credit ||
    !same(refund.cashregister_id, register) ||
    link.currencyCode !== bill.currencyCode ||
    link.currencyDigits !== bill.currencyDigits ||
    link.price !== origin.price ||
    link.difference !== origin.difference ||
    link.direction !== origin.direction ||
    entry.return_id !== origin.return_id ||
    !same(entry.return_obj_id, origin.return_object_id) ||
    entry.till_request_id !== request ||
    !same(entry.created_by, actor) ||
    !same(entry.cashregister_id, register) ||
    entry.amount !== origin.credit ||
    entry.review_required?.length ||
    refund.manual_refund_method ||
    entry.refund_allocation ||
    refund.refund_allocation
  )
    return null;
  return {
    original: original.sales_id,
    replacement: bill.sales_id,
    returnId: origin.return_id,
    credit: origin.credit,
    price: origin.price,
    direction: origin.direction,
    difference: origin.difference,
    currencyCode: bill.currencyCode,
    currencyDigits: bill.currencyDigits,
  };
}
function pending(sale) {
  return (
    (sale.exchange_origin != null && sale.exchange_origin.completed !== true) ||
    (Array.isArray(sale.items_return) &&
      sale.items_return.some((block) => {
        const link = block?.returnArray?.exchange;
        return link != null && link.completed !== true;
      }))
  );
}
// The replacement can arrive or be marked complete before the source.
// Reuse the two-receipt proof even on tills without the local command journal.
async function refundBlocked(sales, sale) {
  if (pending(sale)) return true;
  if (!sale.exchange_origin) return false;
  const transaction = sale.billing_transaction_id;
  if (
    typeof transaction !== 'string' ||
    !/^exchange-[a-f0-9]{24}$/.test(transaction) ||
    !objectId(sale.exchange_origin.sale_id)
  )
    return true;
  const { ObjectId } = require('mongodb');
  const pair = await readCashPair(sales, {
    license: sale.license,
    branch_id: sale.branch_id,
    source: new ObjectId(sale.exchange_origin.sale_id),
    replacement: sale._id,
    actor: sale.created_by_id,
    register: sale.cashregister_id,
    request: transaction.slice('exchange-'.length),
  });
  return !pair;
}
// Recheck at both native refund writes. An exchange may have started
// after the cashier loaded the receipt or while access was being checked.
function clearForRefund() {
  return {
    $nor: [
      { exchange_origin: { $ne: null }, 'exchange_origin.completed': { $ne: true } },
      {
        items_return: {
          $elemMatch: {
            'returnArray.exchange': { $ne: null },
            'returnArray.exchange.completed': { $ne: true },
          },
        },
      },
    ],
  };
}
// A replacement is reserved by the exchange coordinator before returning goods.
// Attach that reservation inside the native return write, never via the HTTP body.
function returnLink(sale, plan, fact) {
  if (
    !plan ||
    !same(sale._id, plan.source) ||
    !same(sale.branch_id, plan.branch_id) ||
    !same(sale.license, plan.license) ||
    !same(sale.user_id, plan.actor) ||
    !same(fact.actor, plan.actor) ||
    !same(plan.register, fact.register) ||
    !objectId(plan.replacement) ||
    same(plan.replacement, plan.source) ||
    !objectId(plan.request) ||
    plan.request !== fact.request ||
    typeof fact.version !== 'string' ||
    !fact.version ||
    fact.version !== plan.version ||
    !Number.isSafeInteger(plan.count) ||
    plan.count < 0 ||
    plan.count !== fact.count ||
    sale.currencyCode !== plan.currencyCode ||
    sale.currencyDigits !== plan.currencyDigits ||
    plan.credit !== fact.credit ||
    !cash(sale) ||
    sale._syncMeta?.src ||
    sale.register_review_required ||
    !terms(
      {
        ...plan,
        sale_id: String(sale._id),
        number: sale.sales_id,
        return_id: fact.returnId,
        return_object_id: String(fact.returnObjectId),
      },
      { ...sale, sales_total: plan.price }
    )
  )
    return null;
  return {
    replacement_id: String(plan.replacement),
    price: plan.price,
    direction: plan.direction,
    difference: plan.difference,
    currencyCode: plan.currencyCode,
    currencyDigits: plan.currencyDigits,
    receipt_version: fact.version,
    completed: false,
  };
}

// Recover evidence only. A missing or ambiguous posting must never cause a new refund.
async function readCashReturn(db, plan, { completed = false } = {}) {
  const { ObjectId } = require('mongodb');
  const { license, branch_id, source, register, request, replacement, actor } = plan;
  if (![license, branch_id, source, register, request, replacement, actor].every(objectId))
    return null;
  const options = { readPreference: 'primary', readConcern: { level: 'majority' } };
  const scope = { license, branch_id };
  const sale = await db.collection('sales').findOne({ ...scope, _id: source }, options);
  if (
    !sale ||
    !['PartialReturn', 'FullReturn'].includes(sale.sale_process) ||
    sale.assist_posting_pending ||
    sale.refund_reconciliation_pending ||
    sale.return_refund_lock ||
    !Array.isArray(sale.items_return) ||
    !Array.isArray(sale.return_refund_transactions) ||
    sale.return_refund_transactions.length !== sale.items_return.length ||
    sale.items_return.length !== plan.count + 1
  )
    return null;
  const rows = sale.items_return
    .map((b) => b?.returnArray)
    .filter((r) => same(r?.exchange?.replacement_id, replacement));
  if (rows.length !== 1 || sale.items_return[plan.count]?.returnArray !== rows[0]) return null;
  const [row] = rows;
  const entries = sale.return_refund_transactions.filter(
    (e) =>
      e &&
      (e.till_request_id === request ||
        e.return_id === row.returnId ||
        same(e.return_obj_id, row.returnObjId))
  );
  if (entries.length !== 1) return null;
  const [entry] = entries;
  if (
    row.review_required?.length ||
    row.refund_allocation ||
    row.manual_refund_method ||
    entry.refund_allocation ||
    entry.review_required?.length ||
    entry.return_id !== row.returnId ||
    !same(entry.return_obj_id, row.returnObjId) ||
    !same(entry.cashregister_id, register) ||
    entry.amount !== row.itemsTotalAmount
  )
    return null;
  const expected = returnLink(sale, plan, {
    actor: entry.created_by,
    register: row.cashregister_id,
    request: entry.till_request_id,
    version: row.exchange.receipt_version,
    count: sale.items_return.length - 1,
    credit: row.itemsTotalAmount,
    returnId: row.returnId,
    returnObjectId: row.returnObjId,
  });
  if (expected) expected.completed = completed;
  if (!expected || Object.keys(expected).some((key) => row.exchange[key] !== expected[key]))
    return null;
  const drawer = await db.collection('cashregister').findOne(
    { ...scope, _id: new ObjectId(register), current_user_id: actor },
    {
      ...options,
      projection: {
        currencyCode: 1,
        currencyDigits: 1,
        refund_postings: {
          $filter: {
            input: '$refund_postings',
            as: 'p',
            cond: { $eq: ['$$p.refund_id', row.returnId] },
          },
        },
        refund_locks: {
          $filter: {
            input: '$refund_locks',
            as: 'p',
            cond: { $eq: ['$$p.refund_id', row.returnId] },
          },
        },
        register_sales: {
          $filter: {
            input: '$register_sales',
            as: 'p',
            cond: {
              $or: [
                { $eq: ['$$p.refund_id', row.returnId] },
                { $in: ['$$p.sales_id', [source, String(source)]] },
              ],
            },
          },
        },
      },
    }
  );
  const entriesOnTill = drawer?.refund_postings;
  if (
    entriesOnTill?.length !== 1 ||
    drawer.refund_locks?.length ||
    (drawer.currencyCode != null && drawer.currencyCode !== sale.currencyCode) ||
    (drawer.currencyDigits != null && drawer.currencyDigits !== sale.currencyDigits)
  )
    return null;
  const [posting] = entriesOnTill;
  if (
    !objectId(posting.settlement_id) ||
    (entry.drawer_settlement && !same(entry.drawer_settlement.id, posting.settlement_id)) ||
    !same(posting.invoice_id, source) ||
    !same(posting.actor, actor) ||
    posting.amount !== plan.credit
  )
    return null;
  // A refund from another shift is an adjustment. On the original shift
  // the native writer instead reduces the original tender in place.
  const movements = drawer.register_sales?.filter(
    (r) => !r.refund_id || r.refund_id === row.returnId
  );
  if (movements?.length !== 1) return null;
  const [movement] = movements;
  if (!same(movement.sales_id, source) || movement.register_paymentmode !== 'Cash') return null;
  if (posting.original) {
    const balance = require('./register-return-balance').registerReturnBalance(
      sale,
      sale,
      sale.currencyDigits
    );
    if (
      movement.refund_id ||
      movement.sale_process !== sale.sale_process ||
      movement.register_amount !== balance.register_amount ||
      movement.registerItems_return_total !== balance.registerItems_return_total ||
      (balance.multi_payment &&
        !require('node:util').isDeepStrictEqual(movement.multi_payment, balance.multi_payment))
    )
      return null;
  } else if (
    movement.refund_id !== row.returnId ||
    movement.sale_process !== 'Refund' ||
    movement.register_amount !== -plan.credit ||
    movement.registerItems_return_total !== plan.credit
  )
    return null;
  return {
    sale_id: String(source),
    number: sale.sales_id,
    return_id: row.returnId,
    return_object_id: String(row.returnObjId),
    credit: plan.credit,
    price: plan.price,
    difference: plan.difference,
    direction: plan.direction,
    completed: false,
  };
}
module.exports = {
  initial,
  readCashPair,
  pending,
  refundBlocked,
  clearForRefund,
  returnLink,
  readCashReturn,
};
