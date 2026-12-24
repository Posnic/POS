'use strict';

const { policy } = require('../utils/currency');

const { receiptValueStages, invalidReceiptValue } = require('./ai-assist-recorded-sales');

// Keep invalid receipts until the report has applied seller and tender filters.
// Match toMinor's half-up rounding before summing in MongoDB.
// Group in decimal so two equivalent totals rank equally across precisions.
let defaults;
function employeeAmounts(branch) {
  const home = policy(branch);
  if (!defaults) {
    const groups = new Map();
    for (const code of [...(Intl.supportedValuesOf?.('currency') || []), 'CLF', 'UYW']) {
      const digits = policy(code).currencyDigits;
      if (digits === 2) continue;
      if (!groups.has(digits)) groups.set(digits, []);
      groups.get(digits).push(code);
    }
    defaults = Array.from(groups, ([then, codes]) => ({
      case: { $in: ['$currencyCode', codes] },
      then,
    }));
  }
  const digits = { $ifNull: ['$currencyDigits', '$currency_digits'] };
  const fallback = {
    $switch: {
      branches: [
        {
          case: {
            $in: [
              { $ifNull: ['$currencyCode', ''] },
              { $literal: [home.currencyCode, home.currencySymbol, ''] },
            ],
          },
          then: home.currencyDigits,
        },
        ...defaults,
      ],
      default: 2,
    },
  };
  const factor = { $pow: [10, '$currencyDigits'] };
  const decimal = '$receiptAmount';
  return [
    ...receiptValueStages(),
    {
      $set: {
        invalidReceipt: invalidReceiptValue(),
        currencyCode: {
          $cond: [
            { $eq: [{ $ifNull: ['$currencyCode', ''] }, ''] },
            '$currency_code',
            '$currencyCode',
          ],
        },
      },
    },
    { $set: { currencyDigits: { $cond: [{ $in: [digits, [0, 1, 2, 3, 4]] }, digits, fallback] } } },
    {
      $set: {
        amount: {
          $cond: [
            '$invalidReceipt',
            null,
            { $divide: [{ $floor: { $add: [{ $multiply: [decimal, factor] }, 0.5] } }, factor] },
          ],
        },
      },
    },
  ];
}

module.exports = { employeeAmounts };
