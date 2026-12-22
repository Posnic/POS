'use strict';

const moment = require('moment-timezone');
const { toMinor, fromMinor } = require('../utils/currency');
const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const span =
  /(?:^|\s)([+-]?\d+(?:\.\d+)?|[a-z]+)[ -]+(?:(?:completed?|full|calendar)\s+)*months?\b/gi;
const axis =
  /\b(?:monthly|month[ -](?:by|over)[ -]month|(?:by|each|per) month|months|half[ -](?:a )?year)\b/i;
const restricted =
  /\b(?:expenses?|costs?|margin|profit|stock|forecast\w*|predict\w*|next|budget|customers?|suppliers?|employees?|cashier|categories|category|products?|items?|branches|outlets|upi|cash|cards?|discounts?|refunds?|returns?|purchases?|tax|gst|schedule|send|email|delete|edit|daily|weekly|hourly|each day|per day|by day|average bill|(?:which|what) (?:day|hour)|(?:best|top|peak|highest)[ -](?:(?:selling|grossing|sales) )?(?:day|hour)|(?:largest|biggest|highest|maximum) (?:bill|receipt|transaction))\b/i;
const follow =
  /^(?:(?:what about|and|for|show|now|instead)\s+)*(?:(?:the\s+)?(?:last|previous|past|trailing)\s+)?(?:\d+|[a-z]+)\s+(?:(?:complete[d]?|full|calendar)\s+)*months[.!?]*$/i;
const yearOnly =
  /^(?:(?:and|what about|how about|for)\s+)?(?:(?:this|last|previous) year|20\d{2})[?.!]*$/i;
const include =
  /^(?:also\s+)?(?:include|including|exclude|excluding|without|with)\s+(?:the\s+)?(?:current|this)\s+month[.!?]*$/i;

