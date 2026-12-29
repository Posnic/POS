'use strict';

const { reportableSales } = require('../helpers/reportable-sales');
const { policy, toMinor, fromMinor } = require('../utils/currency');

const { recordedDecimal: numeric } = require('./ai-assist-recorded-sales');
const { couponStages } = require('./ai-assist-receipt-allocation');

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

async function productProfit(
  model,
  range,
  period,
  intent = 'product_profit',
  exportGroups,
  productIds,
  selectedName,
  unitsOnly = false
) {
  const zeroTax = intent === 'zero_tax_sales';
  const revenueOnly = zeroTax || intent === 'product_revenue';
  const opportunities = intent === 'profit_opportunities';
  const gap = { $subtract: ['$cost', { $subtract: ['$amount', '$tax'] }] };
  const below = { $gt: [gap, 0] };
  const negativeMargin = intent === 'negative_product_margin';
  const margin = negativeMargin || intent === 'product_margin';
  const losses = intent === 'product_loss';
  const title = revenueOnly
    ? zeroTax
      ? 'Sales with zero recorded tax'
      : 'Product revenue before tax'
    : margin
      ? negativeMargin
        ? 'Negative product gross margins'
        : 'Product gross margin'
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
    ...(productIds
      ? require('../helpers/reportable-sales').postedSales()
      : {
          ...reportableSales(),
          training: { $ne: true },
          is_training: { $ne: true },
          deleted: { $ne: true },
          is_deleted: { $ne: true },
        }),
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
              ...(productIds
                ? [{ $not: [require('./ai-assist-recorded-sales').pendingRefund()] }]
                : []),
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
      ...(productIds
        ? [{ $match: { $expr: { $in: [{ $toString: '$product' }, productIds] } } }]
        : []),
      // Filter before grouping. The same product can occur on both taxed
      // and untaxed lines. Keep unknown amounts separate for coverage.
      ...(zeroTax
        ? [{ $match: { $or: [{ complete: false }, { tax: 0, amount: { $gt: 0 } }] } }]
        : []),
      {
        $group: {
          _id: {
            code: productIds
              ? require('./ai-assist-recorded-sales').salesCurrencyGroup('$code')
              : '$code',
            id: { $toString: '$product' },
            ...(zeroTax ? { verified: '$complete' } : {}),
          },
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
          ...(productIds
            ? {
                average: {
                  $cond: [{ $gt: ['$units', 0] }, { $divide: ['$revenue', '$units'] }, null],
                },
              }
            : {}),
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
          ...(opportunities
            ? { gap: -1, metric: -1 }
            : { metric: losses || negativeMargin ? 1 : -1 }),
          label: 1,
          '_id.id': 1,
        },
      },
    ],
    { maxTimeMS: 15000, allowDiskUse: true }
  );
  if (productIds && !selectedName) return { groups, outlet };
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
    if ((losses || negativeMargin) && metric >= 0) {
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
    const label = currency || 'Outlet currency';
    if (selectedName) {
      const metricName = unitsOnly
        ? 'Units sold'
        : margin
          ? 'Gross margin'
          : revenueOnly
            ? 'Revenue before tax'
            : 'Gross profit';
      const when = period.replace(/_/g, ' ');
      const row = rows[0];
      if (!row || group.incomplete) {
        summaries.push(
          selectedName +
            ' · ' +
            metricName +
            ' unavailable for ' +
            label +
            '. ' +
            (group.zeroRevenue ? 'Revenue before tax was zero.' : 'Check receipt data and refunds.')
        );
      } else {
        const value = unitsOnly
          ? String(row[1])
          : margin
            ? row[4].toFixed(2) + '%'
            : label + ' ' + row[revenueOnly ? 2 : 4].toFixed(group.digits);
        summaries.push(
          selectedName +
            ' · ' +
            metricName +
            ' ' +
            when +
            ': ' +
            value +
            (unitsOnly && currencies.size > 1 ? ' (' + label + ')' : '') +
            '.'
        );
      }
      continue;
    }
    const coverage =
      zeroTax && group.incomplete
        ? 'Excluded incomplete receipt data for ' +
          group.incomplete +
          (group.incomplete === 1 ? ' product.' : ' products.')
        : group.incomplete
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
        zeroTax
          ? 'Only positive-value sales with an explicit zero tax amount. This does not establish tax exemption.'
          : 'Revenue excludes tax and includes line discounts.',
        group.incomplete
          ? 'Check missing ' +
            (revenueOnly ? 'line amounts' : 'costs') +
            ' or tax, unreconciled refunds, bill-level discounts, inconsistent units or currency precision.'
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
    if (zeroTax) {
      summaries.push(
        group.count
          ? label +
              ' · ' +
              group.count +
              (group.count === 1 ? ' product sold' : ' products sold') +
              ' with zero recorded tax for ' +
              period.replace(/_/g, ' ') +
              '.'
          : 'No verified sales with zero recorded tax in ' + label + '.'
      );
    } else if (negativeMargin) {
      summaries.push(
        group.count
          ? label +
              ' · ' +
              group.count +
              (group.count === 1 ? ' product had' : ' products had') +
              ' a negative gross margin. ' +
              rows[0][0] +
              ' was lowest at ' +
              rows[0][4].toFixed(2) +
              '%.'
          : 'No verified negative gross margins in ' + label + '.'
      );
      if (group.zeroRevenue) summaries.push(group.zeroRevenue + ' excluded for zero revenue.');
    } else if (losses) {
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
    if (coverage && (!margin || negativeMargin)) summaries.push(coverage);
  }
  return {
    answer:
      summaries.join(' ') ||
      (selectedName
        ? 'No qualifying sales of ' + selectedName + ' for '
        : zeroTax
          ? 'No qualifying sales with zero recorded tax for '
          : 'No qualifying sale lines were recorded for ') +
        period.replace(/_/g, ' ') +
        '.',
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
