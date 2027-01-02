'use strict';

const { tender, tally } = require('../helpers/register-tally');
const moment = require('moment-timezone');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const { REGISTER_STATUS } = require('../constants/registers.constants');
const intents = [
  'open_registers',
  'till_paid_outs',
  'stale_registers',
  'cash_balance',
  'register_outliers',
  'register_variance',
  'tender_reconciliation',
];

function allowed(req) {
  return (
    req.user?.access?.report?.read === true &&
    req.user.access.sales?.session_filter !== true &&
    req.user.access.register?.read !== false &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  );
}

function comparisonTopic(text) {
  return (
    /\b(?:tills?|drawers?|registers?)\b/i.test(text) &&
    /\b(?:cash|shortfall|shortage|overage|difference|gap|mismatch|discrepancy|variance)\b/i.test(
      text
    ) &&
    /\b(?:normal(?:ly)?|usual(?:ly)?|typical(?:ly)?|baseline|historical|previous closes|past closes)\b/i.test(
      text
    ) &&
    !/\b(?:card|upi|bank|employees?|sales|customers?|suppliers?|purchases?|expenses?|send|approve|change|transfer|adjust|open)\b/i.test(
      text
    )
  );
}

function unusualCash(text) {
  return (
    /\b(?:unusual|outliers?|abnormal|irregular|unexpected|suspicious|anomal(?:y|ies|ous)|larger than (?:usual|normal)|out of (?:line|the ordinary))\b/i.test(
      text
    ) &&
    /\b(?:tills?|drawers?|registers?|cash)\b/i.test(text) &&
    /\b(?:discrepanc\w*|mismatch\w*|variances?|short(?:falls?|ages?)?|overages?|differences?|out of balance|off by|counts?|cash gaps?|closings?|closes?)\b/i.test(
      text
    ) &&
    !/\b(?:card|upi|bank|sales|suppliers?|purchases?|expenses?)\b/i.test(text)
  );
}

function normalizeReviewHours(text) {
  // Anchor spoken amounts to the comparison so a range or a fractional
  // phrase cannot be mistaken for its final number.
  return String(text).replace(
    /\b(for(?: (?:over|more than|at least|longer than))?|over|more than|at least|longer than)\s+([\p{L}\p{M}]+(?:[ -][\p{L}\p{M}]+)?)\s+(hours?|hrs?)\b/giu,
    (match, prefix, words, unit) => {
      const value = /^an?$/i.test(words)
        ? 1
        : require('./ai-assist-order-lines').spokenNumber(words);
      return Number.isInteger(value) ? prefix + ' ' + value + ' ' + unit : match;
    }
  );
}

function reviewHours(text) {
  const clean = String(text)
    .replace(/\bat\s+\d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/gi, '')
    .replace(/\b(?:each|every) (?:day|week|month)\b/gi, '');
  if (/\b(?:yesterday|last week|last month|last year|all branches|all outlets)\b/i.test(clean))
    return null;
  const normalized = normalizeReviewHours(clean);
  const durations = [...normalized.matchAll(/(?:^|\s)(\d+)\s*(?:hours?|hrs?|h)\b/gi)];
  if (!durations.length)
    return /\d|\b(?:minutes?|hours?|hrs?|days?|weeks?)\b/i.test(normalized) ? null : 24;
  const hours = Number(durations[0][1]);
  return durations.length === 1 &&
    hours >= 1 &&
    hours <= 168 &&
    !/\d|\b(?:less than|under|below|maximum|up to|at most|no more than|not more than|minutes?|hours?|hrs?|days?|weeks?|half|quarter|or|between)\b/i.test(
      normalized.replace(durations[0][0], '')
    )
    ? hours
    : null;
}

function staleTopic(text) {
  return (
    /\b(?:registers?|drawers?|tills?)\b/i.test(text) &&
    /\b(?:stale|unclosed|left open|still open|not (?:been )?closed|open (?:too long|overnight|for|over|more than|at least|longer than)|forgot(?:ten)? to close)\b/i.test(
      text
    )
  );
}

