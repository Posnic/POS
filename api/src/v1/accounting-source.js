'use strict';
const { createHash } = require('node:crypto');
const fail = () => { throw Object.assign(new Error('Unsupported accounting source'), { code: 'accounting_source_unsupported' }); };
const scalar = value => {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string' && Buffer.byteLength(value) <= 65536) return value;
  if (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (value?._bsontype === 'ObjectId' && typeof value.toHexString === 'function' && /^[a-f0-9]{24}$/.test(value.toHexString())) return value.toHexString();
  return fail();
};
function identity(value) {
  if (value?._bsontype === 'ObjectId') return { kind: 'objectId', value: scalar(value) };
  if (typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[\x20-\x7e\u0080-\uffff]+$/.test(value)) return { kind: 'string', value };
  return fail();
}
// Preserve an unsupported-reference signal without exporting embedded contact data.
function customerIdentity(value) {
  if (value == null) return null;
  try { return identity(value); } catch { return { kind: 'unsupported' }; }
}
function pick(value, fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail();
  const result = {};
  for (const key of fields) if (Object.hasOwn(value, key)) result[key] = scalar(value[key]);
  return result;
}
const HEADER = '_id license branch_id sales_id invoice_id sales_date created_date updated_date sale_process sales_total sales_subtotal subtotal paid_amount partial_balance payment_status payment_pending balance tax items_total items_return_total items_return_subtotal return_tax return_discount sale_extra_discount coupon_discount_value loyalty_redeem_value sales_round_off round_off tip_amount tip_in_total wallet_amount currencyCode currencyDigits source_invoice_id'.split(' ');
const LINE = '_id item name item_name quantity qty price item_price selling_price total total_amount subtotal tax tax_amount tax_rate discount discount_type discount_amount return_quantity returned_quantity'.split(' ');
const PAYMENT = 'id at method amount date created_date created_at return_obj_id return_id'.split(' ');
function rows(value, select) {
  if (!Array.isArray(value) || value.length > 1000) return fail();
  return value.map(select);
}
const tender = value => pick(value, ['method', 'amount']);
function payment(value) {
  const result = pick(value, PAYMENT);
  for (const key of ['tenders', 'before', 'after']) if (Object.hasOwn(value, key)) result[key] = rows(value[key], tender);
  return result;
}
function line(value) {
  const result = pick(value, LINE);
  if (Object.hasOwn(value, 'pricing')) {
    result.pricing = pick(value.pricing, ['version']);
    if (Object.hasOwn(value.pricing, 'currency')) result.pricing.currency = pick(value.pricing.currency, ['currencyCode', 'currencyDigits']);
  }
  return result;
}
// A snapshot of selected stored evidence, not an assertion that a payment is
// immutable, settled, or eligible for posting. No default money/currency values.
function exportSale(sale, license) {
  if (typeof license !== 'string' || !license || license.length > 256 || scalar(sale?.license) !== license) return fail();
  const sourceId = identity(sale._id), values = pick(sale, HEADER);
  for (const [key, select] of Object.entries({ items: line, charges: row => pick(row, ['amount', 'tax_amount', 'taxed', 'tax_rate']), payments: payment, captain_payments: payment, payment_corrections: payment, return_refund_transactions: payment })) {
    if (Object.hasOwn(sale, key)) values[key] = rows(sale[key], select);
  }
  if (Object.hasOwn(sale, 'books_checkout_collection')) {
    const original = sale.books_checkout_collection;
    const event = pick(original, ['version', 'id', 'at', 'branch', 'currency', 'method', 'amountMinor']);
    const allocation = require('../services/books-checkout-collection').allocationFor(sale);
    if (event.version === 2) event.cardMinor = scalar(original.cardMinor);
    event.matches = !!allocation && allocation.method === event.method &&
      allocation.amountMinor === event.amountMinor &&
      (event.version === 1 ? allocation.cardMinor === 0 :
        event.version === 2 && allocation.cardMinor > 0 && event.cardMinor === allocation.cardMinor);
    values.checkout_collection = event;
  }
  const customerReferences = { version: 1, customerId: customerIdentity(sale.customer_id), legacyCustomer: customerIdentity(sale.customer) };
  const sourceJson = JSON.stringify({ schema: 'posnic.sale-source.v1', sourceId, customerReferences, values });
  if (Buffer.byteLength(sourceJson) > 256 * 1024) return fail();
  return { sourceId, revision: createHash('sha256').update(sourceJson).digest('hex'), sourceJson };
}
const projection = Object.fromEntries([...HEADER, 'books_checkout_collection', 'multi_payment', 'payment_mode', 'customer_id', 'customer', 'items', 'charges', 'payments', 'captain_payments', 'payment_corrections', 'return_refund_transactions'].map(key => [key, 1]));
module.exports = { exportSale, identity, projection };
