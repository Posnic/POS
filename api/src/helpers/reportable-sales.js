'use strict';

const { GRAPH_ALLOWED_SALE_PROCESSES } = require('../constants/sales.constants');

/**
 * Posted retail/credit sales keep their existing report semantics. A kitchen
 * order becomes reportable only after payment, even though its process remains
 * KOT. Do not infer settlement from a tender method or kitchen/floor status.
 * The nested $and composes safely with report-specific $or filters.
 */
function reportableSales(processes = GRAPH_ALLOWED_SALE_PROCESSES) {
  return {
    $and: [
      {
        $or: [
          { sale_process: { $in: [...processes] } },
          { sale_process: 'KOT', payment_status: 'Paid' },
        ],
      },
      { payment_status: { $ne: 'Cancelled' } },
    ],
  };
}

// Older outlets stored these switches as numbers or strings. Query and
// replay must agree, including when a legacy receipt omits a switch.
const saleFlags = Object.freeze(['deleted', 'is_deleted', 'training', 'is_training']);
const inactiveValues = [null, false, 0, '0', 'false'];
function liveSale(sale) {
  return saleFlags.every((key) => sale[key] === undefined || inactiveValues.includes(sale[key]));
}

function postedSales(processes) {
  const filter = reportableSales(processes);
  for (const key of saleFlags) {
    filter[key] = { $in: [...inactiveValues], $not: { $type: 'array' } };
  }
  return filter;
}

// The saved payable total is authoritative. Older item-total snapshots can
// be absent or stale after editing a KOT. Preserve zero and use legacy aliases
// only when the canonical bill total is absent.
function reportSaleValue(missing = 0) {
  const original = {
    $ifNull: ['$sales_total', { $ifNull: ['$total', { $ifNull: ['$items_total', missing] }] }],
  };
  return {
    $cond: [
      { $in: ['$sale_process', ['PartialReturn', 'FullReturn']] },
      { $ifNull: ['$items_total', original] },
      original,
    ],
  };
}

function reportSaleTotal() {
  return { $toDouble: reportSaleValue() };
}

// Returns retain the original invoice for the audit ledger. Remaining-item
// views and net sales reports must use the separately persisted balance.
function remainingSaleTotal(sale) {
  if (['PartialReturn', 'FullReturn'].includes(sale.sale_process) && sale.items_total != null)
    return sale.items_total;
  return sale.sales_total ?? sale.total ?? sale.items_total ?? 0;
}

function storedPaymentEntries() {
  return {
    $switch: {
      branches: [
        {
          case: { $eq: [{ $type: '$multi_payment' }, 'object'] },
          then: { $objectToArray: '$multi_payment' },
        },
        {
          case: { $isArray: '$multi_payment' },
          then: {
            $map: {
              input: '$multi_payment',
              as: 'entry',
              in: { k: '$$entry.method', v: '$$entry.amount' },
            },
          },
        },
      ],
      default: [],
    },
  };
}

// A return keeps the original split on the receipt. Only attribute a
// remaining balance to a method when the saved allocations still reconcile
// or there is a single original tender. Never invent a proportional refund.
function reportPaymentEntries(balance = reportSaleTotal()) {
  const decimal = (input) => ({ $convert: { input, to: 'decimal', onError: null, onNull: null } });
  const entries = storedPaymentEntries();
  const single = (k) => [{ k, v: '$$balance' }];
  return {
    $let: {
      vars: { raw: entries, balance },
      in: {
        $let: {
          vars: {
            positive: { $filter: { input: '$$raw', cond: { $gt: [decimal('$$this.v'), 0] } } },
            total: {
              $reduce: {
                input: '$$raw',
                initialValue: 0,
                in: { $add: ['$$value', decimal('$$this.v')] },
              },
            },
          },
          in: {
            $switch: {
              branches: [
                {
                  case: { $eq: [{ $size: '$$raw' }, 0] },
                  then: single({ $ifNull: ['$payment_mode', 'Other'] }),
                },
                { case: { $eq: ['$$total', decimal('$$balance')] }, then: '$$raw' },
                {
                  case: {
                    $and: [
                      { $eq: ['$sale_process', 'PartialReturn'] },
                      {
                        $eq: [
                          '$$total',
                          { $add: [decimal('$$balance'), decimal('$items_return_total')] },
                        ],
                      },
                      { $eq: [{ $size: '$$positive' }, 1] },
                    ],
                  },
                  then: single({ $arrayElemAt: ['$$positive.k', 0] }),
                },
                {
                  case: { $eq: ['$sale_process', 'PartialReturn'] },
                  then: single('Unallocated after return'),
                },
              ],
              default: single('Unreconciled payment'),
            },
          },
        },
      },
    },
  };
}

// Item allocations are used by the day-end tax report. Older sales may have
// no item tax fields, in which case retain their bill-level total.
// Missing legacy tax fields mean zero. Invalid recorded amounts must fail the report.
function reportSaleTax() {
  return {
    $let: {
      vars: {
        taxedItems: {
          $filter: {
            input: { $cond: [{ $isArray: '$items' }, '$items', []] },
            as: 'item',
            cond: { $ne: [{ $ifNull: ['$$item.tax_amount', null] }, null] },
          },
        },
      },
      in: {
        $cond: [
          { $gt: [{ $size: '$$taxedItems' }, 0] },
          {
            $sum: {
              $map: {
                input: '$$taxedItems',
                as: 'item',
                in: {
                  $convert: { input: '$$item.tax_amount', to: 'double', onNull: 0 },
                },
              },
            },
          },
          { $convert: { input: '$tax_amount', to: 'double', onNull: 0 } },
        ],
      },
    },
  };
}

// Use after unwinding receipt items. The saved conversion belongs to the sale,
// even if the product's current pack size has since changed.
function reportStockUnits() {
  const numeric = (input) => ({ $convert: { input, to: 'double', onError: null, onNull: null } });
  const quantity = numeric({ $ifNull: ['$items.item_quantity', '$items.quantity'] });
  const factor = numeric({ $ifNull: ['$items.unit_conversion.factor', 1] });
  return { $round: [{ $multiply: [quantity, factor] }, 9] };
}

module.exports = {
  liveSale,
  saleFlags,
  postedSales,
  storedPaymentEntries,
  reportPaymentEntries,
  reportSaleValue,
  reportStockUnits,
  reportableSales,
  reportSaleTotal,
  reportSaleTax,
  remainingSaleTotal,
};