// Use elapsed hours even across clock changes. An old open drawer is a
// review signal, never proof that money is missing or authority to close it.
async function openReview(req, model, at = new Date(), hours = 24) {
  if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw Error('Choose 1 to 168 hours.');
  return registerSessions(req, model, at, hours);
}

async function registerSessions(req, model, at, hours) {
  const current = hours === undefined;
  const label = current ? 'Open' : 'Open ' + hours + 'h+',
    duration = current ? '' : hours + (hours === 1 ? ' hour' : ' hours');
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const base = {
    source: current ? 'Current till status' : 'Open register review',
    link: '#/registerreport',
    metrics: [],
    needsAttention: true,
  };
  const limit = 500,
    cutoff = current ? null : new Date(+at - hours * 3600000);
  const active = { $ne: true };
  const records = await req.db
    .collection('cashregister')
    .find(
      {
        license,
        branch_id,
        register_status: REGISTER_STATUS.OPENED,
        training: active,
        is_training: active,
        deleted: active,
        is_deleted: active,
        ...(!current && {
          $nor: [
            {
              register_opendate: { $gt: cutoff, $lte: at },
              register_closedate: { $in: [null, ''] },
            },
          ],
        }),
      },
      { projection: { register_name: 1, register_opendate: 1, register_closedate: 1 } }
    )
    .sort({ register_opendate: 1, _id: 1 })
    .limit(limit + 1)
    .maxTimeMS(5000)
    .toArray();
  if (records.length > limit)
    return {
      ...base,
      tooManySessions: true,
      answer: 'More than 500 open sessions need review. Check the register report for this outlet.',
    };
  if (!records.length)
    return {
      ...base,
      needsAttention: false,
      answer: current
        ? 'There are no open tills at this outlet.'
        : 'No tills have been open for ' +
          duration +
          ' or longer. All open sessions have valid timestamps.',
    };
  let verified = 0;
  const rows = records.map((record) => {
    const opened = record.register_opendate;
    const dated = opened instanceof Date && Number.isFinite(+opened) && opened <= at;
    const valid =
      dated &&
      (current || opened <= cutoff) &&
      (record.register_closedate == null || record.register_closedate === '');
    if (valid) verified++;
    return [
      String(record.register_name || 'Register'),
      dated
        ? moment(opened).tz(model.timeZone).format('DD MMM YYYY HH:mm Z')
        : opened instanceof Date && opened > at
          ? 'Future opening time'
          : 'Missing or invalid time',
      valid ? label : 'Check records',
    ];
  });
  const gaps = rows.length - verified;
  const stats = [
    [current ? 'Open tills' : label, String(verified)],
    ['Unverified', String(gaps)],
  ];
  return {
    ...base,
    needsAttention: !current || gaps > 0,
    metrics: stats.map(([label, value]) => ({ label, value })),
    answer: current
      ? (verified
          ? verified + (verified === 1 ? ' till is' : ' tills are') + ' open at this outlet.'
          : 'No confirmed open tills at this outlet.') +
        (gaps
          ? ' ' + gaps + (gaps === 1 ? ' session needs' : ' sessions need') + ' a timestamp check.'
          : '')
      : verified +
        (verified === 1 ? ' till has' : ' tills have') +
        ' been open for at least ' +
        duration +
        '. ' +
        (gaps
          ? gaps + (gaps === 1 ? ' session needs' : ' sessions need') + ' a timestamp check. '
          : '') +
        'Confirm the shift with the cashier before closing any drawer.',
    presentation: {
      version: 1,
      title: current ? 'Current till status' : 'Open tills needing review',
      layout: 'visitHistory',
      paginate: true,
      stats,
      columns: ['Register', 'Opened', current ? 'Status' : 'Review'],
      rows,
      note:
        'Opening times use ' +
        model.timeZone +
        '. Check missing times and close dates on open sessions. An open till does not establish a cash shortage.',
    },
  };
}

