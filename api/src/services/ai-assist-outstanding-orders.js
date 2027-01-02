'use strict';

const BaseModel = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const purchaseHistory = require('./purchase-history');
const { canRead } = require('./ai-assist-stock-received');

const moment = require('moment-timezone');
const { branchTimezone } = require('../utils/date-preference');

const periodPattern = '(today|yesterday|tomorrow|(?:this|last|next) (?:week|month|year))';
const dueSuffix = new RegExp(' (?:due|expected|arriving) ' + periodPattern + '$', 'i');
const trailingPeriod = new RegExp(' ' + periodPattern + '$', 'i');
const followupPattern = new RegExp(
  '^(?:(?:which|what) (?:ones? )?(?:are |is )?(?:due |expected )?|(?:what|how) about |(?:only |just )?(?:due )?)' +
    periodPattern +
    '[?!.]*$',
  'i'
);

function deliveryQuery(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .replace(/,? (?:please|yes that's it)$/i, '');
  const suffix = dueSuffix.exec(text);
  if (suffix) {
    const subject = text.slice(0, suffix.index).replace(/ (?:that )?(?:are|is)(?: still)?$/i, '');
    if (matches(subject, true)) return { period: suffix[1].toLowerCase() };
  }
  // A bare date can describe the order date. Infer the delivery date only when
  // the question itself asks about goods still coming from suppliers.
  const date = trailingPeriod.exec(text);
  if (date) {
    const subject = text.slice(0, date.index);
    if (/\b(?:coming|expecting|still due|to arrive|to come)\b/i.test(subject) && matches(subject))
      return { period: date[1].toLowerCase() };
  }
  const followup = followupPattern.exec(text);
  if (followup) return { followup: true, period: followup[1].toLowerCase() };
  return matches(text) ? {} : null;
}

async function deliveryWindow(req, period) {
  const { branchId, licenseId } = req.tenantContext;
  const branch = await (
    await BaseModel.getDb()
  )
    .collection('branches')
    .findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  // The PO form stores an expected calendar date at UTC midnight. Choose today's
  // date at the outlet, then compare the same date labels as the PO editor.
  const today = moment.utc(moment.tz(branchTimezone(branch)).format('YYYY-MM-DD'));
  const [relative, unit = 'day'] = period.split(' ');
  const start = unit === 'week' ? today.day(0) : today.startOf(unit);
  const offset = ['yesterday', 'last'].includes(relative)
    ? -1
    : ['tomorrow', 'next'].includes(relative)
      ? 1
      : 0;
  start.add(offset, unit);
  return {
    from: start.format('YYYY-MM-DD'),
    until: start.clone().add(1, unit).format('YYYY-MM-DD'),
  };
}

function validWindow(window) {
  const valid = (date) =>
    typeof date === 'string' && moment.utc(date, 'YYYY-MM-DD', true).isValid();
  return window && valid(window.from) && valid(window.until) && window.from < window.until;
}

function checkedWindow(window) {
  if (window === undefined) return undefined;
  if (!validWindow(window))
    throw Object.assign(new Error('Invalid expected delivery dates.'), { statusCode: 400 });
  return window;
}

// Older conversations stored absent options as BSON null. Never discard a
// date filter on a dated report or recalculate it relative to the reopen date.
function savedReport(payload) {
  const window = payload.scope?.delivery_window;
  if (payload.period == null ? window != null : !validWindow(window)) return null;
  const scope = { ...payload.scope };
  if (window === null) delete scope.delivery_window;
  if (payload.presentation?.note !== null) return { ...payload, scope };
  const { note, ...presentation } = payload.presentation;
  return { ...payload, scope, presentation };
}

const columns = [
  'Purchase order',
  'Remaining',
  'Expected on',
  'Supplier',
  'Status',
  'Ordered',
  'Received',
];

function matches(question, dated = false) {
  // Only unfiltered supplier deliveries belong here. Customer balances, named
  // suppliers and completed receipts must keep their own scope.
  const text = question
    .replace(
      /^(?:(?:can|could|would) you )?(?:please )?(?:show|list|display|i need to see)(?: me)?,? (?:uh )?/i,
      ''
    )
    .replace(/^(?:which |what are (?!we ))?(?:(?:all|the|our|my) )*/i, '');
  if (dated && /^(?:what )?(?:purchase|supplier) orders?$/i.test(text)) return true;
  if (
    /^(?:(?:outstanding|open|pending|partially received and open) (?:purchase orders?|supplier orders?|pos)|(?:purchase orders?|supplier orders?|pos) (?:are )?(?:still )?(?:outstanding|open|awaiting delivery))$/i.test(
      text
    )
  )
    return true;
  if (!/\b(?:suppliers?|purchase)\b/i.test(text)) return false;
  return (
    /^orders? (?:are )?still due from (?:our )?suppliers?$/i.test(text) ||
    /^(?:(?:open|outstanding|pending) )?(?:purchase |supplier )?orders? (?:with |have |where )?(?:items|quantities|units|products) (?:are )?still (?:due|to arrive|to come)(?: from (?:our )?suppliers?)?$/i.test(
      text
    ) ||
    /^(?:what (?:have (?:we|i) (?:still )?got|is|are we) (?:still )?(?:coming|expecting)|how many (?:items|units) are (?:still )?due) from (?:our )?suppliers?$/i.test(
      text
    )
  );
}

async function read(req, preferences, page, limit, window) {
  if (
    !req.assistAccess.cloud ||
    !canRead(req) ||
    !platform.capabilityAllowed(preferences, 'insights', req.user)
  )
    throw Object.assign(new Error('Receiving read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const history = await purchaseHistory(
    await BaseModel.getDb(),
    { branchId, licenseId },
    {
      status: 'outstanding',
      sort: 'expected_asc',
      page,
      limit,
      ...(window && { dueFrom: window.from, dueTo: window.until }),
    }
  );
  return {
    columns,
    rows: history.list.map((order) => [
      order.no || order.id,
      Number(order.remaining.toFixed(3)),
      order.expected ? order.expected.toISOString().slice(0, 10) : 'Unscheduled',
      order.supplier || 'Unassigned',
      order.status === 'partial' ? 'Partial' : 'Ordered',
      Number(order.ordered.toFixed(3)),
      Number(order.received.toFixed(3)),
    ]),
    orderIds: history.list.map((order) => order.id),
    total: history.total,
  };
}

async function fromChat(req, question, preferences, period) {
  const window = period ? await deliveryWindow(req, period) : undefined;
  const page = await read(req, preferences, 1, 50, window);
  const count = page.total;
  const subject =
    count === 1 ? '1 outstanding purchase order is' : count + ' outstanding purchase orders are';
  let summary = count
    ? subject + ' awaiting delivery.'
    : 'No purchase orders are awaiting delivery in this outlet.';
  if (period)
    summary = count
      ? subject + ' due ' + period + '.'
      : 'No outstanding purchase orders are due ' + period + '.';
  // Persist only populated options. Undefined values become null in saved chat history.
  const scope = { branch_id: String(req.tenantContext.branchId) };
  if (window) scope.delivery_window = window;
  const presentation = {
    version: 1,
    title: 'Outstanding purchase orders',
    columns,
    rows: page.rows,
    orderIds: page.orderIds,
  };
  if (!count)
    presentation.note =
      'Open Purchase orders to review delivery dates and check what has already arrived.';
  else if (count > page.rows.length)
    presentation.note = 'Showing the first 50 orders. Download the CSV for the full list.';
  const data = {
    intent: 'outstanding_orders',
    mode: 'direct',
    answer: summary,
    summary,
    period: period || null,
    scope,
    link: '#/purchaseorders',
    presentation,
  };
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', data);
  return data;
}

async function exportRows(req, res) {
  if (req.body.report_branch !== String(req.tenantContext.branchId))
    throw Object.assign(new Error('Open the report in the current outlet.'), { statusCode: 403 });
  const page = req.body.page ?? 1;
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
    throw Object.assign(new Error('Invalid purchase order report page.'), { statusCode: 400 });
  const data = await read(
    req,
    await platform.getPreferences(req),
    page,
    100,
    checkedWindow(req.body.delivery_window)
  );
  return res.json({ type: 'success', data });
}

module.exports = { deliveryQuery, fromChat, exportRows, savedReport };
