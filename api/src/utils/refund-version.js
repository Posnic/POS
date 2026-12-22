'use strict';
const { createHash } = require('node:crypto');

// Keep the same inputs and order as existing saved refund reviews. The
// return count is compared separately by the sales service.
const monetaryFields = ['currencyCode', 'currencyDigits', 'currency_code', 'currency_digits'];
const projection = Object.freeze({
  items: 1,
  payment_status: 1,
  customer_id: 1,
  sales_total: 1,
  multi_payment: 1,
  extra_discount: 1,
  extra_discount_type: 1,
  sales_round_off: 1,
  coupon_discount_value: 1,
  loyalty_redeem_value: 1,
  ...Object.fromEntries(monetaryFields.map((key) => [key, 1])),
});
function version(sale) {
  // Keep unversioned legacy bills compatible until a currency is recorded.
  const hasCurrency = monetaryFields.some((key) => sale[key] != null);
  const fields = Object.keys(projection)
    .filter((key) => hasCurrency || !monetaryFields.includes(key))
    .map((key) => sale[key]);
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}
// Compare the same receipt at the database write, including fields needed to
// route the return and its existing return history. Keep the saved version
// format unchanged for reviews issued before this guard was added.
function writeFilter(sale) {
  const fields = [
    ...Object.keys(projection),
    'license',
    'branch_id',
    'date',
    'sales_id',
    'sale_process',
    'payment_mode',
    'cashregister_id',
    'items_return',
    'items_return_total',
  ];
  return Object.fromEntries(
    fields.map((key) => [key, Object.hasOwn(sale, key) ? { $eq: sale[key] } : { $exists: false }])
  );
}
module.exports = { projection, version, writeFilter };