// Current status is a snapshot. A threshold belongs only to an overdue review.
function currentTills(text) {
  const q = text
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  return /^(?:please )?(?:(?:are (?:there )?(?:any |the )?|(?:which|what|how many) (?:of (?:our|the) )?)(?:cash )?(?:tills|drawers|registers) (?:are )?(?:still |currently )?open|(?:are there (?:any )?|(?:show|list|find)(?: me)? (?:all |the )?)(?:currently |still )?open (?:cash )?(?:tills|drawers|registers))(?: (?:right now|now|at this (?:outlet|branch)))?$/i.test(
    q
  );
}

function intentFrom(text) {
  if (require('./ai-assist-till-withdrawals').matches(text)) return 'till_paid_outs';
  if (currentTills(text)) return 'open_registers';
  if (
    staleTopic(text) &&
    !/\b(?:send|email|adjust|transfer|delete|pay|close (?:the|my|all)|automatically)\b/i.test(text)
  )
    return 'stale_registers';
  if (
    /\b(?:open|close|pay|transfer|add|remove|change|adjust|how to|send|email|bank|settlement|customers?|suppliers?)\b/i.test(
      text
    ) &&
    !/\bopen (?:tills|registers|drawers)\b/i.test(text)
  )
    return;
  if (unusualCash(text)) return 'register_outliers';
  if (
    /\b(?:cash|tills?|drawers?|registers?|card|upi)\b/i.test(text) &&
    /\b(?:reconcil\w*|match up(?= .*\b(?:payments?|tenders?|counts?|registers?)\b)|discrepanc\w*|mismatch\w*|variances?|short(?:ages?)?|overages?|differences?|out of balance)\b/i.test(
      text
    )
  )
    return /\b(?:payments?|tenders?|card|upi)\b/i.test(text)
      ? 'tender_reconciliation'
      : 'register_variance';
  if (
    /\bcash (?:balance|on hand|in (?:the |our |my )?(?:till|drawer|register))\b|\b(?:drawer|till|register) balance\b/i.test(
      text
    )
  )
    return 'cash_balance';
}

// An inconsistent close must not suppress an alert or enter the historical
// baseline. Older registers can have a closing snapshot without a tender list.
function checkSession(row, money) {
  if (
    row.payment_correction_locks?.length ||
    row.invoice_payment_locks?.length ||
    row.parked_checkout_locks?.length ||
    (row.currencyCode && row.currencyCode !== money.currencyCode) ||
    (row.currencyDigits != null && row.currencyDigits !== money.currencyDigits)
  )
    throw Error('Cannot reconcile');
}

function variance(actual, expected) {
  if (actual == null) return null;
  const difference = actual - expected;
  if (!Number.isSafeInteger(difference)) throw Error('Unsafe variance');
  return difference;
}

function closingCounts(row, amount, all = false) {
  const counted = new Map();
  if (row.countedAmount != null && !Array.isArray(row.countedAmount))
    throw Error('Invalid count list');
  for (const entry of row.countedAmount || []) {
    const key = tender(entry.paymenttype);
    if (!all && key !== 'cash') continue;
    if (counted.has(key)) throw Error('Duplicate count');
    counted.set(key, amount(entry.value));
  }
  const expected = amount(row.closing_expected);
  const actual = row.closing_counted == null ? null : amount(row.closing_counted);
  if (counted.has('cash') && counted.get('cash') !== actual) throw Error('Count conflict');
  const difference = variance(actual, expected);
  if (row.over_short != null && amount(row.over_short) !== difference)
    throw Error('Close conflict');
  return { counted, expected, actual, difference };
}

