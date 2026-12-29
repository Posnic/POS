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
  if (axis === 'weekday') {
    const grouped = structuredClone(series);
    grouped.required.push('calendarDates');
    const fields = grouped.properties;
    fields.timeAxis.const = 'dayGroups';
    fields.calendarDates = {
      type: 'array',
      minItems: 2,
      maxItems: 2,
      items: { type: 'string', pattern: axes.day[2] },
    };
    fields.columns.minItems = fields.columns.maxItems = 5;
    fields.columns.items[0].const = 'Day group';
    fields.columns.items.push({ const: 'Days' }, { const: 'Sales/day' });
    fields.rows.minItems = 1;
    fields.rows.maxItems = 2;
    const row = fields.rows.items;
    row.minItems = row.maxItems = 5;
    row.items[0].pattern = '^(Weekdays|Weekends)$';
    row.items[2].minimum = 0;
    row.items.push({ type: 'integer', minimum: 1, maximum: 368 }, { type: 'number', minimum: 0 });
    fields.stats.maxItems = 3;
    grouped.description =
      'Compare Monday through Friday with Saturday and Sunday. Sales per day include dates with zero sales.';
    const either = { oneOf: [series, grouped] };
    return { presentation: either, presentations: { type: 'array', items: either } };
  }
  return { presentation: series, presentations: { type: 'array', items: series } };
}

// Recount the local dates with UTC calendar arithmetic, independently of
// the reporting service's timezone-aware receipt aggregation.
function groupCounts(dates) {
  if (!Array.isArray(dates) || dates.length !== 2) return;
  const stamps = dates.map((date) => {
    if (typeof date !== 'string' || !new RegExp(axes.day[2]).test(date)) return;
    const time = Date.parse(date + 'T00:00:00Z');
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date) return time;
  });
  const [from, to] = stamps;
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to || to - from > 367 * 86400000)
    return;
  const counts = [0, 0];
  for (let d = from; d <= to; d += 86400000)
    counts[Number([0, 6].includes(new Date(d).getUTCDay()))]++;
  return counts;
}

// Check the exact amounts a client receives, independently of the aggregation.
function validSeries(view, axis) {
  const [label, limit, pattern] = axes[axis];
  const { columns, rows, currencyDigits: digits, stats, currency } = view;
  const groups = axis === 'weekday' && view.timeAxis === 'dayGroups';
  const counts = groups && groupCounts(view.calendarDates);
  if (
    groups &&
    (!counts ||
      rows.length !== counts.filter(Boolean).length ||
      columns[3] !== 'Days' ||
      columns[4] !== 'Sales/day')
  )
    return false;
  if (
    (!groups && view.timeAxis !== axis) ||
    view.currencyColumn !== 1 ||
    view.chartColumn !== 1 ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 4 ||
    !Array.isArray(stats) ||
    (currency !== undefined && (typeof currency !== 'string' || !currency.trim())) ||
    columns.length !== (groups ? 5 : 3) ||
    columns[0] !== (groups ? 'Day group' : label) ||
    columns[2] !== 'Transactions' ||
    columns[1] !== 'Sales (' + (currency || 'outlet currency') + ')' ||
    rows.length > limit
  )
    return false;
  const tick = new RegExp(pattern);
  let last = null,
    sum = 0n,
    count = 0;
  for (const [key, amount, bills, days, average] of rows) {
    if (groups) {
      const index = ['Weekdays', 'Weekends'].indexOf(key);
      if (
        index < 0 ||
        (index <= last && last !== null) ||
        !days ||
        days !== counts[index] ||
        !Number.isFinite(average)
      )
        return false;
      last = index;
    } else {
      if (typeof key !== 'string' || !tick.test(key)) return false;
      if (axis === 'day') {
        const date = new Date(key + 'T00:00:00Z');
        if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== key) return false;
      }
      const next = axis === 'weekday' ? weekdays.indexOf(key) : key;
      if (last !== null && next <= last) return false;
      last = next;
    }
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      amount >= 1e21 ||
      !Number.isSafeInteger(bills) ||
      (groups ? bills < 0 || (!bills && amount !== 0) : bills <= 0)
    )
      return false;
    const fixed = amount.toFixed(digits);
    if (Number(fixed) !== amount) return false;
    const units = BigInt(fixed.replace('.', ''));
    if (
      groups &&
      (average < 0 ||
        average >= 1e21 ||
        Number(average.toFixed(digits)) !== average ||
        BigInt(average.toFixed(digits).replace('.', '')) !==
          (units + BigInt(Math.floor(days / 2))) / BigInt(days))
    )
      return false;
    sum += units;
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
  if (groups || axis !== 'weekday') return stats.length === 3;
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
