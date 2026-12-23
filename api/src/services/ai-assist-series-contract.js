'use strict';

const axes = {
  day: ['Day', 367, '^\\d{4}-\\d{2}-\\d{2}$'],
  hour: ['Hour', 24, '^(?:[01]\\d|2[0-3]):00$'],
  weekday: ['Weekday', 7, '^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$'],
};
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function output(axis, base) {
  const [label, limit, pattern] = axes[axis];
  const series = {
    ...base,
    required: [
      ...base.required,
      'timeAxis',
      'currencyDigits',
      'currencyColumn',
      'chartColumn',
      'stats',
    ],
    properties: {
      ...base.properties,
      timeAxis: { const: axis },
      currencyDigits: { type: 'integer', minimum: 0, maximum: 4 },
      currency: { type: 'string', pattern: '\\S' },
      chartColumn: { const: 1 },
      currencyColumn: { const: 1 },
      columns: {
        type: 'array',
        minItems: 3,
        maxItems: 3,
        items: [
          { const: label },
          { type: 'string', pattern: '^Sales \\(.+\\)$' },
          { const: 'Transactions' },
        ],
      },
      rows: {
        type: 'array',
        maxItems: limit,
        items: {
          type: 'array',
          minItems: 3,
          maxItems: 3,
          items: [
            { type: 'string', pattern },
            { type: 'number', minimum: 0 },
            { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
          ],
        },
      },
      stats: { ...base.properties.stats, minItems: 2, maxItems: axis === 'weekday' ? 4 : 3 },
    },
    description:
      'One currency per table. Rows contain a local time bucket, sales and bill count. ' +
      'Missing buckets are omitted. Average bill divides total sales by total bills, rounded once in the receipt currency.',
  };
  return { presentation: series, presentations: { type: 'array', items: series } };
}

// Check the exact amounts a client receives, independently of the aggregation.
function validSeries(view, axis) {
  const [label, limit, pattern] = axes[axis];
  const { columns, rows, currencyDigits: digits, stats, currency } = view;
  if (
    view.timeAxis !== axis ||
    view.currencyColumn !== 1 ||
    view.chartColumn !== 1 ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 4 ||
    !Array.isArray(stats) ||
    (currency !== undefined && (typeof currency !== 'string' || !currency.trim())) ||
    columns.length !== 3 ||
    columns[0] !== label ||
    columns[2] !== 'Transactions' ||
    columns[1] !== 'Sales (' + (currency || 'outlet currency') + ')' ||
    rows.length > limit
  )
    return false;
  const tick = new RegExp(pattern);
  let last = null,
    sum = 0n,
    count = 0;
  for (const [key, amount, bills] of rows) {
    if (typeof key !== 'string' || !tick.test(key)) return false;
    if (axis === 'day') {
      const date = new Date(key + 'T00:00:00Z');
      if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== key) return false;
    }
    const next = axis === 'weekday' ? weekdays.indexOf(key) : key;
    if (last !== null && next <= last) return false;
    last = next;
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      amount >= 1e21 ||
      !Number.isSafeInteger(bills) ||
      bills <= 0
    )
      return false;
    const fixed = amount.toFixed(digits);
    if (Number(fixed) !== amount) return false;
    sum += BigInt(fixed.replace('.', ''));
    count += bills;
  }
  if (!Number.isSafeInteger(count) || sum > BigInt(Number.MAX_SAFE_INTEGER)) return false;
  const money = (units) => {
    const s = String(units).padStart(digits + 1, '0');
    return digits ? s.slice(0, -digits) + '.' + s.slice(-digits) : s;
  };
  if (
    stats[0]?.[0] !== columns[1] ||
    stats[0]?.[1] !== money(sum) ||
    stats[1]?.[0] !== 'Transactions' ||
    stats[1]?.[1] !== count
  )
    return false;
  if (!count) return stats.length === 2;
  const n = BigInt(count);
  if (stats[2]?.[0] !== 'Average bill' || stats[2]?.[1] !== money((sum + n / 2n) / n)) return false;
  if (axis !== 'weekday') return stats.length === 3;
  const peak = Math.max(...rows.map((row) => row[1]));
  return (
    stats.length === 4 &&
    stats[3]?.[0] === 'Highest sales' &&
    stats[3]?.[1] ===
      rows
        .filter((row) => row[1] === peak)
        .map((row) => row[0])
        .join(', ')
  );
}

function validMetrics(data, axis) {
  if (data.metrics === undefined) return true;
  const views = data.presentations || (data.presentation ? [data.presentation] : []);
  const expected = views.flatMap((view) => {
    const rows = axis === 'day' ? view.rows.slice(-31) : view.rows;
    const prefix = views.length > 1 ? view.title + ' · ' : '';
    return [
      { label: prefix + 'Sales', value: view.stats[0][1] },
      { label: prefix + 'Transactions', value: view.stats[1][1] },
      ...rows.map(([tick, amount, bills]) => ({
        label: prefix + tick,
        value:
          amount.toFixed(view.currencyDigits) +
          ' · ' +
          bills +
          ' transaction' +
          (bills === 1 ? '' : 's'),
      })),
    ];
  });
  return require('node:util').isDeepStrictEqual(data.metrics, expected);
}

module.exports = { output, validSeries, validMetrics };
