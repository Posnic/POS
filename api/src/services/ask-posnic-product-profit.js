'use strict';

const { reportableSales } = require('../helpers/reportable-sales');
const { policy, toMinor, fromMinor } = require('../utils/currency');

const numeric = (input) => ({
  $cond: [
    { $in: [{ $type: input }, ['string', 'decimal', 'int', 'long', 'double']] },
    { $convert: { input, to: 'decimal', onError: null, onNull: null } },
    null,
  ],
});

// Refunds replace the sale lines with their remaining quantities and allocated
// amounts. Older receipts can retain original lines, so verify the allocation
// before unwinding. A missing amount must invalidate the sum, even when zero.
function reconciledReturn() {
  const sum = (array, field) => ({
    $reduce: {
      input: array,
      initialValue: 0,
      in: { $add: ['$$value', numeric('$$this.' + field)] },
    },
  });
  const matches = (field, amount) => ({
    $and: [{ $gte: [numeric(field), 0] }, { $eq: [numeric(field), amount] }],
  });
  return {
    $cond: [
      { $and: [{ $isArray: '$items' }, { $isArray: '$items_return' }] },
      {
        $and: [
          { $gt: [{ $size: '$items_return' }, 0] },
          { $or: ['$allocationMatches', matches('$items_total', sum('$items', 'total_amount'))] },
          matches('$tax', sum('$items', 'tax_amount')),
          matches('$total_companyprice', sum('$items', 'company_price_total')),
          matches('$items_return_total', sum('$items_return', 'returnArray.itemsTotalAmount')),
          matches('$sales_total', {
            $add: [numeric('$items_total'), numeric('$items_return_total')],
          }),
        ],
      },
      false,
    ],
  };
}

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
    { $set: { priced: snapshot } },
    { $set: { scale: { $cond: ['$priced', { $pow: [10, '$currencyDigits'] }, 1] } } },
    { $set: { items: { $cond: ['$priced', pricedItems(), '$items'] } } },
    {
      $set: {
        allocationMatches: {
          $cond: [
            '$priced',
            {
              $and: [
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

async function productProfit(model, range, period, intent = 'product_profit', exportGroups) {
  const revenueOnly = intent === 'product_revenue';
  const opportunities = intent === 'profit_opportunities';
  const gap = { $subtract: ['$cost', { $subtract: ['$amount', '$tax'] }] };
  const below = { $gt: [gap, 0] };
  const margin = intent === 'product_margin';
  const losses = intent === 'product_loss';
  const title = revenueOnly
    ? 'Product revenue before tax'
    : margin
      ? 'Product gross margin'
      : losses
        ? 'Products sold at a loss'
        : 'Product gross profit';
  const branches = await model.getCollection('branches');
  const branch = await branches.findOne(
    { _id: model.branchId, license: model.licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currencyDigits: 1,
        currency_code: 1,
        currency_digits: 1,
      },
    }
  );
  const outlet = policy(branch || {});
  const sales = await model.getCollection('sales');
  const match = model.getContextMatch({
    ...reportableSales(),
    training: { $ne: true },
    is_training: { $ne: true },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
    date: { $gte: new Date(range.start_date), $lte: new Date(range.end_date) },
  });
  const groups = sales.aggregate(
    [
      { $match: match },
      ...couponStages(),
      {
        $set: {
          allocated: {
            $cond: [{ $eq: ['$sale_process', 'PartialReturn'] }, reconciledReturn(), true],
          },
        },
      },
      { $unwind: { path: '$items', preserveNullAndEmptyArrays: true } },
      {
        $set: {
          code: {
            $let: {
              vars: {
                declared: {
                  $cond: [
                    { $eq: [{ $ifNull: ['$currencyCode', ''] }, ''] },
                    '$currency_code',
                    '$currencyCode',
                  ],
                },
              },
              in: {
                $cond: [
                  { $eq: [{ $ifNull: ['$$declared', ''] }, ''] },
                  { $literal: outlet.currencyCode || outlet.currencySymbol },
                  '$$declared',
                ],
              },
            },
          },
          currencyDigits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
          product: { $ifNull: ['$items.item_id', { $ifNull: ['$items.item', '$items.item_sku'] }] },
          label: { $ifNull: ['$items.item_name', { $ifNull: ['$items.name', '$items.item_sku'] }] },
          units: numeric({ $ifNull: ['$items.item_quantity', '$items.quantity'] }),
          amount: {
            $cond: [
              '$allocationMatches',
              '$items.allocatedAmount',
              numeric({ $ifNull: ['$items.total_amount', '$items.total'] }),
            ],
          },
          tax: numeric('$items.tax_amount'),
          ...(revenueOnly
            ? {}
            : {
                cost: numeric('$items.company_price_total'),
                unitCost: numeric({
                  $ifNull: ['$items.company_price', '$items.item_company_price'],
                }),
              }),
        },
      },
      // Legacy lines can omit the extended cost. A present but unreadable
      // total is a data quality issue and must invalidate the product group.
      ...(revenueOnly
        ? []
        : [
            {
              $set: {
                cost: {
                  $cond: [
                    { $eq: [{ $type: '$items.company_price_total' }, 'missing'] },
                    { $multiply: ['$units', '$unitCost'] },
                    '$cost',
                  ],
                },
              },
            },
          ]),
      {
        $set: {
          complete: {
            $and: [
              // Legacy receipts can omit precision. Explicit values must be supported.
              { $in: [{ $ifNull: ['$currencyDigits', null] }, [null, 0, 1, 2, 3, 4]] },
              { $ne: [{ $ifNull: ['$product', ''] }, ''] },
              { $gt: ['$units', 0] },
              { $gte: ['$amount', '$tax'] },
              ...['$units', '$amount'].map((field) => ({ $lte: [field, Number.MAX_VALUE] })),
              { $gte: ['$tax', 0] },
              ...(revenueOnly
                ? []
                : [{ $gt: ['$cost', 0] }, { $lte: ['$cost', Number.MAX_VALUE] }]),
              '$allocated',
              {
                $or: [
                  '$allocationMatches',
                  { $eq: [numeric({ $ifNull: ['$coupon_discount_value', 0] }), 0] },
                ],
              },
              ...['sale_extra_discount', 'extra_discount', 'loyalty_redeem_value'].map((field) => ({
                $eq: [numeric({ $ifNull: ['$' + field, 0] }), 0],
              })),
            ],
          },
        },
      },
      {
        $group: {
          _id: { code: '$code', id: { $toString: '$product' } },
          label: { $max: '$label' },
          sku: { $max: '$items.item_sku' },
          firstSku: { $min: '$items.item_sku' },
          ...(opportunities
            ? {
                gap: { $sum: { $cond: [below, gap, 0] } },
                exposed: { $sum: { $cond: [below, '$units', 0] } },
                lines: { $sum: { $cond: [below, 1, 0] } },
              }
            : {}),
          minDigits: { $min: '$currencyDigits' },
          firstUnit: { $min: { $ifNull: ['$items.item_unit', ''] } },
          lastUnit: { $max: { $ifNull: ['$items.item_unit', ''] } },
          digits: { $max: '$currencyDigits' },
          complete: { $min: '$complete' },
          units: { $sum: '$units' },
          revenue: { $sum: { $subtract: ['$amount', '$tax'] } },
          ...(revenueOnly ? {} : { cost: { $sum: '$cost' } }),
        },
      },
      // Incompatible quantities or precision invalidate the whole product,
      // including exports, recommendations and scheduled loss reports.
      {
        $set: {
          complete: {
            $and: [
              '$complete',
              { $eq: ['$firstUnit', '$lastUnit'] },
              { $eq: ['$minDigits', '$digits'] },
            ],
          },
        },
      },
      ...(revenueOnly ? [] : [{ $set: { gross: { $subtract: ['$revenue', '$cost'] } } }]),
      {
        $set: {
          metric: revenueOnly
            ? '$revenue'
            : margin
              ? {
                  $cond: [
                    { $gt: ['$revenue', 0] },
                    { $multiply: [100, { $divide: ['$gross', '$revenue'] }] },
                    null,
                  ],
                }
              : '$gross',
        },
      },
      {
        $sort: {
          '_id.code': 1,
          ...(opportunities ? { gap: -1, metric: -1 } : { metric: losses ? 1 : -1 }),
          label: 1,
          '_id.id': 1,
        },
      },
    ],
    { maxTimeMS: 15000, allowDiskUse: true }
  );
  if (opportunities)
    return require('./ai-assist-profit-opportunities').rank(groups, outlet, period);
  const currencies = new Map();
  for await (const row of groups) {
    const code = row._id.code;
    const group = currencies.get(code) || {
      rows: [],
      incomplete: 0,
      zeroRevenue: 0,
      count: 0,
      digits: null,
    };
    currencies.set(code, group);
    const digits = policy({
      currencyCode: code,
      currencyDigits:
        row.digits ?? (code === outlet.currencyCode ? outlet.currencyDigits : undefined),
    }).currencyDigits;
    if (
      !row.complete ||
      ![row.units, row.revenue, row.metric, ...(revenueOnly ? [] : [row.cost])].every((value) =>
        Number.isFinite(Number(value))
      )
    ) {
      group.incomplete++;
      continue;
    }
    group.digits = Math.max(group.digits ?? 0, digits);
    if (margin && row.metric === null) {
      group.zeroRevenue++;
      continue;
    }
    // Round the Decimal128 text once, before conversion to binary floating
    // point. Percentages use two places even for zero- or three-place money.
    const money = { currencyDigits: digits };
    const metricScale = margin ? { currencyDigits: 2 } : money;
    let revenue, cost, metric;
    try {
      revenue = fromMinor(toMinor(row.revenue, money), money);
      cost = revenueOnly ? null : fromMinor(toMinor(row.cost, money), money);
      metric = revenueOnly ? revenue : fromMinor(toMinor(row.metric, metricScale), metricScale);
    } catch {
      group.incomplete++;
      continue;
    }
    if (losses && metric >= 0) {
      // A sub-minor-unit loss still needs review. Do not silently clear an alert.
      if (Number(row.gross) < 0) group.incomplete++;
      continue;
    }
    group.count++;
    if (exportGroups || group.rows.length < 500) {
      const label = row.label || row._id.id;
      const sku = row.sku === row.firstSku ? String(row.sku ?? '').trim() : '';
      group.rows.push([label, Number(row.units), revenue, cost, metric, sku]);
    }
  }
  const presentations = [],
    summaries = [];
  for (const [currency, group] of currencies) {
    group.digits ??=
      currency === outlet.currencyCode
        ? outlet.currencyDigits
        : policy({ currencyCode: currency }).currencyDigits;
    const names = new Map();
    for (const [name] of group.rows) names.set(name, (names.get(name) || 0) + 1);
    const ranked = group.rows.map(([name, units, revenue, cost, metric, sku]) => [
      names.get(name) > 1 && sku && sku !== name ? name + ' · ' + sku : name,
      units,
      revenue,
      ...(revenueOnly ? [] : [cost, metric]),
    ]);
    if (exportGroups)
      exportGroups.push({
        currency: currency || 'Outlet currency',
        ranked,
        incomplete: group.incomplete,
        zeroRevenue: group.zeroRevenue,
      });
    const rows = ranked.slice(0, 500);
    const coverage = group.incomplete
      ? group.incomplete +
        (group.incomplete === 1 ? ' product has' : ' products have') +
        ' incomplete or unallocated receipt data and cannot be ranked.'
      : '';
    const coverageLabel =
      rows.length < group.count
        ? 'Top ' + rows.length + ' of ' + group.count + ' products'
        : group.count + (group.count === 1 ? ' ranked product' : ' ranked products');
    presentations.push({
      version: 1,
      title: title + ' · ' + (currency || 'Outlet currency'),
      columns: [
        'Product',
        'Units',
        'Revenue before tax',
        ...(revenueOnly ? [] : ['Recorded cost', margin ? 'Gross margin (%)' : 'Gross profit']),
      ],
      rows,
      currencyDigits: group.digits,
      ...(rows.length > 10
        ? { paginate: true, layout: 'visitHistory' }
        : { chartColumn: revenueOnly ? 2 : 4 }),
      currencyColumns: revenueOnly ? [2] : margin ? [2, 3] : [2, 3, 4],
      ...(margin ? { percentageColumn: 4 } : {}),
      note: [
        coverageLabel + ' for ' + period.replace(/_/g, ' ') + '.',
        coverage,
        group.zeroRevenue ? group.zeroRevenue + ' excluded for zero revenue.' : '',
        'Revenue excludes tax and includes line discounts.',
        group.incomplete
          ? 'Check missing ' +
            (revenueOnly ? 'line amounts' : 'costs') +
            ' or tax, unreconciled refunds, bill-level discounts, inconsistent units or currency precision.'
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
    const label = currency || 'Outlet currency';
    if (losses) {
      summaries.push(
        group.count
          ? label +
              ' - ' +
              group.count +
              (group.count === 1 ? ' product had' : ' products had') +
              ' a verified gross loss.'
          : 'No verified product losses in ' + label + '.'
      );
    } else if (!rows.length) {
      summaries.push('No products had sufficient records for a ' + label + ' ranking.');
    } else if (revenueOnly) {
      summaries.push(
        rows[0][0] +
          ' had the highest verified revenue before tax at ' +
          [currency, rows[0][2].toFixed(group.digits)].filter(Boolean).join(' ') +
          '.'
      );
    } else if (margin) {
      summaries.push(
        rows[0][0] +
          ' had the highest verified gross margin at ' +
          rows[0][4].toFixed(2) +
          '% (' +
          label +
          ').'
      );
    } else {
      summaries.push(
        rows[0][0] +
          ' had the highest verified gross profit at ' +
          [currency, rows[0][4].toFixed(group.digits)].filter(Boolean).join(' ') +
          '.'
      );
    }
    if (coverage && !margin) summaries.push(coverage);
  }
  return {
    answer:
      summaries.join(' ') ||
      'No qualifying sale lines were recorded for ' + period.replace(/_/g, ' ') + '.',
    ...(losses
      ? {
          needsAttention: [...currencies.values()].some(
            (group) => group.count > 0 || group.incomplete > 0
          ),
        }
      : {}),
    presentations,
    metrics: [],
    source: title + ' from recorded sale lines',
  };
}
module.exports = { productProfit };