function matches(text) {
  // Route unfiltered calendar series locally. Leave additional dimensions,
  // named outlets and metrics for the planner instead of dropping them.
  const q = text
    .normalize('NFC')
    .replace(/[.?!।]+$/u, '')
    .trim();
  if (
    /^(?:(?:इस|पिछले|गत) (?:साल|वर्ष) (?:के |में )?)?(?:महीने दर महीने|मासिक|हर महीने की) (?:सेल्स|बिक्री)(?: का)?(?: ट्रेंड| रुझान)?(?: दिखाओ| दिखाएं| बताओ)?$/u.test(
      q
    ) ||
    /^(?:(?:இந்த|கடந்த) (?:ஆண்டு|ஆண்டில்|வருடம்) )?(?:மாதம் மாதமாக|மாதந்தோறும்|மாத வாரியாக|மாதாந்திர) (?:விற்பனை|வருவாய்)(?: போக்கை(?:க்)?| விவரம்)?(?: காட்டவும்| காட்டுங்கள்| சொல்லுங்கள்)?$/u.test(
      q
    )
  )
    return true;
  return (
    axis.test(text) &&
    /\b(?:sales|turnover|revenue|takings)\b/i.test(text) &&
    !restricted.test(text)
  );
}
function followUp(text, previous) {
  if (
    ['monthly_sales', 'sales_forecast'].includes(previous?.intent) &&
    require('./ai-assist-sales-forecast').follow.test(text.trim())
  )
    return { intent: 'sales_forecast', branch: previous.scope?.branch_id };
  if (yearOnly.test(text.trim()) && previous?.intent === 'monthly_sales')
    return { intent: 'monthly_sales', branch: previous.scope?.branch_id };
  if (include.test(text.trim()) && previous?.intent === 'monthly_sales' && previous.scope?.months)
    return {
      intent: 'monthly_sales',
      months: previous.scope.months,
      branch: previous.scope.branch_id,
    };
  if (
    follow.test(text.trim()) &&
    ['monthly_sales', 'daily_sales', 'sales', 'recorded_total'].includes(previous?.intent) &&
    !previous.scope?.tender &&
    !previous.sales_export?.tender
  )
    return { intent: 'monthly_sales', branch: previous.scope?.branch_id };
}
function range(question, timezone, prior = {}, at = new Date()) {
  const now = moment.tz(at, moment.tz.zone(timezone) ? timezone : 'UTC');
  const invalid = () => {
    throw Object.assign(
      new Error('Choose 1 to 12 calendar months or a single year for the outlet sales trend.'),
      { statusCode: 400 }
    );
  };
  // Comparing months within a single series needs no second date range.
  // Require the entire comparison to be understood before removing the verb.
  const comparison = question
    .trim()
    .match(/^(?:please\s+)?compare\s+(?:(?:my|our|the)\s+)?(.+?)[.!?]*$/i);
  if (comparison) {
    const metric = '(?:sales|revenue|turnover|takings)';
    const window =
      '(?:(?:last|past|previous) )?(?:[0-9]+|' +
      words.slice(2).join('|') +
      ') (?:(?:completed?|full|calendar) )*months';
    const series = new RegExp(
      '^(?:' +
        metric +
        ' (?:(?:for|over|in|across) )?(?:the )?' +
        window +
        '|' +
        window +
        ' (?:of )?' +
        metric +
        ')$',
      'i'
    );
    question = comparison[1].replace(/\s+/g, ' ');
    if (!series.test(question)) invalid();
  }
  if (
    restricted.test(question) ||
    /\b(?:since|between|until|weeks?|days?|compare|vs|versus|all time)\b/i.test(question)
  )
    invalid();
  if (
    /\b(?:quarter|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|yesterday|today|tomorrow|lifetime)\b/i.test(
      question.replace(/\bmay i\b/i, '')
    )
  )
    invalid();
  const local = require('./ask-posnic.service').localPeriod(question);
  const localYear = local === 'year' || local === 'last_year';
  const year = question.match(/\b(?:(this|last|previous|current) year|(20\d\d))\b/i);
  const normalized = question.replace(
    /\bmonth[ -](?:by|over)[ -]month\b|\b(?:by|each|per) month\b/gi,
    ' '
  );
  const counts = [...normalized.matchAll(span)].filter(
    (match) => !/^((?:this|current|the|a) month)$/i.test(match[0].trim())
  );
  if (counts.length > 1) invalid();
  const matched = counts[0];
  if (localYear && (year || matched)) invalid();
  if (localYear || (year && !matched)) {
    const number = localYear
      ? now.year() - Number(local === 'last_year')
      : year[2]
        ? Number(year[2])
        : now.year() - Number(/last|previous/i.test(year[1]));
    if (
      number > now.year() ||
      (question.match(/\b20\d\d\b/g) || []).length > 1 ||
      /\d{4}-\d/.test(question)
    )
      invalid();
    const start = now.clone().year(number).startOf('year');
    return {
      start_date: start.toDate(),
      end_date: number === now.year() ? now.toDate() : start.clone().endOf('year').toDate(),
      label: String(number),
    };
  }
  const raw = matched?.[1].toLowerCase();
  let count = prior.months || 6;
  if (raw && !/^(?:each|by|per|over|this|current|a)$/.test(raw)) {
    count = /^\d+$/.test(raw) ? Number(raw) : words.indexOf(raw);
    if (['previous', 'last', 'past'].includes(raw)) count = 1;
  }
  if (
    year ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > 12 ||
    (question.match(/\bmonths\b/gi) || []).length > 1
  )
    invalid();
  const current =
    (!matched &&
      /\b(?:this|current) month\b/i.test(question) &&
      !prior.months &&
      !include.test(question.trim())) ||
    /\b(?:including|include|through|with)\s+(?:the\s+)?(?:current|this)\s+month\b/i.test(question);
  if (current && !matched && !prior.months && !/\bhalf[ -](?:a )?year\b/i.test(question)) count = 1;
  const boundary = now.clone().startOf('month');
  const start = boundary.clone().subtract(count - Number(current), 'months');
  const end = current ? now : boundary.clone().subtract(1, 'ms');
  return {
    start_date: start.toDate(),
    end_date: end.toDate(),
    months: count,
    label: start.format('MMM YYYY') + ' – ' + end.format('MMM YYYY') + (current ? ' to date' : ''),
  };
}

const weekAxis = /\b(?:weekly|week[ -](?:by|over)[ -]week|(?:by|each|per) week|weeks)\b/i;
function weekly(text) {
  return (
    weekAxis.test(text) &&
    /\b(?:sales|turnover|revenue|takings)\b/i.test(text) &&
    !restricted.test(text.replace(/\bweekly\b/gi, '')) &&
    !/\b(?:monthly|average|vs|versus|compare|send|schedule|every week|per employee)\b/i.test(text)
  );
}
const currentWeek =
  /\b(include|including|exclude|excluding|without|with)\s+(?:the\s+)?(?:current|this)\s+week\b/gi;
