'use strict';
const moment = require('moment-timezone');
const hours = require('../utils/online-ordering');
const { postedSales } = require('../helpers/reportable-sales');
const { policy } = require('../utils/currency');
const {
  checkedAmount,
  receiptAmountExpression,
  recordedCode,
} = require('./ai-assist-recorded-sales');
const clock = String.raw`(\d{1,2})(?::(\d{2}))?\s*(am|pm)?`;
const interval = new RegExp(
  String.raw`(?:^|\s)${clock}\s*(?:to|until|[-\u2013])\s*${clock}(?=$|\s|[.!?])`,
  'i'
);
const online =
  /\b(?:use |using |with |based on )?(?:the |our )?online (?:ordering |store )?(?:hours|schedule)\b/i;
function discovery(text) {
  if (
    /\b(?:printer|print|template|layout|paper|designer|reopen|delete|edit|update|set up|enable|disable|how to|how do)\b/i.test(
      text
    )
  )
    return;
  if (
    /\b(?:receipts?|bills?|transactions?|sales?|takings|checkouts?)\b/i.test(text) &&
    /\b(?:when|while)\b.{0,35}\b(?:closed|shut)|\b(?:outside|beyond)\b.{0,25}\b(?:trading|opening|work|closing|business)\b|\b(?:past|after) (?:closing|close of business)\b/i.test(
      text
    )
  )
    return 'afterHours';
  if (
    /\b(?:staff|employees?|cashiers?|access|permissions?|authori[sz]ation)\b/i.test(text) &&
    /\b(?:denied|forbidden|refused|rejected|blocked)\b/i.test(text) &&
    /\b(?:permissions?|authori[sz]ation|access|requests?)\b/i.test(text)
  )
    return 'accessDenials';
}
function topic(text) {
  if (
    /\b(?:disable|allow|grant|enable|ignore|remove|change|configure|delete|set up|how to|how do|notify|send|schedule daily)\b/i.test(
      text
    )
  )
    return;
  if (
    /\b(?:unauthori[sz]ed (?:actions?|attempts?|requests?|operations?)|(?:denied|blocked|forbidden) (?:actions?|attempts?|requests?|access|operations?)|access denials?)\b/i.test(
      text
    )
  )
    return 'access_denials';
  if (
    /\b(?:sales?|bills?|receipts?|transactions?)\b/i.test(text) &&
    /\b(?:after[ -]hours|outside (?:our |the )?(?:normal |regular )?(?:(?:business|store|shop|opening|working|trading) )?hours|after closing|before opening)\b/i.test(
      text
    )
  )
    return 'after_hours';
}
function needsContext(text) {
  return interval.test(text) || online.test(text);
}
function resolve(text, previous, periodOnly) {
  if (previous?.intent !== 'after_hours' || !previous.scope?.branch_id) return;
  const branch = previous.scope.branch_id;
  if (periodOnly)
    return {
      intent: previous.intent,
      openingWindow: previous.openingWindow,
      openingBranch: branch,
    };
  if (
    needsContext(text) &&
    !topic(text) &&
    !text
      .replace(interval, ' ')
      .replace(online, ' ')
      .replace(/\b(?:we|are|open|hours|business|from|please|daily)\b|[.?!\s]/gi, '')
  )
    return {
      intent: previous.intent,
      period: previous.period,
      teamSelection: { branch, from: previous.scope.from, to: previous.scope.to },
    };
}
function minute(h, m, suffix) {
  if (suffix && (+h < 1 || +h > 12)) return null;
  if (!suffix && !m) return null;
  const hour = suffix ? (+h % 12) + (suffix.toLowerCase() === 'pm' ? 12 : 0) : +h;
  return hours.toMinutes(String(hour).padStart(2, '0') + ':' + (m || '00'));
}
function windowFrom(text) {
  const match = interval.exec(text);
  if (online.test(text)) return match ? null : 'online';
  if (!match || interval.test(text.slice(match.index + match[0].length))) return null;
  const [, a, b, c, d, e, f] = match;
  if (Boolean(c) !== Boolean(f)) return null;
  const open = minute(a, b, c),
    close = minute(d, e, f);
  return open === null || close === null || open === close ? null : { open, close };
}
async function read(req, scope, period, question, followup, branch) {
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  if (followup.openingBranch && followup.openingBranch !== String(branch_id))
    throw Object.assign(new Error('Reopen this report at the original outlet.'), {
      statusCode: 403,
    });
  const base = { scope, employee_ids: [], metrics: [] };
  const stop = (answer) => ({ ...base, answer });
  const saved = hours.normalizeHours(branch.online_ordering?.hours);
  const window = followup.openingWindow || windowFrom(question);
  if (
    /\b(?:weekends?|weekdays?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|except|excluding|only|cash|card|upi|refunds?|voids?|other branches|all outlets)\b/i.test(
      question
    )
  )
    return stop(
      'I can check all posted receipts in this outlet against one daily interval or the online ordering schedule. Remove the additional filters.'
    );
  if (window === 'online' && !saved)
    return stop(
      'No online ordering hours are configured. Enter daily opening hours such as 09:00 to 18:00.'
    );
  if (!window)
    return {
      ...base,
      answer:
        'What are the usual opening hours for ' +
        scope.outlet +
        '? Enter one daily interval, for example 9 am to 6 pm. Overnight hours work too.' +
        (saved
          ? ' You can also use the current online ordering schedule if it matches the till.'
          : ''),
      ...(saved ? { suggestions: ['Use online ordering hours'] } : {}),
    };
  const schedule =
    window === 'online' ? saved : Object.fromEntries(hours.DAY_KEYS.map((day) => [day, [window]]));
  const label =
    window === 'online'
      ? 'current online ordering schedule'
      : hours.toClock(window.open) + ' to ' + hours.toClock(window.close) + ' daily';
  const date = {
    ...(scope.from ? { $gte: new Date(scope.from) } : {}),
    $lte: new Date(Math.min(Date.now(), +new Date(scope.to))),
  };
  const sales = req.db.collection('sales').aggregate(
    [
      { $match: { license, branch_id, date, ...postedSales() } },
      {
        $project: {
          date: 1,
          sales_id: 1,
          currencyCode: recordedCode(''),
          currencyDigits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
          amount: receiptAmountExpression(),
          refund_reconciliation_pending: 1,
        },
      },
    ],
    { maxTimeMS: 15000 }
  );
  const rows = [];
  let scanned = 0;
  const home = policy(branch);
  for await (const sale of sales) {
    scanned++;
    const local = moment(sale.date).tz(scope.timezone);
    if (hours.isOpenAt(schedule, local.day(), local.hour() * 60 + local.minute())) continue;
    if (rows.length === 500)
      return stop('More than 500 after-hours receipts. Choose a shorter period.');
    const code = sale.currencyCode === '' ? home.currencyCode : sale.currencyCode;
    let total = 'Check receipt';
    const digits = sale.currencyDigits;
    if (
      typeof code === 'string' &&
      /^[A-Z]{3}$/.test(code) &&
      sale.amount != null &&
      !sale.refund_reconciliation_pending &&
      (digits == null || (Number.isInteger(digits) && digits >= 0 && digits <= 4))
    ) {
      const setting = policy({
        currencyCode: code,
        currencyDigits:
          sale.currencyDigits ?? (code === home.currencyCode ? home.currencyDigits : undefined),
      });
      try {
        total =
          code +
          ' ' +
          checkedAmount(sale.amount, setting.currencyDigits).toFixed(setting.currencyDigits);
      } catch {
        /* retain review flag */
      }
    }
    rows.push([
      local.format('YYYY-MM-DD HH:mm Z'),
      String(sale.sales_id || sale._id),
      total,
      +sale.date,
    ]);
  }
  const unresolved = rows.filter((row) => row[2] === 'Check receipt').length;
  rows.sort((a, b) => b[3] - a[3] || a[1].localeCompare(b[1]));
  return {
    ...base,
    openingWindow: window,
    answer:
      rows.length +
      ' of ' +
      scanned +
      (scanned === 1 ? ' posted receipt' : ' posted receipts') +
      ' fell outside ' +
      label +
      ' at ' +
      scope.outlet +
      '.',
    presentation: {
      version: 1,
      title: 'After-hours sales · ' + String(period).replace(/_/g, ' '),
      layout: 'visitHistory',
      compactPages: true,
      paginate: true,
      ...(unresolved
        ? {
            warning:
              unresolved +
              (unresolved === 1 ? ' sale value needs' : ' sale values need') +
              ' review in Sales History.',
          }
        : {}),
      columns: ['Local time', 'Receipt', 'Sale value'],
      rows: rows.map((row) => row.slice(0, 3)),
      note:
        'Opening time counts as open. Closing time counts as closed. Times use ' +
        scope.timezone +
        '. Review these receipts before drawing conclusions. This check does not establish misconduct.',
    },
  };
}
module.exports = { discovery, topic, needsContext, resolve, read };
