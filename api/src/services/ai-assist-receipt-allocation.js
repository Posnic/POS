'use strict';

const { recordedDecimal: numeric } = require('./ai-assist-recorded-sales');

// Use only an original line payment that reconciles to the receipt. Returns
// round the cumulative refunded share half up, not the remaining share.
function pricedItems() {
  const receipt = '$coupon_pricing.receipt';
  const units = numeric('$$part.units'),
    paid = numeric('$$part.paid');
  const left = {
    $multiply: [1000, numeric({ $ifNull: ['$$line.item_quantity', '$$line.quantity'] })],
  };
  const key = {
    $convert: {
      input: { $ifNull: ['$$line.line_id', { $ifNull: ['$$line.item_id', '$$line.item'] }] },
      to: 'string',
      onError: null,
      onNull: null,
    },
  };
  const matching = { $filter: { input: receipt, as: 'p', cond: { $eq: ['$$p.key', key] } } };
  const valid = {
    $and: [
      { $eq: [{ $size: '$$matches' }, 1] },
      { $ne: [key, null] },
      { $ne: [key, ''] },
      { $eq: [paid, { $trunc: paid }] },
      { $eq: [units, { $trunc: units }] },
      { $gt: [units, 0] },
      { $gte: [paid, 0] },
      { $gt: [left, 0] },
      { $lte: [left, units] },
    ],
  };
  const refunded = {
    $floor: {
      $add: [0.5, { $divide: [{ $multiply: [paid, { $subtract: [units, left] }] }, units] }],
    },
  };
  const amount = {
    $let: {
      vars: { matches: matching },
      in: {
        $let: {
          vars: { part: { $arrayElemAt: ['$$matches', 0] } },
          in: { $cond: [valid, { $divide: [{ $subtract: [paid, refunded] }, '$scale'] }, null] },
        },
      },
    },
  };
  return {
    $map: {
      input: '$items',
      as: 'line',
      in: { $mergeObjects: ['$$line', { allocatedAmount: amount }] },
    },
  };
}
// Discounted partial returns must include an actual refund history, even
// when the only item returned was free.
function returnHistoryMatches() {
  const history = { $cond: [{ $isArray: '$items_return' }, '$items_return', []] };
  const amount = numeric('$$this.returnArray.itemsTotalAmount');
  return {
    $and: [
      { $gt: [{ $size: history }, 0] },
      {
        $eq: [
          numeric('$items_return_total'),
          {
            $reduce: {
              input: history,
              initialValue: 0,
              in: { $add: ['$$value', { $cond: [{ $gte: [amount, 0] }, amount, null] }] },
            },
          },
        ],
      },
    ],
  };
}
function couponStages() {
  const snapshot = {
    $and: [
      { $isArray: '$coupon_pricing.receipt' },
      { $isArray: '$items' },
      { $eq: ['$coupon_pricing.version', 1] },
      { $in: ['$currencyDigits', [0, 1, 2, 3, 4]] },
      { $eq: ['$currencyDigits', '$coupon_pricing.currencyDigits'] },
      { $gt: [numeric('$coupon_discount_value'), 0] },
    ],
  };
  return [
    {
      $set: {
        priced: snapshot,
        hasLinePayments: { $ne: [{ $ifNull: ['$coupon_pricing.receipt', null] }, null] },
      },
    },
    { $set: { scale: { $cond: ['$priced', { $pow: [10, '$currencyDigits'] }, 1] } } },
    { $set: { items: { $cond: ['$priced', pricedItems(), '$items'] } } },
    {
      $set: {
        allocationMatches: {
          $cond: [
            '$priced',
            {
              $and: [
                {
                  $cond: [
                    { $eq: ['$sale_process', 'PartialReturn'] },
                    returnHistoryMatches(),
                    { $eq: [numeric({ $ifNull: ['$items_return_total', 0] }), 0] },
                  ],
                },
                { $gte: [numeric('$items_total'), 0] },
                { $gte: [numeric('$sales_total'), 0] },
                { $gte: [numeric('$coupon_pricing.paidMinor'), 0] },
                {
                  $eq: [
                    numeric('$coupon_pricing.paidMinor'),
                    {
                      $reduce: {
                        input: '$coupon_pricing.receipt',
                        initialValue: 0,
                        in: { $add: ['$$value', numeric('$$this.paid')] },
                      },
                    },
                  ],
                },
                {
                  $eq: [
                    numeric('$coupon_pricing.paidMinor'),
                    { $multiply: [numeric('$sales_total'), '$scale'] },
                  ],
                },
                {
                  $eq: [
                    numeric('$coupon_pricing.discountMinor'),
                    { $multiply: [numeric('$coupon_discount_value'), '$scale'] },
                  ],
                },
                {
                  $eq: [
                    numeric('$items_total'),
                    {
                      $reduce: {
                        input: '$items',
                        initialValue: 0,
                        in: { $add: ['$$value', '$$this.allocatedAmount'] },
                      },
                    },
                  ],
                },
                {
                  $eq: [
                    numeric('$sales_total'),
                    {
                      $add: [
                        numeric('$items_total'),
                        numeric({ $ifNull: ['$items_return_total', 0] }),
                      ],
                    },
                  ],
                },
              ],
            },
            false,
          ],
        },
      },
    },
    { $unset: ['coupon_pricing', 'priced', 'scale'] },
  ];
}

module.exports = { couponStages };