function weekChange(question) {
  const clean = question
    .trim()
    .replace(/^(?:(?:also|please)\s+)*/i, '')
    .replace(/[!?.]+$/, '');
  return clean !== '' && !clean.replace(currentWeek, '');
}
function weekRange(question, zone, selected, at = new Date(), priorWeeks) {
  const now = moment.tz(at, moment.tz.zone(zone) ? zone : 'UTC');
  const modifiers = [...question.matchAll(currentWeek)];
  const current = /^(?:include|including|with)$/i.test(modifiers[0]?.[1] || '');
  const normalized = question
    .replace(currentWeek, ' ')
    .replace(/\bweek[ -](?:by|over)[ -]week\b|\b(?:by|each|per) week\b/gi, ' ');
  const spans = [
    ...normalized.matchAll(
      /(?:^|\s)([+-]?\d+(?:\.\d+)?|[a-z]+)[ -]+(?:(?:completed?|full|calendar)\s+)*weeks\b/gi
    ),
  ];
  const invalid = () => {
    throw Object.assign(
      new Error('Choose 1 to 52 weeks or a single date range for weekly sales.'),
      { statusCode: 400 }
    );
  };
  if (spans.length > 1 || (/\bweeks\b/i.test(normalized) && !spans.length)) invalid();
  const dated =
    /\b(?:today|yesterday|week|months?|year|days?|20\d\d|jan(?:uary)?|feb(?:ruary)?|march|april|may|june|july|august|september|october|november|december)\b/i.test(
      normalized
    );
  if (
    modifiers.length > 1 ||
    /\b(?:including|include|excluding|exclude|without|with)\b/i.test(normalized) ||
    (modifiers.length && dated) ||
    (current && /\b(?:completed?|full)\s+weeks\b/i.test(normalized))
  )
    invalid();
  if (dated) {
    if (spans.length || !selected?.start_date || !selected.end_date) invalid();
    return { ...selected, end_date: new Date(Math.min(+now, +new Date(selected.end_date))) };
  }
  const token = spans[0]?.[1]?.toLowerCase() ?? String(priorWeeks ?? 8);
  const count = /^\d+$/.test(token) ? Number(token) : words.indexOf(token);
  if (count < 1 || count > 52) invalid();
  const boundary = now.clone().startOf('isoWeek');
  const start = boundary.clone().subtract(count - Number(current), 'weeks');
  const end = current ? now : boundary.clone().subtract(1, 'ms');
  return {
    start_date: start.toDate(),
    end_date: end.toDate(),
    weeks: count,
    label:
      start.format('D MMM YYYY') + ' – ' + end.format('D MMM YYYY') + (current ? ' to date' : ''),
  };
}
function answer(rows, range, zone, interval = 'month') {
  const week = interval === 'week',
    unitName = week ? 'isoWeek' : 'month',
    title = week ? 'Weekly sales' : 'Monthly sales';
  if (!rows.length)
    return {
      answer:
        'No sales were recorded for ' +
        (range.sessionClipped ? 'the visible session' : range.label) +
        '.',
      metrics: [],
      presentations: [],
      source: title + ' records',
    };
  zone = moment.tz.zone(zone) ? zone : 'UTC';
  const from = moment.tz(range.start_date, zone),
    to = moment.tz(range.end_date, zone);
  const invalidTrend = () => {
    throw Object.assign(new Error(title + ' records could not be reconciled.'), {
      statusCode: 409,
    });
  };
  if (!['week', 'month'].includes(interval) || !from.isValid() || !to.isValid() || from.isAfter(to))
    invalidTrend();
  const ticks = [];
  for (let tick = from.clone().startOf(unitName); tick.isSameOrBefore(to); tick.add(1, interval)) {
    if (ticks.length >= (week ? 52 : 12)) invalidTrend();
    ticks.push({
      label: tick.format(week ? 'YYYY-MM-DD' : 'YYYY-MM'),
      partial: tick.isBefore(from) || tick.clone().endOf(unitName).isAfter(to),
    });
  }
  const groups = new Map(),
    notes = [],
    views = [];
  for (const row of rows) {
    if (
      !row ||
      row.invalid ||
      !ticks.some((t) => t.label === row.label) ||
      typeof row.currency !== 'string' ||
      !row.currency.trim() ||
      !Number.isInteger(row.digits) ||
      row.digits < 0 ||
      row.digits > 4 ||
      !Number.isFinite(row.amount) ||
      row.amount < 0 ||
      Number(row.amount.toFixed(row.digits)) !== row.amount ||
      !Number.isSafeInteger(row.transactions) ||
      row.transactions < 1
    )
      invalidTrend();
    const code = row.currency;
    if (groups.get(code)?.has(row.label)) invalidTrend();
    if (!groups.has(code)) groups.set(code, new Map());
    groups.get(code).set(row.label, row);
  }
  for (const [code, byMonth] of groups) {
    const digits = Math.max(...[...byMonth.values()].map((row) => row.digits ?? 2));
    const unit = { currencyDigits: digits },
      money = (value) => {
        const fixed = fromMinor(value, unit).toFixed(digits);
        if (toMinor(fixed, unit) !== value) invalidTrend();
        return fixed;
      };
    let total = 0,
      count = 0;
    const full = [],
      values = [];
    for (const { label, partial } of ticks) {
      const row = byMonth.get(label);
      const amount = row ? toMinor(row.amount, unit) : 0;
      if (row && Number(money(amount)) !== row.amount) invalidTrend();
      total += amount;
      count += row?.transactions ?? 0;
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger(count)) invalidTrend();
      if (!partial) full.push({ label, amount });
      values.push([
        label,
        fromMinor(amount, unit),
        row?.transactions ?? 0,
        partial ? 'Partial' : 'Full',
      ]);
    }
    const stats = [
      ['Sales (' + code + ')', money(total)],
      ['Bills', count],
    ];
    let note =
      code + ' ' + money(total) + ' across ' + count + (count === 1 ? ' bill.' : ' bills.');
    if (full.length >= 2) {
      const first = full[0],
        last = full.at(-1),
        delta = last.amount - first.amount;
      const movement =
        delta === 0
          ? 'unchanged'
          : (delta > 0 ? 'up ' : 'down ') +
            money(Math.abs(delta)) +
            (first.amount > 0
              ? ' (' + ((Math.abs(delta) * 100) / first.amount).toFixed(1) + '%)'
              : '');
      note += ' ' + last.label + ' was ' + movement + ' compared with ' + first.label + '.';
      const peak = Math.max(...full.map((r) => r.amount));
      if (peak > 0)
        stats.push(
          [
            'Highest full ' + interval,
            full
              .filter((r) => r.amount === peak)
              .map((r) => r.label)
              .join(', '),
          ],
          ['Peak sales', money(peak)]
        );
    }
    notes.push(note);
    views.push({
      version: 1,
      title: title + ' · ' + code,
      currency: code,
      currencyDigits: digits,
      columns: [week ? 'Week starting' : 'Month', 'Sales (' + code + ')', 'Bills', 'Period'],
      rows: values,
      chartColumn: 1,
      currencyColumn: 1,
      timeAxis: interval,
      stats,
      ...(!ticks.some((t) => t.partial) ? { scatterColumn: 2 } : {}),
      warning: [
        range.sessionClipped ? 'Only the current session is visible.' : '',
        ticks.some((t) => t.partial)
          ? 'Partial ' + interval + 's are excluded from comparisons.'
          : '',
      ]
        .filter(Boolean)
        .join(' '),
      note: 'Zero bills means no recorded sales in this currency. Dates use ' + zone + '.',
    });
  }
  return {
    answer:
      'Sales trend · ' +
      (range.sessionClipped ? 'current session' : range.label) +
      '\n' +
      notes.join('\n'),
    metrics: [],
    source: title + ' records',
    ...(views.length === 1 ? { presentation: views[0] } : { presentations: views }),
  };
}
module.exports = {
  weekly,
  weekChange,
  weekRange,
  hasAxis: (q) => axis.test(q) && !restricted.test(q),
  matches,
  range,
  answer,
  followUp,
  needsContext: (q) =>
    require('./ai-assist-sales-forecast').follow.test(q.trim()) ||
    yearOnly.test(q.trim()) ||
    follow.test(q.trim()) ||
    include.test(q.trim()),
};
