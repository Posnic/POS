'use strict';

const performance = require('./ai-assist-business-review');
const stock = require('./ai-assist-stock-value');
const { activeCatalog } = require('./ask-posnic-catalog');
const { moduleAccessAllowed } = require('../utils/access-resolver');

function matches(text) {
  text = performance.reportSubject(text);
  return (
    /\b(?:business|shop|store|company|outlet)\b/i.test(text) &&
    /\b(?:health(?:y|check)?|check[ -]?up|vital signs)\b/i.test(text)
  );
}

// Keep composite questions together before single-report routing narrows the tool list.
function composite(text) {
  return (
    /\b(?:profit|financial|earnings|performance|revenue|turnover)\b/i.test(text) &&
    /\b(?:stock|inventory|goods on hand)\b/i.test(text) &&
    /\b(?:balances?|outstanding|unpaid|debts?|receivables?|payables?)\b/i.test(text) &&
    !/\b(?:charge|collect|pay|order|buy|sell|change|refund|transfer)\b/i.test(text)
  );
}

function supported(text) {
  return (
    performance.supported(text.replace(/\b(?:health|stock|inventory)\b/gi, '')) &&
    !/\b(?:only|except|send to|for branch|for outlet|disable|delete|update)\b/i.test(text)
  );
}

function allowed(req, prefs) {
  return (
    performance.allowed(req.user) &&
    require('./ai-assist-open-accounts').allowed(req, prefs, true) &&
    ['item', 'report', 'customer', 'receiving'].every((key) =>
      moduleAccessAllowed(req.user, key, 'read')
    )
  );
}

async function snapshot(req, model, prefs) {
  if (!allowed(req, prefs))
    throw Object.assign(new Error('Check financial, inventory and account access.'), {
      statusCode: 403,
    });
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const inventory = await stock.read(req, req.db.collection('items'), {
    license,
    branch_id,
    ...activeCatalog(),
  });
  const balances = await require('./ai-assist-open-accounts').read(
    req,
    model,
    prefs,
    'open_accounts',
    ''
  );
  const tables = [];
  if (inventory.presentation?.stats?.length)
    tables.push({
      version: 1,
      layout: 'visitHistory',
      title: 'Current inventory',
      columns: ['Measure', 'Value'],
      rows: inventory.presentation.stats.map(([label, value]) => [label, String(value)]),
      note: 'Tracked products at this outlet. Retail values use fixed prices before discounts.',
    });
  if (balances.presentation) tables.push(balances.presentation);
  const summary = [inventory.answer, balances.answer].join('\n');
  const fingerprint = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([tables, summary, balances.customer_ids]))
    .digest('hex');
  const complete = Boolean(
    balances.presentation &&
    !balances.answer.includes('Excluded pending verification') &&
    inventory.presentation &&
    !inventory.presentation.stats.slice(2).some(([, count]) => Number(count) > 0)
  );
  return {
    tables,
    summary,
    fingerprint,
    complete,
    asOf: inventory.scope.as_of,
    customerIds: balances.customer_ids,
  };
}

async function review(req, model, branch, ranges, prefs) {
  const current = await snapshot(req, model, prefs);
  const result = await performance.review(model, branch, ranges);
  const stamp = require('moment-timezone')(current.asOf)
    .tz(model.timeZone)
    .format('DD MMM YYYY HH:mm z');
  return {
    ...result,
    complete: result.complete && current.complete,
    answer: result.answer + '\n\nCurrent snapshot · ' + stamp + '\n' + current.summary,
    source: result.source + ', inventory and visible open balances',
    tables: [...result.tables, ...current.tables],
    presentations: [
      ...result.presentations,
      ...current.tables.map((table) => ({ ...table, snapshot_at: current.asOf })),
    ],
    snapshot_at: current.asOf,
    customer_ids: current.customerIds,
    snapshotHash: current.fingerprint,
  };
}

function exportCheck(report, branch, period, at) {
  return require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([String(branch), period, at, report.snapshotHash, report.tables]))
    .digest('hex');
}

async function checkExport(req, res) {
  const { report_branch, period, at, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  const prefs = await platform.getPreferences(req);
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !allowed(req, prefs) ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    return res
      .status(403)
      .json({ type: 'error', message: 'Health report access is required at the original outlet.' });
  if (
    ![
      'today',
      'yesterday',
      'week',
      'month',
      'year',
      'last_week',
      'last_month',
      'last_year',
    ].includes(period) ||
    typeof at !== 'string' ||
    !Number.isFinite(Date.parse(at)) ||
    new Date(at).toISOString() !== at ||
    Date.parse(at) > Date.now() ||
    typeof check !== 'string' ||
    !/^[0-9a-f]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a new health report.' });
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const { branch } = await require('../utils/branch-access').context(req);
  const date = new Date(at);
  const range = require('./ask-posnic.service').dateRange(period, model.timeZone, date);
  const unit = ['today', 'yesterday'].includes(period) ? 'day' : period.replace(/^last_/, '');
  const ranges = performance.windows(
    range.start_date,
    period === 'today' ? date : range.end_date,
    unit,
    model.timeZone,
    period === 'yesterday' || period.startsWith('last_')
  );
  const fresh = await review(req, model, branch, ranges, prefs);
  if (!fresh.complete || exportCheck(fresh, report_branch, period, at) !== check)
    return res.status(409).json({
      type: 'error',
      message: 'The figures changed. Run the health report again before downloading.',
    });
  return res.json({
    type: 'success',
    data: { tables: fresh.tables, checkedAt: fresh.snapshot_at, check },
  });
}

module.exports = {
  exportCheck,
  checkExport,
  composite,
  matches,
  supported,
  allowed,
  snapshot,
  review,
};
