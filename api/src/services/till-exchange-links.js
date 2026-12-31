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
module.exports = { initial, readCashPair, pending, clearForRefund };
