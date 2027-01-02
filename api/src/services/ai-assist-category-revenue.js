'use strict';

const { couponStages } = require('./ai-assist-receipt-allocation');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const {
  recordedDecimal: decimal,
  recordedCode,
  salesCurrencyGroup,
  pendingRefund,
  receiptAmountExpression,
  invalidReceiptValue,
} = require('./ai-assist-recorded-sales');

const text = (input) => ({ $convert: { input, to: 'string', onError: '', onNull: '' } });
const amount = (line) => decimal({ $ifNull: [line + '.total_amount', line + '.total'] });
const quantity = (line) => decimal({ $ifNull: [line + '.item_quantity', line + '.quantity'] });

// Preserve the category on the invoice. A later catalogue move cannot rewrite
// past performance. Count each receipt's payable amount only once after unwind.
async function read(model, sales, match) {
  const branches = await model.getCollection('branches');
  const outlet = policy(
    (await branches.findOne(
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
    )) || {}
  );
  const fallback = outlet.currencyCode || outlet.currencySymbol || 'Outlet currency';
  const lines = { $cond: [{ $isArray: '$items' }, '$items', []] };
  const sum = {
    $reduce: { input: lines, initialValue: 0, in: { $add: ['$$value', amount('$$this')] } },
  };
  const valid = {
    $allElementsTrue: [
      {
        $map: {
          input: lines,
          in: {
            $and: [
              { $gte: [amount('$$this'), 0] },
              { $gt: [quantity('$$this'), 0] },
              { $lte: [amount('$$this'), Number.MAX_VALUE] },
              { $lte: [quantity('$$this'), Number.MAX_VALUE] },
            ],
          },
        },
      },
    ],
  };
  const matchesReturn = {
    $and: [
      { $eq: [sum, decimal('$items_total')] },
      { $gt: [decimal('$items_return_total'), 0] },
      { $eq: [decimal('$sales_total'), { $add: [sum, decimal('$items_return_total')] }] },
    ],
  };
  const cursor = sales.aggregate(
    [
      {
        $match: {
          ...match,
          deleted: { $ne: true },
          is_deleted: { $ne: true },
          training: { $ne: true },
          is_training: { $ne: true },
        },
      },
      ...couponStages(),
      // Use the same remaining amounts as the product ranking. Older bills
      // without a saved allocation retain their separate bill adjustments.
      {
        $project: {
          items: lines,
          allocated: '$allocationMatches',
          code: salesCurrencyGroup(recordedCode(fallback)),
          digits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
          bill: receiptAmountExpression(),
          usable: {
            $and: [
              { $gt: [{ $size: lines }, 0] },
              valid,
              { $or: [{ $not: ['$hasLinePayments'] }, '$allocationMatches'] },
              { $not: [pendingRefund()] },
              {
                $or: [
                  { $ne: ['$sale_process', 'PartialReturn'] },
                  '$allocationMatches',
                  matchesReturn,
                ],
              },
            ],
          },
        },
      },
      { $unwind: { path: '$items', includeArrayIndex: 'idx', preserveNullAndEmptyArrays: true } },
      {
        $set: {
          key: text('$items.category_id'),
          label: text('$items.category_name'),
          first: { $eq: [{ $ifNull: ['$idx', 0] }, 0] },
        },
      },
      {
        $group: {
          _id: {
            code: '$code',
            usable: '$usable',
            id: {
              $cond: [
                '$usable',
                { $cond: [{ $eq: ['$key', ''] }, { $concat: ['name:', '$label'] }, '$key'] },
                null,
              ],
            },
          },
          label: { $max: '$label' },
          allocated: { $max: '$allocated' },
          digits: { $max: '$digits' },
          minDigits: { $min: '$digits' },
          units: { $sum: quantity('$items') },
          amount: { $sum: { $cond: ['$allocated', '$items.allocatedAmount', amount('$items')] } },
          bills: { $sum: { $cond: ['$first', 1, 0] } },
          payable: {
            $sum: {
              $cond: [{ $and: ['$first', { $not: [invalidReceiptValue('$bill')] }] }, '$bill', 0],
            },
          },
          missing: { $sum: { $cond: [{ $and: ['$first', invalidReceiptValue('$bill')] }, 1, 0] } },
        },
      },
      { $sort: { '_id.code': 1, amount: -1, '_id.id': 1 } },
    ],
    { allowDiskUse: true, maxTimeMS: 15000 }
  );
  const currencies = new Map();
  for await (const entry of cursor) {
    const code = entry._id.code || fallback;
    const bucket = currencies.get(code) || {
      code,
      rows: [],
      excluded: 0,
      missing: 0,
      payable: 0,
      total: 0,
    };
    currencies.set(code, bucket);
    if (!entry._id.usable) {
      bucket.excluded += entry.bills;
      continue;
    }
    const currency = policy({
      currency: code,
      currencyDigits: entry.digits ?? (code === fallback ? outlet.currencyDigits : undefined),
    });
    const digits = currency.currencyDigits;
    if (entry.minDigits !== entry.digits || (bucket.digits != null && bucket.digits !== digits))
      throw new Error('Inconsistent receipt precision');
    bucket.digits = digits;
    const minor = toMinor(String(entry.amount), currency);
    if (entry.allocated) bucket.allocated = true;
    bucket.total += minor;
    bucket.payable += toMinor(String(entry.payable), currency);
    bucket.missing += entry.missing;
    if (![bucket.total, bucket.payable].every(Number.isSafeInteger))
      throw new Error('Category total outside supported range');
    const id = entry._id.id;
    bucket.rows.push({
      id,
      label: entry.label || (id === 'name:' ? 'Uncategorized' : 'Unnamed category'),
      amount: fromMinor(minor, currency),
      units: Number(entry.units),
    });
  }
  const groups = [...currencies.values()]
    .sort((a, b) => String(a.code).localeCompare(String(b.code)))
    .map((bucket) => {
      const scale = 10 ** (bucket.digits ?? 2);
      return {
        ...bucket,
        total: bucket.total / scale,
        payable: bucket.missing ? null : bucket.payable / scale,
        count: bucket.rows.length,
      };
    });
  return { groups, ...(groups.length === 1 ? groups[0] : { rows: [], count: 0 }) };
}

