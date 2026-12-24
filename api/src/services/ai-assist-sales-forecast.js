'use strict';

const moment = require('moment-timezone');
const { toMinor, fromMinor } = require('../utils/currency');

const horizon = /\b(?:next|coming|upcoming|following) (?:calendar )?month\b/i;
const future =
  /\b(?:forecast\w*|predict\w*|project(?:ed|ion|ions)?|expect\w*|anticipat\w*|estimate[ds]?|likely|will|might)\b/i;
const subject = /\b(?:sales|turnover|takings|revenue)\b/i;
const follow =
  /^(?:(?:and|what about|how about|forecast|predict|for)\s+)*(?:the )?(?:next|coming|upcoming) month[?.!]*$/i;
function matches(text) {
  return (
    subject.test(text) &&
    (horizon.test(text) ||
      (future.test(text) && /\b(?:forecast\w*|predict\w*|project(?:ed|ions?)?)\b/i.test(text))) &&
    !/\b(?:orders?|invoices?|create|schedule|send|edit|add|cancel|delete|restock|reorder|discounts?|promotions?|purchases?|stock|inventory)\b/i.test(
      text
    )
  );
}
function outlook(text) {
  return (
    horizon.test(text) &&
    /\b(?:shop|store|tills?|business|registers?|outlet)\b/i.test(text) &&
    /\b(?:take|taking|take in|bring in|earn|make|pull in|ring up|gross|turn over|come in)\b/i.test(
      text
    ) &&
    !/\b(?:deliver\w*|orders?|expense\w*|profit\w*|refunds?|purchases?|supplier\w*|customers?|payments?|schedule|send|create|items?|inventory|stock|tax|employees?)\b/i.test(
      text
    )
  );
}
function supported(text) {
  // Accept the outlet's own historical basis without dropping narrower filters.
  text = text
    .replace(/\b(bring|take|pull|come) in\b/gi, '$1')
    .replace(
      /\b(?:based on|from)\s+(?:(?:my|our|the)\s+)?(?:(?:past|historical|previous)\s+(?:sales|turnover|revenue)|sales history)\b/gi,
      'history'
    )
    .replace(
      /\b(?:for|in)\s+(?:the\s+)?(?=(?:next|coming|upcoming|following) (?:calendar )?month\b)/gi,
      ''
    );
  return (
    horizon.test(text) &&
    !/\b(?:only|except|excluding|from|without|across|sold|named|in|at|over|under|above|below|for (?!the (?:next|coming|upcoming) month|next month|this (?:shop|store))|for the last|by|based on|products?|items?|sku|employees?|cashiers?|clients?|customers?|categories|category|branches|outlets|cards?|cash|upi|credit|profit|margin|tax|gst|days?|weeks?|years?|quarter|months|today|tomorrow|daily|weekly|20\d\d)\b/i.test(
      text
    )
  );
}
function range(zone, at = new Date()) {
  const boundary = moment.tz(at, moment.tz.zone(zone) ? zone : 'UTC').startOf('month');
  return {
    start_date: boundary.clone().subtract(12, 'months').toDate(),
    end_date: boundary.clone().subtract(1, 'ms').toDate(),
    target: boundary.add(1, 'month').format('YYYY-MM'),
  };
}

// The present month is unfinished. Historical trials must skip that same gap.
function predict(months, index, days) {
  const sample = months.slice(index - 4, index - 1);
  if (sample.length !== 3 || sample.some((m) => !m.bills)) return null;
  const units = sample.reduce((sum, m) => sum + BigInt(m.units), 0n);
  const span = BigInt(sample.reduce((sum, m) => sum + m.days, 0));
  const estimate = Number((units * BigInt(days) + span / 2n) / span);
  return Number.isSafeInteger(estimate) ? estimate : null;
}