// Use one historical window per report. A close under review must never
// influence its own threshold or the thresholds of other rows in that report.
async function unusualClosings(
  req,
  model,
  sessions,
  range,
  amount,
  fmt,
  money,
  label,
  base,
  projection
) {
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const registers = new Map();
  for (const row of sessions) {
    const key = String(row.register_id || '');
    if (key) registers.set(key, []);
  }
  const start = moment.tz(range.start_date, model.timeZone).subtract(90, 'days').toDate();
  const history = req.db
    .collection('cashregister')
    .find(
      {
        license,
        branch_id,
        register_status: REGISTER_STATUS.CLOSED,
        register_closedate: { $gte: start, $lt: new Date(range.start_date) },
        training: { $ne: true },
        is_training: { $ne: true },
        deleted: { $ne: true },
        is_deleted: { $ne: true },
      },
      { projection }
    )
    .sort({ register_closedate: -1, _id: -1 })
    .maxTimeMS(8000);
  function difference(row) {
    try {
      checkSession(row, money);
      return closingCounts(row, amount).difference;
    } catch {
      return null;
    }
  }
  let rejected = 0;
  for await (const row of history) {
    const values = registers.get(String(row.register_id));
    if (!values || values.length >= 30) continue;
    const delta = difference(row);
    if (delta == null) rejected++;
    else values.push(Math.abs(delta));
  }
  const limits = new Map();
  for (const [key, values] of registers) {
    const cutoff = require('./ai-assist-outlier-limit')(values);
    if (cutoff != null) limits.set(key, cutoff);
  }
  let flags = 0,
    unknown = 0,
    unverified = 0;
  const results = sessions.map((row) => {
    const key = String(row.register_id),
      limit = limits.get(key),
      delta = difference(row);
    const name =
      (row.register_name || 'Register') +
      ' · ' +
      moment(row.register_closedate).tz(model.timeZone).format('DD MMM HH:mm');
    const result =
      delta == null
        ? 'Check records'
        : limit == null
          ? 'Insufficient history'
          : Math.abs(delta) > limit
            ? 'Unusual'
            : 'Within range';
    if (delta == null) unverified++;
    else if (limit == null) unknown++;
    else if (Math.abs(delta) > limit) flags++;
    const variance =
      delta == null
        ? '—'
        : delta === 0
          ? 'Balanced'
          : (delta < 0 ? 'Short ' : 'Over ') + fmt(Math.abs(delta));
    return [
      name,
      variance,
      limit == null ? '—' : fmt(limit),
      registers.get(key)?.length || 0,
      result,
    ];
  });
  const rank = { Unusual: 0, 'Check records': 1, 'Insufficient history': 2, 'Within range': 3 };
  results.sort((a, b) => rank[a[4]] - rank[b[4]]);
  const stats = [
    ['Closed sessions', sessions.length],
    ['Unusual', flags],
    ['Insufficient history', unknown],
    ['Unverified', unverified],
  ];
  const code = money.currencyCode || money.currencySymbol;
  const compared = sessions.length - unknown - unverified;
  return {
    ...base,
    metrics: stats.map(([label, value]) => ({ label, value })),
    answer:
      flags +
      (flags === 1 ? ' unusual cash difference among ' : ' unusual cash differences among ') +
      compared +
      (compared === 1 ? ' comparable close. ' : ' comparable closes. ') +
      (unknown + unverified) +
      ' could not be assessed. Review counts and cash movements before drawing conclusions.',
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      title: label + ' · Unusual cash differences · ' + code,
      currency: code,
      stats,
      columns: ['Register / closed', 'Difference', 'Limit', 'Prior closes', 'Result'],
      rows: results,
      note:
        'Flags absolute differences above the upper quartile plus 1.5 times the interquartile range. Uses 8-30 recent verified closes per register in the 90 days before this period. ' +
        rejected +
        ' historical records excluded due to inconsistent or missing values.',
    },
  };
}