function answer({ groups }, period, preferPareto = false) {
  const notes = [],
    metrics = [],
    views = [];
  for (const { code, rows, total, payable, digits, excluded } of groups) {
    if (excluded)
      notes.push(
        code +
          ' · Excluded ' +
          excluded +
          (excluded === 1 ? ' receipt' : ' receipts') +
          ' with missing or unreconciled lines. Results are partial.'
      );
    if (!rows.length) continue;
    // Older receipts may carry a category name without an ID. Keep their
    // totals separate from identified categories that happen to share it.
    const counts = new Map();
    const nameOnly = (row) => String(row.id).startsWith('name:');
    for (const row of rows) {
      if (!nameOnly(row)) counts.set(row.label, (counts.get(row.label) || 0) + 1);
    }
    const reserved = new Set(rows.map((row) => row.label));
    const next = new Map();
    const display = rows.map((row) => {
      const label = row.label;
      const count = counts.get(label) || 0;
      if (nameOnly(row) ? !count : count < 2) return label;
      const base = nameOnly(row) ? label + ' (name only)' : label;
      let value = base;
      let index = next.get(base) || 1;
      while (reserved.has(value)) value = base + ' (' + index++ + ')';
      next.set(base, index);
      reserved.add(value);
      return value;
    });
    const share = (r) => (total > 0 ? Number(((r.amount / total) * 100).toFixed(2)) : null);
    const stats = [
      ['Category sales', total.toFixed(digits)],
      ['Categories', rows.length],
    ];
    if (payable !== null) {
      stats.push(
        ['Bill adjustments', (payable - total).toFixed(digits)],
        ['Receipt total', payable.toFixed(digits)]
      );
    } else
      notes.push(
        code + ' · Some receipt totals could not be verified. Only item amounts are available.'
      );
    if (total > 0) {
      const ties = rows.filter((r) => r.amount === rows[0].amount).length;
      notes.push(
        code +
          ' · ' +
          (ties > 1 ? ties + ' categories tied for first' : display[0] + ' led') +
          ' with ' +
          rows[0].amount.toFixed(digits) +
          ' (' +
          share(rows[0]) +
          '%' +
          (ties > 1 ? ' each' : '') +
          ').'
      );
    } else notes.push(code + ' · No positive category revenue.');
    metrics.push({ label: 'Category sales · ' + code, value: total.toFixed(digits) });
    const title = 'Sales by category' + (groups.length > 1 ? ' · ' + code : '');
    const warning = excluded
      ? 'Partial report · ' +
        excluded +
        (excluded === 1 ? ' receipt excluded' : ' receipts excluded')
      : '';
    // The shared report renderer accepts up to 500 paginated rows per view.
    // Keep the denominator and financial totals for the complete currency group.
    const values = rows.map((r, i) => [display[i], r.amount, share(r) ?? '—', r.units]);
    for (let start = 0; start < values.length; start += 500) {
      const page = values.slice(start, start + 500);
      const range =
        values.length > 500
          ? ' · ' + (start + 1) + '–' + (start + page.length) + ' of ' + values.length
          : '';
      views.push({
        version: 1,
        title: title + range,
        warning,
        ...(total > 0 && rows.length > 1 && rows.every((r) => r.amount >= 0)
          ? {
              ranking: { count: values.length, start, total, preferPareto },
            }
          : {}),
        columns: ['Category', 'Sales (' + code + ')', 'Share (%)', 'Units sold'],
        paginate: true,
        currency: code,
        currencyColumn: 1,
        currencyDigits: digits,
        percentageColumn: 2,
        chartColumn: 1,
        stats: start ? [] : stats,
        rows: page,
      });
    }
  }
  if (views.length)
    notes.push(
      groups.some((group) => group.allocated)
        ? 'Includes recorded line discounts. Other bill adjustments are shown separately.'
        : 'Based on sale lines before bill-level discounts and charges. Categories reflect the original receipts.'
    );
  return {
    answer: notes.length
      ? 'Category revenue for ' + period + '. ' + notes.join(' ')
      : 'No category sales were recorded for ' + period + '.',
    metrics,
    source: 'Sale line categories',
    link: '#/categoryReport',
    ...(views.length === 1 ? { presentation: views[0] } : { presentations: views }),
  };
}

module.exports = { read, answer };
