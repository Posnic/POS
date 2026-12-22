'use strict';

// A fully refunded bill no longer contributes sales. Its non-resalable
// inventory still has a cost, recognised once on the date of the return.
module.exports = async function returnLoss(model, date, code = null, saleIds) {
  const path = 'items_return.returnArray';
  const line = path + '.returnValue';
  const raw = '$' + line + '.company_price_total';
  const cost = { $convert: { input: raw, to: 'decimal', onError: null, onNull: null } };
  const valid = {
    $and: [
      { $in: [{ $type: raw }, ['decimal', 'double', 'long', 'int']] },
      { $gt: [cost, 0] },
      { $lte: [cost, Number.MAX_SAFE_INTEGER] },
      { $eq: ['$' + line + '.restocked_quantity', 0] },
      { $ne: [{ $ifNull: ['$' + line + '.cost_unverified', false] }, true] },
      { $eq: [{ $ifNull: ['$refund_reconciliation_pending', null] }, null] },
    ],
  };
  const filter = { [path + '.returnDate']: date, [line + '.refund_condition']: 'damaged' };
  const active = { $ne: true };
  const match = model.getContextMatch({
    ...filter,
    deleted: active,
    is_deleted: active,
    training: active,
    is_training: active,
    ...(saleIds ? { _id: { $in: saleIds } } : {}),
  });
  return (await model.getCollection('sales'))
    .aggregate(
      [
        { $match: match },
        { $unwind: '$items_return' },
        { $match: filter },
        { $unwind: '$' + line },
        { $match: filter },
        {
          $group: {
            _id: code,
            precisions: { $addToSet: { $ifNull: ['$currencyDigits', '$currency_digits'] } },
            loss: { $sum: { $cond: [valid, cost, 0] } },
            bad: { $sum: { $cond: [valid, 0, 1] } },
          },
        },
      ],
      { maxTimeMS: 20000 }
    )
    .toArray();
};
