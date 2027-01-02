'use strict';

const { currencyCode, currencySymbol } = require('../utils/currency-label');

// Accept only the complete read request. Never drop a supplier, branch,
// product, amount or payment instruction when translating the report name.
function creditQuestion(question) {
  if (typeof question !== 'string' || question.length > 200) return null;
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.।]+$/u, '');
  const windows = [
    ['this week', /^(?:इस (?:हफ़्ते|हफ्ते|सप्ताह)|இந்த வார(?:ம்|த்தில்)) /u],
    ['this month', /^(?:इस (?:महीने|माह)|இந்த மாத(?:ம்|த்தில்)) /u],
    ['this year', /^(?:इस (?:साल|वर्ष)|இந்த ஆண்டு|இந்த வருடம்) /u],
  ];
  for (const [window, pattern] of windows) {
    if (!pattern.test(text)) continue;
    const basis = text.replace(pattern, '');
    if (
      /^(?:खरीद|खरीदी) (?:पर )?(?:इनपुट )?क्रेडिट(?:्स)? (?:के बाद|घटाकर) (?:नेट )?(?:(?:टैक्स|कर) कितना|कितना (?:टैक्स|कर)) देना है$/u.test(
        basis
      )
    )
      return { question: 'Show tax payable ' + window, creditLocale: 'hi' };
    if (
      /^(?:வாங்கும்|கொள்முதல்) (?:கிரெடிட்டுகளுக்குப்|வரவு கழித்த|வரியை கழித்த) பிறகு (?:நெட் |நிகர |எவ்வளவு )?வரி (?:செலுத்த|செல்ல) வேண்டும்(?: என்பது என்ன)?$/u.test(
        basis
      )
    )
      return { question: 'Show tax payable ' + window, creditLocale: 'ta' };
  }
  const en =
    /^(?:(?:uh|um),? )?(?:(?:can|could) you (?:tell|show) me |what is )?(?:the )?net tax (?:to pay|payable) (this (?:month|week|year))[\u2014, -]+after (?:the |applying |accounting for )?purchase credits(?:[?.] i mean,? after applying the credits)?$/.exec(
      text
    );
  return en ? { question: 'Show tax payable ' + en[1], creditLocale: 'en' } : null;
}

function creditWindow(lang, period) {
  return {
    ta: { week: 'இந்த வாரம்', month: 'இந்த மாதம்', year: 'இந்த ஆண்டு' },
    hi: { week: 'इस हफ़्ते', month: 'इस महीने', year: 'इस साल' },
  }[lang]?.[period];
}

function creditGuide(user, period, locale, preference) {
  const lang = preference && preference !== 'auto' ? preference : locale;
  if (!allowed(user)) return 'Ask an administrator for access to the Tax Payable report.';
  const label = creditWindow(lang, period);
  if (!label) return null;
  return lang === 'hi'
    ? label +
        ' · Tax Payable में तारीखें चुनें।\nपात्र खरीद क्रेडिट के बाद देय टैक्स देखने के लिए Run चुनें।'
    : label +
        ' · Tax Payable இல் தேதிகளைத் தேர்ந்தெடுக்கவும்.\nதகுதியான கொள்முதல் வரவு கழித்த பின் செலுத்த வேண்டிய வரியைப் பார்க்க Run தேர்ந்தெடுக்கவும்.';
}

function creditSummary(statement, period, locale, preference) {
  if (!locale || !statement.presentation || !statement.tax_export) return;
  const lang = preference && preference !== 'auto' ? preference : locale;
  const label = creditWindow(lang, period);
  if (!label) return;
  const money = [statement.presentation.currency, statement.presentation.stats[0][1]]
    .filter(Boolean)
    .join(' ');
  statement.answer =
    label +
    (lang === 'ta'
      ? ' · தகுதியான கொள்முதல் வரவு கழித்த பின் செலுத்த வேண்டிய வரி '
      : ' · पात्र खरीद क्रेडिट घटाकर देय टैक्स ') +
    money;
}

// Only whole date replies can inherit a tax report. Leave filters and fiscal
// periods to the normal request handler.
function relativeWindow(question) {
  const phrase = question
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?!.]+$/, '')
    .replace(/^(?:and|what about|how about) /i, '')
    .replace(/^(?:for )?(?:the )?/i, '')
    .replace(/,? please$/i, '');
  if (/^day before yesterday$/i.test(phrase)) return 'day';
  if (/^(?:last|previous) (?:calendar )?quarter$/i.test(phrase)) return 'quarter';
  return null;
}

function requestedWindow(question) {
  return relativeWindow(
    question
      .trim()
      .replace(/\s+/g, ' ')
      .replace(
        /^(?:please )?(?:(?:(?:show|give)(?: me)? |what is )?(?:the )?(?:tax|gst|vat) payable|how much (?:tax|gst|vat) (?:do|did) (?:we|i) owe) /i,
        ''
      )
  );
}

