'use strict';

const moment = require('moment-timezone');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const { profitGroups } = require('./ask-posnic-scheduled-financials');
const { allowed } = require('./ai-assist-business-review');

const intents = ['promotion_margin', 'promotion_windows', 'promotion_losses'];
function discovery(text) {
  return (
    /\b(?:promotions?|promos?|campaigns?|coupons?|offers?|voucher codes?)\b/i.test(text) &&
    /\b(?:bills?|turnover|spend|sales|revenue|red|black|return on|margins?|losses|earned|compare|performed|results|contributed|worthwhile|made|lost|recovered|costs?)\b/i.test(
      text
    ) &&
    !/\b(?:new|add|edit|set|make a|create|remove|delete|send|plan|predict|schedule|apply|issue|disable|enable|launch|redeem|how to|refund|print)\b/i.test(
      text
    )
  );
}
function detect(text) {
  if (
    !/\b(?:promotions?|promos?|campaigns?|coupons?|offers?)\b/i.test(text) ||
    /\b(?:add|edit|set|make(?!\s+(?:any\s+)?money\b)|create|remove|delete|send|plan|predict|schedule|apply|issue|disable|enable|launch)\b/i.test(
      text
    )
  )
    return;
  if (/\bbefore\b/i.test(text) && /\bafter\b/i.test(text)) return 'promotion_windows';
  if (
    /\b(?:poor(?:ly)?|worst|underperform\w*|loss[- ]making|unprofitable|losing money|break[- ]?even|lost money)\b/i.test(
      text
    ) &&
    /\b(?:promotions|coupons|campaigns|offers|promos)\b/i.test(text)
  )
    return 'promotion_losses';
  if (
    /\b(?:profit\w*|margin\w*|earn\w*|made (?:any )?money|make (?:any )?money|lose money|lost money|loss)\b/i.test(
      text
    )
  )
    return 'promotion_margin';
}

function windowFor(c, zone) {
  const tz = c.calendar_zone || zone;
  if (!moment.tz.zone(tz) || !c.start_date || !c.end_date) return;
  const day = (value) => moment.tz(moment.utc(value).format('YYYY-MM-DD'), tz);
  const start = day(c.start_date),
    end = day(c.end_date).endOf('day');
  if (!start.isValid() || !end.isValid() || end.isBefore(start)) return;
  return { start, end };
}
function table(title, columns, rows, note) {
  return { version: 1, title, layout: 'visitHistory', columns, rows, note, paginate: true };
}
function present(answer, view) {
  return {
    answer,
    summary: answer,
    metrics: [],
    source: 'Outlet receipts and coupon redemptions',
    ...(view ? { presentation: view } : {}),
  };
}
function money(row, key) {
  return row.invalid || (key === 'gross_profit' && !row.cost_reliable)
    ? 'Unavailable'
    : row[key].toFixed(row.currency.currencyDigits);
}
function change(a, b) {
  if (!a || !b || a.invalid || b.invalid || a.currency.currencyDigits !== b.currency.currencyDigits)
    return '—';
  const currency = b.currency;
  const diff = toMinor(b.revenue, currency) - toMinor(a.revenue, currency);
  return (diff > 0 ? '+' : '') + fromMinor(diff, currency).toFixed(currency.currencyDigits);
}

async function compare(model, home, coupon, start, end, now) {
  const days = end.clone().startOf('day').diff(start, 'days') + 1;
  const prior = start.clone().subtract(days, 'days'),
    after = end.clone().add(days, 'days');
  const periods = [
    ['Before', prior, start.clone().subtract(1, 'ms')],
    ['During', start, end],
    ['After', end.clone().add(1, 'ms'), after],
  ];
  const rows = [],
    before = new Map();
  for (const [label, from, to] of periods) {
    const dates = from.format('YYYY-MM-DD') + ' – ' + to.format('YYYY-MM-DD');
    if (to.valueOf() > now) {
      rows.push([label, dates, '—', 'Pending', '—', '—']);
      continue;
    }
    const totals = await profitGroups(
      model,
      { starting_date: from.toDate(), ending_date: to.toDate() },
      home,
      false
    );
    if (!totals.size) rows.push([label, dates, '—', 'No sales', '0', '—']);
    for (const [code, row] of totals) {
      if (label === 'Before') before.set(code, row);
      rows.push([
        label,
        dates,
        code,
        money(row, 'revenue'),
        row.invalid ? '—' : row.bills,
        label === 'Before' ? '—' : change(before.get(code), row),
      ]);
    }
  }
  return present(
    'Outlet sales around ' +
      coupon.code +
      ' in equal ' +
      days +
      '-day windows. ' +
      (after.valueOf() > now ? 'The after period is still incomplete. ' : '') +
      'These changes do not establish what the promotion caused.',
    table(
      'Sales around ' + coupon.code,
      ['Period', 'Local dates', 'Currency', 'Sales', 'Bills', 'Vs before'],
      rows,
      'All posted outlet sales after returns, excluding tax. Each period uses ' +
        start.tz() +
        ' calendar days. Pending periods are excluded.'
    )
  );
}

