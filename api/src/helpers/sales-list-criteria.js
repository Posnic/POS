'use strict';
const { BadRequestError } = require('../utils/appError');
module.exports = function salesListCriteria(query, user) {
  const clauses = [];
  if (query.seller || query.customerLookup) {
    for (const [key, field] of [
      ['seller', 'user_id'],
      ['customerLookup', 'customer_id'],
    ]) {
      if (!query[key]) continue;
      const id = key === 'seller' && query[key] === 'me' ? String(user._id || user.id) : query[key];
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id))
        throw new BadRequestError('Invalid filter ID');
      const source =
        key === 'seller' ? require('../helpers/sales-history-options').sellerIdentity : '$' + field;
      clauses.push({
        $expr: {
          $eq: [{ $convert: { input: source, to: 'string', onError: '', onNull: '' } }, id],
        },
      });
    }
  }
  if (query.itemLookup) {
    if (typeof query.itemLookup !== 'string' || !/^[a-f0-9]{24}$/i.test(query.itemLookup))
      throw new BadRequestError('Invalid filter ID');
    const ids = [query.itemLookup, new (require('mongodb').ObjectId)(query.itemLookup)];
    clauses.push({ $or: [{ 'items.item_id': { $in: ids } }, { 'items.item': { $in: ids } }] });
  }
  if (query.discounted === 'true') {
    clauses.push({
      $or: ['discount', 'sale_extra_discount', 'extra_discount']
        .map((field) => ({
          $expr: {
            $gt: [{ $convert: { input: '$' + field, to: 'double', onError: 0, onNull: 0 } }, 0],
          },
        }))
        .concat([{ 'items.item_discount': { $gt: 0 } }]),
    });
  }
  if (query.tender) {
    const methods = {
      Cash: ['Cash', 'cash'],
      Card: ['Card', 'card', 'Credit Card', 'Debit Card', 'CreditCard', 'DebitCard'],
      UPI: ['UPI', 'upi', 'Upi-Pay', 'UPI-Pay'],
    };
    if (!Object.hasOwn(methods, query.tender)) throw new BadRequestError('Invalid payment method');
    const values = methods[query.tender];
    clauses.push({
      $or: [
        { payment_mode: { $in: values } },
        { 'multi_payment.method': { $in: values } },
        { 'captain_payments.tenders.method': { $in: values } },
        ...values.map((m) => ({
          $expr: {
            $gt: [
              { $convert: { input: '$multi_payment.' + m, to: 'double', onNull: 0, onError: 0 } },
              0,
            ],
          },
        })),
      ],
    });
  }
  return clauses;
};