async function read(req, model, intent, period, range, hours = 24) {
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branch_id, license });
  if (!branch) throw Error('Outlet unavailable');
  if (intent === 'till_paid_outs')
    return require('./ai-assist-till-withdrawals').read(req, range, policy(branch));
  if (intent === 'open_registers') {
    if (period !== 'today')
      return {
        answer: 'Open till status is available for right now only.',
        metrics: [],
        source: 'Register report',
      };
    return registerSessions(req, model, new Date());
  }
  if (intent === 'stale_registers') return openReview(req, model, new Date(), hours);
  const money = policy(branch);
  const amount = (x) => {
    if (!['number', 'string'].includes(typeof x)) throw Error('Invalid amount');
    return toMinor(x, money);
  };
  const fmt = (n) => fromMinor(n, money).toFixed(money.currencyDigits);
  const live = intent === 'cash_balance' && period === 'today';
  const all = intent === 'tender_reconciliation';
  const query = live
    ? { register_status: REGISTER_STATUS.OPENED }
    : {
        register_status: REGISTER_STATUS.CLOSED,
        register_closedate: { $gte: new Date(range.start_date), $lte: new Date(range.end_date) },
      };
  const outliers = intent === 'register_outliers';
  Object.assign(query, {
    training: { $ne: true },
    is_training: { $ne: true },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
  });
  const projection = {
    register_id: 1,
    register_name: 1,
    register_closedate: 1,
    register_opendate: 1,
    closing_counted: 1,
    closing_expected: 1,
    over_short: 1,
    currencyCode: 1,
    currencyDigits: 1,
    payment_correction_locks: 1,
    invoice_payment_locks: 1,
    parked_checkout_locks: 1,
  };
  if (!live) projection.countedAmount = 1;
  if (live || all)
    Object.assign(projection, {
      opening_float: 1,
      cashInOutDetail: 1,
      cashin_amount: 1,
      cashout_amount: 1,
      invoice_collections: 1,
      register_sales: 1,
    });
  const sessions = await req.db
    .collection('cashregister')
    .find({ ...query, license, branch_id }, { projection })
    .sort({ register_closedate: -1, _id: -1 })
    .limit(501)
    .maxTimeMS(5000)
    .toArray();
  const source = 'Register report',
    link = '#/registerreport';
  const base = { source, link, metrics: [] };
  const label = live ? 'Open registers now' : 'Registers closed · ' + period.replace(/_/g, ' ');
  if (!sessions.length)
    return {
      ...base,
      ...(intent === 'register_variance' ? { needsAttention: false } : {}),
      answer: live
        ? 'There are no open tills at this outlet.'
        : 'No registers closed in the selected period.',
    };
  if (sessions.length > 500)
    return {
      ...base,
      ...(intent === 'register_variance' ? { needsAttention: true } : {}),
      tooManySessions: true,
      answer: 'More than 500 sessions match. Choose a shorter period.',
    };
  if (outliers)
    return unusualClosings(
      req,
      model,
      sessions,
      range,
      amount,
      fmt,
      money,
      label,
      base,
      projection
    );
  const rows = [];
  let gaps = 0,
    differences = 0,
    total = 0;
  for (const s of sessions) {
    const date = live ? s.register_opendate : s.register_closedate;
    const name =
      (s.register_name || 'Register') +
      ' · ' +
      (date ? moment(date).tz(model.timeZone).format('DD MMM HH:mm') : 'Unknown start');
    const lines = [];
    try {
      checkSession(s, money);
      const totals = all || live ? tally(s, money) : new Map();
      if (live) {
        const expected = totals.get('cash');
        if (!Number.isSafeInteger(total + expected)) throw Error('Overflow');
        total += expected;
        rows.push([name, fmt(expected)]);
        continue;
      }
      const close = closingCounts(s, amount, all);
      for (const key of all ? ['cash', 'card', 'upi'] : ['cash']) {
        const cash = key === 'cash';
        const expected = cash ? close.expected : totals.get(key) || 0;
        const actual = cash ? close.actual : close.counted.get(key);
        if (!cash && actual == null && !totals.has(key)) continue;
        const diff = cash ? close.difference : variance(actual, expected);
        lines.push([
          name + (all ? ' · ' + key.toUpperCase() : ''),
          fmt(expected),
          actual == null ? 'Uncounted' : fmt(actual),
          diff == null
            ? '—'
            : diff === 0
              ? 'Balanced'
              : (diff > 0 ? 'Over ' : 'Short ') + fmt(Math.abs(diff)),
        ]);
      }
      for (const line of lines) {
        rows.push(line);
        if (line[3] === '—') gaps++;
        else if (line[3] !== 'Balanced') differences++;
      }
    } catch {
      gaps++;
      rows.push(live ? [name, 'Check records'] : [name, '—', '—', 'Check records']);
    }
  }
  const code = money.currencyCode || money.currencySymbol;
  const stats = live
    ? [
        ['Open tills', String(sessions.length)],
        ['Expected cash', gaps ? 'Unavailable' : fmt(total)],
      ]
    : [
        ['Closed sessions', String(sessions.length)],
        ['Differences', String(differences)],
        ['Unverified', String(gaps)],
      ];
  return {
    ...base,
    metrics: stats.map(([label, value]) => ({ label, value })),
    ...(intent === 'register_variance' ? { needsAttention: differences > 0 || gaps > 0 } : {}),
    answer: live
      ? gaps
        ? 'Some tills need review. No combined balance is available.'
        : 'Expected cash in open tills is ' + code + ' ' + fmt(total) + '.'
      : differences +
        (differences === 1 ? ' difference' : ' differences') +
        ' and ' +
        gaps +
        (gaps === 1 ? ' unverified entry' : ' unverified entries') +
        ' across ' +
        sessions.length +
        (sessions.length === 1 ? ' closed session.' : ' closed sessions.'),
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      currency: code,
      stats,
      title: label + ' · ' + code,
      columns: live
        ? ['Register / opened', 'Expected cash']
        : ['Register / closed', 'Expected', 'Counted', 'Result'],
      rows,
      note: live
        ? 'Opening floats plus cash payments and cash in, less cash out. Count the drawers to verify.'
        : 'Cash uses saved closing figures.' +
          (all
            ? ' Card and UPI compare register payments with operator counts. Bank settlements are separate.'
            : ''),
    },
  };
}