function answer(rows, range, zone) {
  const { target } = range;
  const groups = new Map(),
    notes = [],
    views = [];
  for (const row of rows) {
    if (!groups.has(row.currency)) groups.set(row.currency, new Map());
    const series = groups.get(row.currency);
    // Each input is already a monthly aggregate. Overwriting or summing duplicates
    // would make the result depend on delivery order or double-count receipts.
    series.set(row.label, series.has(row.label) ? { invalid: true } : row);
  }
  const needed =
    'I need sales in at least six consecutive completed months through last month to estimate ' +
    target +
    '.';
  for (const [code, series] of groups) {
    const records = [...series.values()];
    if (records.some((r) => r.invalid || !Number.isFinite(r.amount) || r.amount < 0)) {
      notes.push(
        code +
          ' · Forecast unavailable. Check missing or invalid receipt totals and remaining balances on partial returns.'
      );
      continue;
    }
    if (
      records.some(
        (r) =>
          !Number.isSafeInteger(r.transactions) ||
          r.transactions < 0 ||
          !Number.isInteger(r.digits ?? 2) ||
          r.digits < 0 ||
          r.digits > 4
      )
    ) {
      notes.push(
        code + ' · Forecast unavailable. Check missing or invalid monthly sales and bill counts.'
      );
      continue;
    }
    const digits = Math.max(...records.map((r) => r.digits ?? 2));
    if (records.some((r) => r.amount * 10 ** digits > Number.MAX_SAFE_INTEGER)) {
      notes.push(code + ' forecast range exceeds supported precision.');
      continue;
    }
    const policy = { currencyDigits: digits };
    const fmt = (n) => fromMinor(n, policy).toFixed(digits);
    const start = moment.tz(range.start_date, zone);
    const months = Array.from({ length: 12 }, (_, i) => {
      const tick = start.clone().add(i, 'months'),
        label = tick.format('YYYY-MM'),
        row = series.get(label);
      return {
        label,
        days: tick.daysInMonth(),
        bills: row?.transactions || 0,
        units: toMinor(row?.amount ?? 0, policy),
      };
    });
    const recent = months.slice(months.findLastIndex((m) => !m.bills) + 1);
    if (recent.length < 6) {
      notes.push(code + ' · ' + needed);
      continue;
    }
    const days = moment.utc(target, 'YYYY-MM').daysInMonth();
    const estimate = predict(recent, recent.length + 1, days);
    const past = recent.map((m, i) => (i < 4 ? null : predict(recent, i, m.days)));
    if (estimate === null || past.slice(4).includes(null)) {
      notes.push(code + ' forecast range exceeds supported precision.');
      continue;
    }
    const errors = [];
    const values = recent.map((m, i) => {
      const prior = past[i];
      if (prior !== null) errors.push(Math.abs(m.units - prior));
      return [m.label, fromMinor(m.units, policy), m.bills, prior === null ? '—' : fmt(prior)];
    });
    const count = BigInt(errors.length);
    const mae = Number((errors.reduce((sum, n) => sum + BigInt(n), 0n) + count / 2n) / count);
    const radius = Math.max(...errors);
    if (!Number.isSafeInteger(estimate + radius)) {
      notes.push(code + ' forecast range exceeds supported precision.');
      continue;
    }
    const projection = {
      month: target,
      value: fmt(estimate),
      low: fmt(Math.max(0, estimate - radius)),
      high: fmt(estimate + radius),
    };

    const warning =
      'Planning estimate only. This assumes a steady daily rate and ignores holidays, promotions and seasonality.';
    notes.push(
      code +
        ' ' +
        fmt(estimate) +
        ' estimated for ' +
        target +
        '. Mean absolute error was ' +
        fmt(mae) +
        ' over ' +
        errors.length +
        ' historical checks.'
    );
    views.push({
      version: 1,
      title: 'Sales outlook · ' + code,
      currency: code,
      currencyDigits: digits,
      stats: [
        ['Estimate · ' + target, fmt(estimate)],
        ['Mean absolute error', fmt(mae)],
        ['Historical checks', errors.length],
        ['Days forecast', days],
      ],
      columns: ['Month', 'Actual (' + code + ')', 'Bills', 'Past estimate'],
      rows: values,
      chartColumn: 1,
      currencyColumn: 1,
      timeAxis: 'month',
      projection,
      warning,
      note:
        'The range uses the largest absolute error in past checks, with a floor of zero. It is not a confidence interval. Each estimate uses sales per calendar day over three full months, skips one unfinished month and scales to the target month. Earlier estimates use only data available then. Dates use ' +
        zone +
        '.',
    });
  }
  return {
    answer: notes.join('\n') || needed,
    source: 'Monthly sales records',
    metrics: [],
    ...(views.length === 1 ? { presentation: views[0] } : { presentations: views }),
  };
}
module.exports = { outlook, matches, supported, follow, range, answer };