const follow =
  /^(?:(?:and|now|show|compare|what about|how about|was|did|show me)\s+)*(?:(?:its |it |the |that )?(?:gross )?(?:profit(?:able|ability)?|make money)|(?:sales )?before and after(?: it)?)[?.!]*$/i;

// A short answer can complete an outstanding read-only choice. Never treat
// arbitrary text in a new conversation as a request to look up a coupon.
function replyCode(text) {
  const match =
    /^(?:(?:coupon|offer|promo(?:tion)?|campaign)(?:\s+code)?\s+)?["'#]?([a-z0-9_-]{2,32})["']?[?.!]*$/i.exec(
      text.trim()
    );
  if (
    !match ||
    /^(?:cancel|stop|no|yes|ok|help|thanks|today|yesterday|tomorrow|sales|stock|inventory|profit|tax|print|refund|return|employees|customers|purchases|reports|settings|support|back|skip)$/i.test(
      match[1]
    )
  )
    return;
  return match[1].toUpperCase();
}

async function chooseCoupon(model, coupons, period, now, message, subset) {
  const bounds =
    period && require('./ask-posnic.service').dateRange(period, model.timeZone, new Date(now));
  const from = bounds ? +bounds.start_date : -Infinity;
  const to = bounds ? Math.min(now, +bounds.end_date) : now;
  // Stored dates are UTC calendar labels. Allow a day either side of the
  // outlet boundary in the query, then check each offer in its calendar zone.
  const selector = {
    start_date: { $ne: null, $lte: new Date(to + 86400000) },
    end_date: { $ne: null },
  };
  if (bounds) selector.end_date.$gte = new Date(from - 86400000);
  else selector.end_date.$lte = new Date(now);
  if (subset?.length) selector.code = { $in: subset };
  const matches = await coupons
    .find(model.getContextMatch(selector), {
      projection: { code: 1, start_date: 1, end_date: 1, calendar_zone: 1 },
    })
    .sort({ end_date: -1, code: 1 })
    .limit(101)
    .toArray();
  const choices = new Set();
  for (const c of matches) {
    const w = windowFor(c, model.timeZone);
    if (!w || +w.start > to || +w.end < from || (!period && +w.end > now)) continue;
    if (typeof c.code === 'string' && /^[A-Z0-9_-]{2,32}$/.test(c.code)) choices.add(c.code);
    if (choices.size === 4) break;
  }
  return { ...present(message), promotion_choices: [...choices], ...(period ? { period } : {}) };
}

function switchCode(text) {
  const match =
    /^(?:and|what about|how about|instead(?: use)?|check|show me)\s+(?:(?:the\s+)?(coupon|promo(?:tion)?|offer|campaign)(?:\s+code)?\s+)?["'#]?([a-z0-9_-]{2,32})["']?[?.!]*$/i.exec(
      text.trim()
    );
  if (!match) return;
  const code = match[2];
  // Bare follow-ups need an identifier signal, so "what about yesterday?"
  // or another report name can still go to the normal conversation router.
  if (!match[1] && (!/[a-z]/i.test(code) || !/[\d_-]/.test(code))) return;
  return code.toUpperCase();
}

