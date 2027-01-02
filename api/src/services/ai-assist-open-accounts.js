'use strict';

const moment = require('moment-timezone');
const customers = require('./ai-assist-receivables');
const suppliers = require('./ai-assist-supplier-balances');
const intents = ['payable_ageing', 'open_accounts'];

function intentFrom(text) {
  if (
    /\b(?:tax|gst|pay|record|apply|collect|send|settle|write off|remind\w*|create|transfer)\b/i.test(
      text
    )
  )
    return;
  const purchases = /\b(?:payables?|suppliers?|vendors?|purchase (?:bills?|invoices?))\b/i.test(
    text
  );
  if (!purchases) return;
  if (
    /\breceivables?\b/i.test(text) ||
    (/\b(?:customers?|debtors?|clients?)\b/i.test(text) &&
      /\b(?:owe|owing|debts?|dues?|balances?|outstanding)\b/i.test(text))
  )
    return 'open_accounts';
  if (
    /\b(?:ageing|aging|age breakdown|age analysis|days past due|how (?:long|far) (?:overdue|past due))\b/i.test(
      text
    )
  )
    return 'payable_ageing';
}

function allowed(req, prefs, combined) {
  return (
    req.user?.access?.sales?.session_filter !== true &&
    req.user.access?.receiving?.read !== false &&
    suppliers.canRead(req, prefs) &&
    (!combined || customers.canRead(req))
  );
}

function format(amount, digits) {
  const value = amount.toString().padStart(digits + 1, '0');
  return digits ? value.slice(0, -digits) + '.' + value.slice(-digits) : value;
}

