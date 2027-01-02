'use strict';
const { salesRatio } = require('./ai-assist-sales-ratio');
const { toMinor, fromMinor } = require('../utils/currency');
const { postedSales } = require('../helpers/reportable-sales');

const { currencyCode, currencySymbol, currencyFractionDigits } = require('../utils/currency-label');
const moment = require('moment-timezone');
const {
  receiptAmountExpression,
  salesCurrencyGroup,
  invalidReceiptValue,
  checkedAmount,
} = require('./ai-assist-recorded-sales');

const intervals = {
  sales_forecast: 'month',
  weekly_sales: 'week',
  monthly_sales: 'month',
  daily_sales: 'day',
  hourly_sales: 'hour',
  weekday_sales: 'weekday',
  busy_hours: 'traffic',
};
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

async function read(model, range, interval, allowInvalidGroups = false, outlet) {
  if (!model.branchId || !model.licenseId)
    throw new Error('An authenticated shop and outlet are required for trends.');
  if (!Object.values(intervals).includes(interval)) throw new Error('Unsupported trend interval.');
  const from = new Date(range.start_date),
    to = new Date(range.end_date);
  if (!Number.isFinite(+from) || !Number.isFinite(+to))
    throw new Error('A valid report period is required.');
  if (from > to) return [];
  if (+to - +from > 367 * 86400000) throw new Error('Sales trends support periods up to one year.');
  const timezone = moment.tz.zone(model.timeZone) ? model.timeZone : 'UTC';
  const match = model.getContextMatch({
    date: { $gte: from, $lte: to },
    ...postedSales(),
  });
  const branches = await model.getCollection('branches');
  const branch =
    outlet ||
    (await branches.findOne(
      { _id: model.branchId, license: model.licenseId },
      { projection: { currency: 1 } }
    ));
  const outletCurrency =
    outlet?.currencyCode ||
    outlet?.currencySymbol ||
    currencyCode(branch?.currency) ||
    currencySymbol(branch?.currency);
  const sales = await model.getCollection('sales');
  const tick =
    interval === 'weekday'
      ? { $isoDayOfWeek: { date: '$date', timezone } }
      : interval === 'week'
        ? {
            $dateToString: {
              date: {
                $dateTrunc: { date: '$date', unit: 'week', startOfWeek: 'monday', timezone },
              },
              format: '%Y-%m-%d',
              timezone,
            },
          }
        : {
            $dateToString: {
              date: '$date',
              format: interval === 'month' ? '%Y-%m' : interval === 'day' ? '%Y-%m-%d' : '%H:00',
              timezone,
            },
          };
  if (interval === 'traffic') {
    // One completed receipt is one checkout, independent of the currency or bill value.
    const counts = await sales
      .aggregate(
        [
          { $match: match },
          {
            $group: {
              _id: { hour: tick, day: { $isoDayOfWeek: { date: '$date', timezone } } },
              transactions: { $sum: 1 },
            },
          },
          { $sort: { '_id.hour': 1, '_id.day': 1 } },
        ],
        { maxTimeMS: 15000 }
      )
      .toArray();
    const hours = new Map();
    for (const {
      _id: { hour, day },
      transactions,
    } of counts) {
      if (!hours.has(hour))
        hours.set(hour, { label: hour, transactions: 0, days: Array(7).fill(null) });
      const bucket = hours.get(hour);
      bucket.days[day - 1] = transactions;
      bucket.transactions += transactions;
    }
    return Array.from(hours.values());
  }
  const code = {
    $cond: [{ $eq: [{ $ifNull: ['$currencyCode', ''] }, ''] }, '$currency_code', '$currencyCode'],
  };
  const receiptCurrency = {
    $cond: [{ $eq: [{ $ifNull: ['$code', ''] }, ''] }, { $literal: outletCurrency }, '$code'],
  };
  const rows = await sales
    .aggregate(
      [
        { $match: match },
        // Keep item lines and payment detail out of the per-receipt projection.
        {
          $project: {
            _id: 0,
            tick,
            code,
            digits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
            receiptAmount: receiptAmountExpression(),
          },
        },
        {
          $group: {
            _id: {
              currency: salesCurrencyGroup(receiptCurrency),
              tick: '$tick',
            },
            digits: { $max: '$digits' },
            recordedCode: { $max: '$code' },
            transactions: { $sum: 1 },
            invalid: { $max: { $cond: [invalidReceiptValue(), 1, 0] } },
            amount: { $sum: '$receiptAmount' },
          },
        },
        { $sort: { _id: 1 } },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  const mixed = new Set(rows.map((row) => row._id.currency)).size > 1;
  const labeled = new Set(
    rows.filter((row) => row.recordedCode || row.digits != null).map((row) => row._id.currency)
  );
  return rows.map((row) => {
    const currency = row._id.currency;
    const digits =
      Number.isInteger(row.digits) && row.digits >= 0 && row.digits <= 4
        ? row.digits
        : outlet && currency === (outletCurrency === '₹' ? 'INR' : outletCurrency)
          ? outlet.currencyDigits
          : currencyFractionDigits(currency);
    let amount;
    try {
      amount = checkedAmount(row.invalid ? null : row.amount, digits);
    } catch (error) {
      if (!allowInvalidGroups || error.statusCode !== 409) throw error;
    }
    return {
      label: interval === 'weekday' ? weekdays[row._id.tick - 1] : row._id.tick,
      transactions: row.transactions,
      ...(amount === undefined ? { invalid: true } : {}),
      amount,
      ...(interval === 'month' ||
      interval === 'week' ||
      mixed ||
      labeled.has(currency) ||
      digits !== 2
        ? { currency, digits }
        : {}),
    };
  });
}

function calendarRequest(text) {
  return (
    /\b(?:calendar(?:[ -]heat[ -]?map)?|heat[ -]?map)\b/i.test(text) &&
    /\b(?:sales|revenue|takings)\b/i.test(text) &&
    !/\b(?:hours?|hourly|peak|busiest|traffic|average|employees?|cashiers?|customers?|products?|items?|profit|tax|refunds?|targets?|compare|comparison|calendar year|calendar month)\b/i.test(
      text
    )
  );
}

function dayGroups(question) {
  return /\bweekdays?\b/i.test(question) && /\bweekends?\b/i.test(question);
}

// Use outlet-local dates, not elapsed hours or days with recorded receipts.
// A group outside the selected window is absent, not a zero-sales period.
function groupedWeekdays(rows, start, end) {
  const digits = Math.max(...rows.map((row) => row.digits ?? 2));
  const policy = { currencyDigits: digits };
  const groups = ['Weekdays', 'Weekends'].map((label) => ({
    label,
    days: 0,
    transactions: 0,
    minor: 0,
  }));
  for (
    const date = start.clone().startOf('day');
    date.isSameOrBefore(end, 'day');
    date.add(1, 'day')
  )
    groups[Number(date.isoWeekday() > 5)].days++;
  for (const row of rows) {
    const group = groups[Number(weekdays.indexOf(row.label) >= 5)];
    group.minor += toMinor(row.amount, policy);
    group.transactions += row.transactions;
    if (!Number.isSafeInteger(group.minor))
      throw Object.assign(new Error('Check the recorded sale amounts.'), { statusCode: 409 });
  }
  const currency = rows[0].currency;
  const series = groups
    .filter((group) => group.days)
    .map((group) => ({
      ...group,
      amount: fromMinor(group.minor, policy),
      currency,
      digits,
    }));
  const report = seriesAnswer(series, 'dayGroups');
  const prefix = currency ? currency + ' ' : '';
  report.answer = groups
    .map((group) => {
      if (!group.days) return group.label + ' · outside the selected dates.';
      const total = fromMinor(group.minor, policy);
      return (
        group.label +
        ' · ' +
        prefix +
        total.toFixed(digits) +
        ' total · ' +
        salesRatio(total, group.days, digits).toFixed(digits) +
        '/day'
      );
    })
    .join('\n');
  report.presentation.columns.push('Days', 'Sales/day');
  report.presentation.rows.forEach((row, i) => {
    const { days, amount } = series[i];
    row.push(days, salesRatio(amount, days, digits));
  });
  report.presentation.calendarDates = [start.format('YYYY-MM-DD'), end.format('YYYY-MM-DD')];
  report.presentation.note =
    'Monday to Friday vs Saturday and Sunday. Daily averages count every selected calendar date, including days without sales. Fully returned sales are excluded.';
  return report;
}

function answer(rows, interval, period, timezone, range, question, repeatGroups = false) {
  const calendar = interval === 'day' &&
    range && {
      from: moment.tz(range.start_date, timezone).format('YYYY-MM-DD'),
      to: moment.tz(range.end_date, timezone).format('YYYY-MM-DD'),
      preferred: calendarRequest(question || ''),
    };
  if (interval === 'traffic') {
    const total = rows.reduce((sum, row) => sum + row.transactions, 0);
    const peak = Math.max(0, ...rows.map((row) => row.transactions));
    const times = rows.filter((row) => row.transactions === peak).map((row) => row.label);
    const title = 'Busiest business hours';
    const note =
      'Hourly totals combine all weekdays and currencies. The weekday breakdown splits each hour by day of the week. Hours without checkouts are omitted.';
    return {
      answer: total
        ? title +
          ' for ' +
          String(period).replace(/_/g, ' ') +
          ' (' +
          timezone +
          ') · ' +
          times.join(', ') +
          ' with ' +
          peak +
          (peak === 1 ? ' checkout' : ' checkouts') +
          (times.length > 1 ? ' each.' : '.')
        : 'No checkouts recorded for ' + String(period).replace(/_/g, ' ') + '.',
      metrics: rows.map((row) => ({ label: row.label, value: row.transactions })),
      presentation: {
        version: 1,
        title,
        columns: ['Hour starting', 'Checkouts'],
        rows: rows.map((row) => [row.label, row.transactions]),
        chartColumn: 1,
        note,
        ...(rows.length && rows.every((r) => Array.isArray(r.days))
          ? { weekdayCounts: rows.map((r) => r.days) }
          : {}),
        stats: [
          ['Checkouts', total],
          ['Peak hourly total', peak],
          ...(times.length ? [['Busiest hours', times.join(', ')]] : []),
        ],
      },
      source: 'Hourly checkout counts',
      link: '#/sales',
    };
  }
  const groups = new Map();
  for (const row of rows) {
    const key = row.currency || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const single = groups.size <= 1;
  const reports = (single ? [rows] : [...groups.values()]).map((series) =>
    seriesAnswer(series, interval, period, timezone, calendar)
  );
  if (interval === 'weekday') {
    const start = range?.start_date != null && moment.tz(range.start_date, timezone).locale('en');
    const end = range?.end_date != null && moment.tz(range.end_date, timezone).locale('en');
    const window =
      !start || !end || !start.isValid() || !end.isValid()
        ? String(period).replace(/_/g, ' ')
        : start.isSame(end, 'day')
          ? start.format('D MMM YYYY')
          : start.format(
              start.isSame(end, 'month') ? 'D' : start.isSame(end, 'year') ? 'D MMM' : 'D MMM YYYY'
            ) +
            ' to ' +
            end.format('D MMM YYYY');
    const split =
      rows.length &&
      (repeatGroups || dayGroups(question)) &&
      start?.isValid?.() &&
      end?.isValid?.() &&
      !end.isBefore(start) &&
      end.diff(start, 'days') <= 367;
    if (split) {
      const series = single ? [rows] : [...groups.values()];
      series.forEach((group, i) => {
        reports[i] = groupedWeekdays(group, start, end);
      });
    }
    for (const report of reports)
      report.presentation.note = window + ' (' + timezone + '). ' + report.presentation.note;
    if (single) {
      reports[0].answer = rows.length
        ? reports[0].answer + '\n' + window
        : 'No sales recorded · ' + window + '.';
    }
  }
  if (interval === 'weekday' && (repeatGroups || dayGroups(question))) reports[0].day_groups = true;
  if (single) return reports[0];

  return {
    answer:
      interval === 'weekday'
        ? reports.map((report) => report.answer).join('\n')
        : reports.map((report) => report.presentation.title + ': ' + report.answer).join('\n'),
    ...(reports[0].day_groups ? { day_groups: true } : {}),
    metrics: reports.flatMap((report) =>
      report.metrics.map((metric) => ({
        label: report.presentation.title + ' · ' + metric.label,
        value: metric.value,
      }))
    ),
    presentations: reports.map((report) => report.presentation),
    source: reports[0].source,
    link: '#/sales',
  };
}

function seriesAnswer(rows, interval, period, timezone, calendar) {
  const currency = rows[0]?.currency;
  const digits = rows.length ? Math.max(...rows.map((row) => row.digits ?? 2)) : 2;
  const amountLabel = currency ? 'Sales (' + currency + ')' : 'Sales (outlet currency)';
  const visible = interval === 'day' ? rows.slice(-31) : rows; // Compact metrics for chat history.
  const policy = { currencyDigits: digits };
  const total = fromMinor(
    rows.reduce((sum, row) => sum + toMinor(row.amount, policy), 0),
    policy
  );
  const transactions = rows.reduce((sum, row) => sum + row.transactions, 0);
  const [label, axis, periods] = {
    dayGroups: ['Weekday and weekend', 'Day group', 'Days'],
    weekday: ['Weekday', 'Weekday', 'Days'],
    day: ['Daily', 'Day', 'Days'],
    hour: ['Hourly', 'Hour', 'Hours'],
    week: ['Weekly', 'Week starting', 'Weeks'],
    month: ['Monthly', 'Month', 'Months'],
  }[interval] || ['Daily', 'Day', 'Days'];
  const high =
    interval === 'weekday' && rows.length ? Math.max(...rows.map((r) => r.amount)) : null;
  const winners = rows.filter((r) => r.amount === high).map((r) => r.label);
  const peak = rows.reduce(
    (best, row) => (!best || row.transactions > best.transactions ? row : best),
    null
  );
  const notes =
    interval === 'hour'
      ? 'Hours combine the same local hour across the selected period.'
      : periods + ' without sales are omitted from the table.';
  const when = String(period).replace(/_/g, ' ');
  const amount = (currency ? currency + ' ' : '') + total.toFixed(digits);
  const count = (n) => n + (n === 1 ? ' transaction' : ' transactions');
  let answer;
  if (!rows.length) answer = 'No sales were recorded for ' + when + '.';
  else if (high !== null)
    answer =
      'Highest sales · ' +
      winners.join(', ') +
      ' (' +
      (currency ? currency + ' ' : '') +
      high.toFixed(digits) +
      (winners.length > 1 ? ' each' : '') +
      ').';
  else {
    answer = label + ' sales for ' + when + ' · ' + amount + ' across ' + count(transactions) + '.';
    if (interval === 'hour') {
      const tied = rows.filter((row) => row.transactions === peak.transactions);
      answer +=
        '\n' +
        (tied.length === 1
          ? 'Busiest hour ' + peak.label + ' (' + timezone + ') · ' + count(peak.transactions) + '.'
          : tied.length +
            ' hours tied at ' +
            count(peak.transactions) +
            ' each (' +
            timezone +
            ').');
    }
  }
  return {
    answer,
    metrics: [
      { label: 'Sales', value: total.toFixed(digits) },
      { label: 'Transactions', value: transactions },
      ...visible.map((row) => ({
        label: row.label,
        value: `${row.amount.toFixed(digits)} · ${row.transactions} transaction${row.transactions === 1 ? '' : 's'}`,
      })),
    ],
    presentation: {
      version: 1,
      title: label + ' sales' + (currency ? ' · ' + currency : ''),
      ...(interval === 'weekday'
        ? {
            note: 'Totals combine each weekday across the period. Days without sales are omitted. Completed and partially returned sales are included. Fully returned sales are excluded.',
          }
        : rows.length
          ? {
              note:
                notes +
                ' Completed and partially returned sales count. Fully returned sales are excluded.',
            }
          : {}),
      columns: [axis, amountLabel, 'Transactions'],
      rows: rows.map((row) => [row.label, row.amount, row.transactions]),
      ...(rows.length > 31 ? { paginate: true } : {}),
      ...(calendar ? { calendar } : {}),
      currencyColumn: 1,
      currencyDigits: digits,
      ...(currency ? { currency } : {}),
      chartColumn: 1,
      timeAxis: interval,
      ...(interval === 'day' || interval === 'hour' ? { scatterColumn: 2 } : {}),
      stats: [
        [amountLabel, total.toFixed(digits)],
        ['Transactions', transactions],
        ...(transactions
          ? [['Average bill', salesRatio(total, transactions, digits).toFixed(digits)]]
          : []),
        ...(winners.length ? [['Highest sales', winners.join(', ')]] : []),
      ],
    },
    source: `${label} sales records`,
    link: '#/sales',
  };
}

module.exports = { read, answer, intervals, calendarRequest, dayGroups };