// Resolve a reference against the outlet's recorded codes before considering
// recency. Word order alone cannot distinguish "CLEAR coupon" from "coupon CLEAR".
async function couponReference(model, coupons, question) {
  const text = question.replace(/[“”‘’]/g, '"');
  const explicit = new Set();
  for (const match of text.matchAll(
    /\b(?:coupon|promo(?:tion)?|offer|campaign)\s*(?:(?:code|named|called)\b\s*[:#-]?|[:#])\s*["']?([a-z0-9_-]+)\b/gi
  ))
    explicit.add(match[1].toUpperCase());
  for (const match of text.matchAll(/(?:^|\s)["']([a-z0-9_-]+)["'](?=$|[\s.,?!])/gi))
    explicit.add(match[1].toUpperCase());
  const words = text.match(/[a-z0-9_-]+/gi) || [];
  const candidates = new Set(words.map((s) => s.toUpperCase()).filter((s) => s.length <= 32));
  const found = await coupons
    .find(model.getContextMatch({ code: { $in: [...candidates] } }), { projection: { code: 1 } })
    .limit(101)
    .toArray();
  const known = new Set(found.map((c) => c.code));
  const generic =
    /^(?:a|an|the|my|our|your|this|that|last|previous|most|recent|recently|latest|completed|ended|past|current|first|newest|final|which|what|how|much|did|does|do|has|have|was|is|were|are|of|on|it|for|with|at|as|from|to|in|by|or|and|after|before|during|vs|versus|against|compare|around|show|me|tell|check|analyse|analyze|review|analysis|please|sales|revenue|gross|profits?|profitable|profitability|margins?|make|made|money|earn|earned|earnings|loss|losses|lost|lose|perform|performance|performed|costs?|impact|results?|promo(?:tion)?s?|coupons?|campaigns?|offers?|code|named|called)$/i;
  if (found.length > 100) return { clarify: true };
  const other = words.filter((s) => !generic.test(s));
  for (const word of other) if (known.has(word.toUpperCase())) explicit.add(word.toUpperCase());
  const split = /\b(?:or|versus|vs|and(?!\s+after\b))\b/i.test(text);
  if (
    explicit.size > 1 ||
    other.some((s) => (split || /[\d_-]/.test(s)) && !explicit.has(s.toUpperCase()))
  )
    return { clarify: true, subset: [...explicit].filter((code) => known.has(code)) };
  if (explicit.size === 1) return { code: [...explicit][0] };
  if (
    /\b(?:last|most recent|latest|newest|previous)\s+(?:completed\s+)?(?:coupon|offer|promo(?:tion)?|campaign)\b/i.test(
      text
    ) &&
    !/\b(?:coupon|offer|promo(?:tion)?|campaign)\s+(?:code|named|called)\b/i.test(text)
  )
    return {};
  if (other.length === 1) return { code: other[0].toUpperCase() };
  if (other.length || /\b(?:code|named|called)\b/i.test(text)) return { clarify: true };
  return {};
}

async function read(model, branch, question, intent, period, priorId, switchedCode, priorPeriod) {
  const home = policy(branch);
  const now = Date.now();
  const zone = model.timeZone;
  const losses = intent === 'promotion_losses';
  const coupons = await model.getCollection('coupons');
  const ledger = await model.getCollection('coupon_redemptions');

  if (
    /\b(?:customers?|staff|employees?|products?|branches|outlets|all stores|net profit|roi|incremental|ad spend|regions?|categories|only|except|excluding)\b/i.test(
      question
    )
  )
    return present(
      'I can compare outlet sales around a dated coupon or check gross profit on redeemed receipts. Choose one coupon without additional filters.'
    );
  let selected,
    start,
    end,
    range,
    selectedPeriod,
    ongoing = false;
  if (!losses) {
    const requestedPeriods =
      question.match(/\b(?:(?:this|last|previous)\s+(?:week|month|year)|yesterday|today)\b/gi) ||
      [];
    const assistant = require('./ask-posnic.service');
    if (
      requestedPeriods.length > 1 ||
      /\b(?:quarter|since|between|(?:past|last)\s+\d+\s+(?:days?|weeks?|months?)|20\d\d(?:-\d\d-\d\d)?)\b/i.test(
        question
      )
    )
      return present('Choose one period for a coupon, such as today, last week or last month.');
    const { code, clarify, subset } = priorId
      ? {}
      : switchedCode
        ? { code: switchedCode }
        : await couponReference(
            model,
            coupons,
            requestedPeriods.length ? question.replace(requestedPeriods[0], '') : question
          );
    const filter = requestedPeriods.length
      ? assistant.periodFrom(requestedPeriods[0])
      : priorPeriod;
    if (filter && intent === 'promotion_windows')
      return present(
        'The before and after comparison uses the full promotion dates. Ask for the coupon’s gross profit to check a shorter period.'
      );
    const choose = (message, codes) => chooseCoupon(model, coupons, filter, now, message, codes);
    if (clarify || (filter && !code && !priorId)) {
      const when = filter
        ? ' for ' +
          (['week', 'month', 'year'].includes(filter) ? 'this ' + filter : filter.replace('_', ' '))
        : '';
      return choose(
        'Which coupon code should I check' + when + '? Choose an offer or type its code.',
        subset
      );
    }
    const selector = priorId
      ? { _id: new (require('mongodb').ObjectId)(priorId) }
      : code
        ? { code }
        : { end_date: { $lte: new Date(now) }, start_date: { $ne: null } };
    const candidates = await coupons
      .find(model.getContextMatch(selector), {
        projection: { code: 1, start_date: 1, end_date: 1, calendar_zone: 1 },
      })
      .sort({ end_date: -1 })
      .limit(code ? 2 : 101)
      .toArray();
    const allowActive = filter && intent === 'promotion_margin';
    const eligible = candidates
      .map((c) => ({ c, w: windowFor(c, zone) }))
      .filter((r) => r.w && (allowActive ? +r.w.start <= now : +r.w.end <= now))
      .sort((a, b) => +b.w.end - +a.w.end);
    if (!code && !priorId && candidates.length > 100 && !eligible.length)
      return present('Specify the coupon code to review its dates.');
    if (!eligible.length)
      return code
        ? choose(
            (filter ? 'No eligible coupon' : 'No completed coupon') +
              ' with valid dates matched ' +
              code +
              ' at this outlet. Choose another offer or type its code.'
          )
        : present(
            'No completed, dated coupon was found at this outlet. Check the promotion dates in Marketing.'
          );
    if (code && candidates.length > 1)
      return present(
        'That coupon code has multiple offers. Check the dates in Marketing before comparing receipts.'
      );
    if (eligible.length > 1 && +eligible[0].w.end === +eligible[1].w.end)
      return choose(
        'Several coupons ended together. Choose an offer or type its code.',
        eligible.filter((r) => +r.w.end === +eligible[0].w.end).map((r) => r.c.code)
      );
    selected = eligible[0].c;
    ({ start, end } = eligible[0].w);
    if (end.diff(start, 'days') >= 366)
      return present('Choose a promotion lasting at most 366 days.');
    if (intent === 'promotion_windows')
      return {
        ...(await compare(model, home, selected, start, end, now)),
        promotion_id: String(selected._id),
      };
    if (filter) {
      const dates = assistant.dateRange(filter, zone, new Date(now));
      const lower = Math.max(+start, +dates.start_date),
        upper = Math.min(+end, +dates.end_date, now);
      const calendar = ['week', 'month', 'year'].includes(filter)
        ? 'this ' + filter
        : filter.replace('_', ' ');
      if (lower > upper)
        return {
          ...present(selected.code + ' did not run during ' + calendar + ' at this outlet.'),
          promotion_id: String(selected._id),
          period: filter,
        };
      ongoing = +end > now && upper === now;
      start = moment.tz(lower, zone);
      end = moment.tz(upper, zone);
      selectedPeriod = filter;
    }
    range = { starting_date: start.toDate(), ending_date: end.toDate() };
  } else {
    if (/\b(?:all time|lifetime|quarter|20\d\d|\d+ days?)\b/i.test(question))
      return present('Choose a day, week, month or year to check coupon performance.');
    const dates = require('./ask-posnic.service').dateRange(period, zone);
    range = {
      starting_date: dates.start_date,
      ending_date: new Date(Math.min(now, +dates.end_date)),
    };
  }
  const records = await ledger
    .find(
      model.getContextMatch({
        voided: { $ne: true },
        date: { $gte: range.starting_date, $lte: range.ending_date },
        ...(selected ? { coupon_id: selected._id } : {}),
      }),
      { projection: { sale_id: 1, coupon_id: 1, code: 1 } }
    )
    .limit(10001)
    .toArray();
  if (records.length > 10000) return present('More than 10,000 uses. Narrow the review period.');
  const groups = new Map();
  for (const r of records) {
    const id = String(r.coupon_id);
    if (!groups.has(id))
      groups.set(id, { label: selected?.code || r.code, ids: new Map(), count: 0 });
    const g = groups.get(id);
    g.count++;
    if (r.sale_id) g.ids.set(String(r.sale_id), r.sale_id);
  }
  if (losses) {
    // Unredeemed offers count only after their entire scheduled window has closed.
    const ended = await coupons
      .find(
        model.getContextMatch({
          start_date: { $ne: null },
          end_date: {
            $gte: new Date(+range.starting_date - 86400000),
            $lte: new Date(+range.ending_date + 86400000),
          },
        }),
        { projection: { code: 1, calendar_zone: 1, start_date: 1, end_date: 1 } }
      )
      .limit(101)
      .toArray();
    if (ended.length > 100)
      return present('More than 100 offers near this period. Choose a shorter period.');
    for (const c of ended) {
      const w = windowFor(c, zone);
      if (
        w &&
        +w.start >= +range.starting_date &&
        +w.end <= +range.ending_date &&
        !groups.has(String(c._id))
      )
        groups.set(String(c._id), { label: c.code, count: 0 });
    }
  }
  if (groups.size > 50) return present('More than 50 promotions. Choose a shorter period.');
  const rows = [];
  let flagged = 0,
    unknown = 0,
    unused = 0;
  for (const g of groups.values()) {
    if (!g.count) {
      rows.push([g.label, '—', 0, '—', '—', 'No uses']);
      unused++;
      continue;
    }
    const totals = await profitGroups(model, range, home, false, [...g.ids.values()]);
    const complete =
      Array.from(totals.values()).reduce((sum, r) => sum + (r.bills || 0), 0) === g.count;
    if (!complete) {
      rows.push([g.label, '—', '—', '—', '—', 'Unmatched receipts']);
      unknown++;
      continue;
    }
    for (const [currency, row] of totals) {
      const status = row.invalid
        ? 'Check totals'
        : !row.cost_reliable
          ? 'Missing cost'
          : row.gross_profit < 0
            ? 'Loss'
            : row.gross_profit === 0
              ? 'Break-even'
              : 'Positive';
      if (row.invalid || !row.cost_reliable) unknown++;
      else if (row.gross_profit <= 0) flagged++;
      rows.push([
        g.label,
        currency,
        row.bills,
        money(row, 'revenue'),
        money(row, 'gross_profit'),
        status,
      ]);
    }
  }
  const title = losses
    ? 'Promotion review · ' + period.replace(/_/g, ' ')
    : selected.code +
      ' · ' +
      start.format('YYYY-MM-DD') +
      ' \u2013 ' +
      end.format('YYYY-MM-DD') +
      (ongoing ? ' so far' : '');
  const reference = selected
    ? { promotion_id: String(selected._id), ...(selectedPeriod ? { period: selectedPeriod } : {}) }
    : {};
  if (!rows.length)
    return {
      ...reference,
      ...present(title + '. No non-voided coupon uses were recorded. Profit cannot be assessed.'),
    };
  const note =
    'Gross profit on whole redeemed bills after discounts and returns, excluding tax. No additional discount deduction. Advertising and overhead are excluded. This does not measure incremental profit.';
  const priority = [
    'Loss',
    'Break-even',
    'No uses',
    'Unmatched receipts',
    'Missing cost',
    'Check totals',
    'Positive',
  ];
  if (losses)
    rows.sort(
      (a, b) =>
        priority.indexOf(a[5]) - priority.indexOf(b[5]) || String(a[0]).localeCompare(String(b[0]))
    );
  const verdict = losses
    ? 'Loss or break-even groups: ' +
      flagged +
      '. Completed offers without uses: ' +
      unused +
      '. Unverified groups: ' +
      unknown +
      '.'
    : rows
        .map((r) =>
          r[5] === 'Positive' || r[5] === 'Loss' || r[5] === 'Break-even'
            ? r[1] + ' ' + r[4] + ' gross profit (' + r[5].toLowerCase() + ').'
            : 'Gross profit unavailable. ' + r[5] + '.'
        )
        .join(' ');
  return {
    ...reference,
    ...present(
      title + '. ' + verdict,
      table(
        'Coupon profitability',
        ['Code', 'Currency', 'Bills', 'Sales', 'Gross profit', 'Result'],
        rows,
        note
      )
    ),
  };
}

module.exports = { discovery, intents, detect, allowed, read, follow, switchCode, replyCode };