async function read(req, model, prefs, intent, question) {
  const both = intent === 'open_accounts';
  if (!allowed(req, prefs, both))
    throw Object.assign(new Error('You need access to all requested accounts at this outlet.'), {
      statusCode: 403,
    });
  const scope = {
    branch_id: String(req.tenantContext.branchId),
    as_of: new Date().toISOString(),
    timezone: model.timeZone,
  };
  const base = { scope, customer_ids: [], metrics: [] };
  const stop = (answer) => ({ ...base, answer });
  if (
    /\d|\b(?:last|yesterday|tomorrow|since|before|after|between|month|week|year|except|excluding|only|across|branches|named|above|below|send|apply|record|transfer|settle|collect|pay)\b/i.test(
      question
    )
  )
    return stop(
      'This view covers all current balances at this outlet. Ask for supplier ageing or both receivables and payables.'
    );
  const incoming = both
    ? await customers.read(req, model, 'receivable_ageing', question, { ageSummary: true })
    : null;
  if (both && !incoming.groups) return stop(incoming.answer);
  const outgoing = await suppliers.read(req, prefs, true);
  scope.outlet = outgoing.outlet;
  if (both) {
    scope.as_of = incoming.scope.as_of;
    base.customer_ids = incoming.customer_ids;
  }
  const today = moment.tz(scope.as_of, scope.timezone).startOf('day');
  const groups = new Map();
  const groupFor = (code, digits) => {
    if (!groups.has(code))
      groups.set(code, {
        digits,
        bands: customers.bands.map(() => ({ customers: 0, suppliers: 0, dueIn: 0n, dueOut: 0n })),
      });
    const group = groups.get(code);
    if (group.digits !== digits) return null;
    return group;
  };
  const precision = 'Check currency precision on open bills before comparing balances.';
  for (const account of incoming?.groups.values() || []) {
    const group = groupFor(account.currency, account.setting.currencyDigits);
    if (!group || account.bands.some((b) => !Number.isSafeInteger(b.sum))) return stop(precision);
    account.bands.forEach((b, i) => {
      group.bands[i].customers = b.count;
      group.bands[i].dueIn = BigInt(b.sum);
    });
  }
  for (const entry of outgoing.ageing) {
    const group = groupFor(entry.label, entry.policy.currencyDigits);
    if (!group) return stop(precision);
    const band = group.bands[customers.bucket(entry.due, today)];
    band.suppliers++;
    band.dueOut += BigInt(entry.amount);
  }
  const rows = [],
    totals = [],
    stats = [],
    alerts = [];
  for (const code of [...groups.keys()].sort()) {
    const { digits, bands } = groups.get(code);
    let dueIn = 0n,
      dueOut = 0n;
    bands.forEach((b, i) => {
      if (!b.customers && !b.suppliers) return;
      dueIn += b.dueIn;
      dueOut += b.dueOut;
      rows.push([
        customers.bands[i],
        code,
        ...(both ? [b.customers, format(b.dueIn, digits)] : []),
        b.suppliers,
        format(b.dueOut, digits),
      ]);
    });
    // Only dated bills strictly before the outlet's current day are overdue.
    const late = bands.filter((_, i) => customers.isOverdueBand(i));
    const pastIn = late.reduce((sum, b) => sum + b.dueIn, 0n);
    const pastOut = late.reduce((sum, b) => sum + b.dueOut, 0n);
    const pending = [];
    if (pastIn) pending.push(format(pastIn, digits) + ' to collect');
    if (pastOut) pending.push(format(pastOut, digits) + ' to pay');
    if (pending.length) alerts.push(code + ' overdue · ' + pending.join(' · '));
    if (both) stats.push(['Receivable · ' + code, format(dueIn, digits)]);
    stats.push(['Payable · ' + code, format(dueOut, digits)]);
    totals.push(
      code +
        ' · ' +
        (both ? 'Receivable ' + format(dueIn, digits) + ' · ' : '') +
        'Payable ' +
        format(dueOut, digits)
    );
  }
  const exclusions = [];
  if (incoming?.uncertain)
    exclusions.push(
      incoming.uncertain + ' customer record' + (incoming.uncertain === 1 ? '' : 's')
    );
  if (outgoing.uncertain)
    exclusions.push(
      outgoing.uncertain + ' purchase record' + (outgoing.uncertain === 1 ? '' : 's')
    );
  if (exclusions.length)
    alerts.push('Excluded pending verification · ' + exclusions.join(', ') + '.');
  const answer = [totals.join('\n') || 'No verified open balances.', ...alerts].join('\n');
  const summary =
    stats.length && stats.length <= 8
      ? alerts.join('\n') || 'Verified outstanding amounts by currency.'
      : answer;
  return {
    ...base,
    answer,
    summary,
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      stats: stats.length <= 8 ? stats : undefined,
      title:
        (both ? 'Receivables and payables' : 'Accounts payable ageing') +
        ' · ' +
        today.format('DD MMM YYYY'),
      columns: [
        'Age',
        'Currency',
        ...(both ? ['Sales bills', 'Receivable'] : []),
        'Purchases',
        'Payable',
      ],
      rows,
      note:
        'Days past due at this outlet. Missing dates are separate. Recorded payments and applied purchase credits reduce balances.' +
        (both ? ' Receivables cover visible customers only.' : '') +
        (groups.has('Unspecified')
          ? ' Check currency on unlabelled purchases before relying on totals.'
          : ''),
    },
  };
}
// Rebuild current balances on download. Bind the snapshot to the local day,
// permissions-visible accounts and currency buckets, without exposing a ledger.
function attachExport(req, data) {
  if (![...intents, 'receivable_ageing'].includes(data.intent) || !data.presentation?.rows?.length)
    return data;
  const { scope, customer_ids, answer, intent, presentation } = data;
  const day = moment.tz(scope.as_of, scope.timezone).format('YYYY-MM-DD');
  const check = require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        String(req.tenantContext.licenseId),
        String(req.user._id),
        scope.branch_id,
        scope.timezone,
        day,
        intent,
        [...customer_ids].sort(),
        answer,
        presentation,
      ])
    )
    .digest('hex');
  return { ...data, accounts_export: check };
}

async function checkExport(req, res) {
  const { report_branch, intent, check } = req.body || {};
  if (
    ![...intents, 'receivable_ageing'].includes(intent) ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a fresh balance report.' });
  const platform = require('./ask-posnic-platform.service');
  const prefs = await platform.getPreferences(req);
  const customerOnly = intent === 'receivable_ageing';
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    req.user.access?.sales?.session_filter === true ||
    !(customerOnly ? customers.canRead(req) : allowed(req, prefs, intent === 'open_accounts'))
  )
    return res
      .status(403)
      .json({ type: 'error', message: 'Check your account permissions at the original outlet.' });
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const result = customerOnly
    ? await customers.read(req, model, intent, '')
    : await read(req, model, prefs, intent, '');
  if (attachExport(req, { ...result, intent }).accounts_export !== check)
    return res.status(409).json({
      type: 'error',
      message: 'Balances changed. Run the report again before downloading.',
    });
  return res.json({
    type: 'success',
    data: {
      check,
      view: result.presentation,
      asOf: result.scope.as_of,
      timezone: result.scope.timezone,
      coverage: result.answer,
    },
  });
}

module.exports = { allowed, read, intentFrom, intents, attachExport, checkExport };
