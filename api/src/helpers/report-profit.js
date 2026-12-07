'use strict';
const { reportSaleTotal } = require('./reportable-sales');
const number = (input) => ({
  $convert: { input, to: 'double', onError: 0, onNull: 0 },
});
const quantity = (p) =>
  number({
    $ifNull: [
      p + '.quantity',
      { $ifNull: [p + '.item_quantity', { $ifNull: [p + '.qty', 0] }] },
    ],
  });
const gross = (p) =>
  number({
    $ifNull: [
      p + '.total',
      { $ifNull: [p + '.total_amount', p + '.items_total'] },
    ],
  });
// company_price_total is a saved LINE cost in the sale writer and return writer.
// Never substitute today's catalogue cost for a historical sale.
const cost = (p) => ({
  $cond: [
    { $ne: [{ $ifNull: [p + '.company_price_total', null] }, null] },
    number(p + '.company_price_total'),
    { $multiply: [quantity(p), number(p + '.company_price')] },
  ],
});
const sumLines = (expression) => ({
  $sum: {
    $map: { input: { $ifNull: ['$items', []] }, as: 'line', in: expression },
  },
});
function saleFinancialStages() {
  return [
    {
      $set: {
        _profitGross: reportSaleTotal(),
        _profitLineCount: { $size: { $ifNull: ['$items', []] } },
        _profitLineGross: sumLines(gross('$$line')),
        _profitLineCost: sumLines(cost('$$line')),
        _profitWeightedCost: sumLines({
          $multiply: [cost('$$line'), quantity('$$line')],
        }),
        _profitLineTax: sumLines(number('$$line.tax_amount')),
      },
    },
    {
      $set: {
        _profitCost: number({
          $ifNull: ['$total_companyprice', '$_profitLineCost'],
        }),
        _profitTax: number({
          $ifNull: ['$tax', { $ifNull: ['$tax_amount', '$_profitLineTax'] }],
        }),
      },
    },
    // Old imports sometimes store unit costs. Infer that representation only
    // when its sum reconciles to the saved bill cost and the line-total sum does not.
    {
      $set: {
        _profitUnitCosts: {
          $and: [
            {
              $gt: [
                { $abs: { $subtract: ['$_profitLineCost', '$_profitCost'] } },
                0.005,
              ],
            },
            {
              $lte: [
                {
                  $abs: { $subtract: ['$_profitWeightedCost', '$_profitCost'] },
                },
                0.005,
              ],
            },
          ],
        },
        _profitNet: { $subtract: ['$_profitGross', '$_profitTax'] },
      },
    },
  ];
}
function lineShare(value, total, fallback = 0) {
  return {
    $cond: [{ $ne: [total, 0] }, { $divide: [value, total] }, fallback],
  };
}
function lineFinancialExpressions() {
  const share = lineShare(
    gross('$items'),
    '$_profitLineGross',
    lineShare(1, '$_profitLineCount'),
  );
  const weight = {
    $cond: [
      '$_profitUnitCosts',
      { $multiply: [cost('$items'), quantity('$items')] },
      cost('$items'),
    ],
  };
  const costSum = {
    $cond: ['$_profitUnitCosts', '$_profitWeightedCost', '$_profitLineCost'],
  };
  return {
    // Allocate saved header discounts/rounding/charges; do not silently omit them.
    gross: { $multiply: [share, '$_profitGross'] },
    tax: {
      $add: [
        number('$items.tax_amount'),
        {
          $multiply: [share, { $subtract: ['$_profitTax', '$_profitLineTax'] }],
        },
      ],
    },
    cost: { $multiply: [lineShare(weight, costSum, share), '$_profitCost'] },
  };
}
module.exports = { saleFinancialStages, lineFinancialExpressions };