function calendarRange(question, timezone) {
  const unit = requestedWindow(question);
  if (!unit) return null;
  const now = require('moment-timezone').tz(timezone);
  const start = now.startOf(unit).subtract(unit === 'day' ? 2 : 1, unit);
  return { start_date: start.toDate(), end_date: start.clone().endOf(unit).toDate() };
}

function present(months, label, branch) {
  if (!months.length) return {};
  const currency = currencyCode(branch?.currency) || currencySymbol(branch?.currency);
  const sum = (value) =>
    (months.reduce((total, m) => total + Math.round(value(m) * 100), 0) / 100).toFixed(2);
  const stats = [
    ['Net payable', sum((m) => m.net.total)],
    ['Sales tax', sum((m) => m.output.total)],
    ['Eligible input tax', sum((m) => m.input.total)],
    ['Unused credit', sum((m) => m.credit_carried)],
  ];
  return {
    metrics: stats.map(([label, value]) => ({ label, value })),
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      stats,
      currency,
      title: ['GST breakdown', label, currency].filter(Boolean).join(' · '),
      columns: ['Period / tax', 'Output', 'Input', 'Payable'],
      rows: months.flatMap((m) =>
        ['igst', 'cgst', 'sgst'].map((head) => [
          m.period + ' ' + head.toUpperCase(),
          ...[m.output, m.input, m.net].map((values) => values[head].toFixed(2)),
        ])
      ),
      note: 'Based on recorded tax heads. Credits are applied within each month. Unused credits are shown separately. This summary does not file a return or pay tax.',
    },
  };
}

function allowed(user) {
  return (
    user?.access?.report?.read === true &&
    user.access.sales?.session_filter !== true &&
    require('../controllers/dashboard.controller').canSeeFinancials(user)
  );
}

async function statement(req, model, from, to, period) {
  const result = await require('./sale.service').taxPayablePage({
    timeZone: model.timeZone,
    starting_date: from,
    ending_date: to,
    branch_id: model.branchId,
    license: req.user.license,
  });
  if (!result.status) {
    if (['TAX_CURRENCY_MISMATCH', 'INVALID_TAX_VALUE'].includes(result.code))
      return { error: result.message };
    throw new Error('Could not load Tax Payable.');
  }
  const { ObjectId } = require('mongodb');
  const branches = await model.getCollection('branches');
  const branch = await branches.findOne(
    {
      _id: new ObjectId(String(model.branchId)),
      license: new ObjectId(String(req.user.license)),
    },
    { projection: { currency: 1 } }
  );
  let label = ['week', 'month', 'year'].includes(period)
    ? 'this ' + period
    : period.replaceAll('_', ' ');
  if (period === 'custom') {
    const moment = require('moment-timezone');
    const start = moment(from).tz(model.timeZone),
      end = moment(to).tz(model.timeZone);
    if (start.isSame(end, 'day')) label = start.format('D MMMM YYYY');
    else if (start.isSame(end, 'month') && start.date() === 1 && end.date() === end.daysInMonth())
      label = start.format('MMMM YYYY');
    else label = start.format('D MMM YYYY') + ' to ' + end.format('D MMM YYYY');
  }
  const scope = {
    branch_id: String(model.branchId),
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    timezone: model.timeZone,
  };
  const view = present(result.data.months, label, branch);
  const data = { scope, ...view, source: 'Tax Payable', link: '#/taxpayable' };
  if (!view.presentation)
    return { ...data, answer: 'The Tax Payable report has no tax entries for ' + label + '.' };
  const money = [view.presentation.currency, view.presentation.stats[0][1]]
    .filter(Boolean)
    .join(' ');
  const tax_export = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([String(req.user.license), scope, period, view.presentation]))
    .digest('hex');
  return {
    ...data,
    tax_export,
    answer: 'Tax payable for ' + label + ' is ' + money + ' after eligible purchase credits.',
  };
}

async function checkExport(req, res) {
  const { report_branch, from, to, period, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  if (
    !req.assistAccess?.cloud ||
    !allowed(req.user) ||
    report_branch !== String(req.tenantContext.branchId) ||
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', req.user)
  )
    return res
      .status(403)
      .json({ type: 'error', message: 'Financial reports require access at the original outlet.' });
  const valid = (s) =>
    typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  if (
    !valid(from) ||
    !valid(to) ||
    from > to ||
    typeof period !== 'string' ||
    !/^[a-z_]{1,40}$/.test(period) ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a fresh tax report.' });
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const data = await statement(req, model, from, to, period);
  if (data.tax_export !== check)
    return res.status(409).json({
      type: 'error',
      message: 'Tax figures changed. Run the report again before downloading.',
    });
  return res.json({ type: 'success', data: { check, view: data.presentation, scope: data.scope } });
}

module.exports = {
  creditGuide,
  creditQuestion,
  creditSummary,
  requestedWindow,
  relativeWindow,
  calendarRange,
  present,
  allowed,
  statement,
  checkExport,
};