function fingerprint(branch, intent, period, from, to, view) {
  return require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([String(branch), intent, period, new Date(from), new Date(to), view]))
    .digest('hex');
}

async function checkExport(req, res) {
  const { report_branch, from, to, period, intent, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  if (
    !req.assistAccess?.cloud ||
    !allowed(req) ||
    report_branch !== String(req.tenantContext.branchId) ||
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', req.user)
  )
    return res.status(403).json({
      type: 'error',
      message: 'Register and financial report access at the original outlet is required.',
    });
  const valid = (s) =>
    typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  if (
    (intent === 'stale_registers' &&
      (!Number.isInteger(req.body.hours) || req.body.hours < 1 || req.body.hours > 168)) ||
    !intents.includes(intent) ||
    !valid(from) ||
    !valid(to) ||
    from > to ||
    typeof period !== 'string' ||
    !/^[a-z_]{1,40}$/.test(period) ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a fresh register report.' });
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const result = await read(
    req,
    model,
    intent,
    period,
    { start_date: new Date(from), end_date: new Date(to) },
    req.body.hours
  );
  if (
    !result.presentation?.rows.length ||
    fingerprint(report_branch, intent, period, from, to, result.presentation) !== check
  )
    return res.status(409).json({
      type: 'error',
      message: 'Register figures changed. Run the report again before downloading.',
    });
  return res.json({ type: 'success', data: { view: result.presentation, check } });
}

module.exports = {
  normalizeReviewHours,
  reviewHours,
  staleTopic,
  openReview,
  fingerprint,
  checkExport,
  comparisonTopic,
  unusualCash,
  allowed,
  intentFrom,
  intents,
  read,
};
