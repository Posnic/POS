'use strict';
const moment = require('moment-timezone');
const InvoiceRepository = require('../repositories/invoice.repository');
const { branchTimezone } = require('../utils/date-preference');
const { dateRange, periodFrom } = require('./ask-posnic.service');
const { receiptSessionDates } = require('./ai-assist-recorded-sales');
const { allowed } = require('./ai-assist-operator');

function parse(question) {
  const match =
    /^(?:(?:please )?(?:(?:find|show|list|get)(?: me)?|which) )?(?:(?:all|every|the) )?(?:cancell?ed (?:sales? )?invoices?|(?:sales? )?invoices? (?:(?:that|which) )?(?:(?:were|was|have been|has been) )?cancell?ed)(?:\s+(today|yesterday|(?:last|this) (?:week|month|year)))?(?:\s+page\s+([1-9]\d{0,5}))?[.!?]?$/i.exec(
      question.trim().replace(/\s+/g, ' ')
    );
  return match && { window: match[1]?.toLowerCase() || '', page: Number(match[2] || 1) };
}

// Resolve only a page request against the immediately preceding invoice
// result. Never execute a saved next/previous prompt or reuse its rows.
async function followPage(req, question) {
  if (!req.body?.conversation_id) return null;
  const match =
    /^(?:please\s+)?(?:(?:show(?: me)?|open|go to|take me to)\s+)?(?:the\s+)?(?:(next|previous|first|last)\s+page|page\s+([1-9]\d{0,5})|(go back|go forward) one page)(?:\s+please)?[?.!]?$/i.exec(
      question.trim()
    );
  if (!match) return null;
  const prior = await require('./ask-posnic-platform.service').previousAnswer(
    req,
    req.body.conversation_id,
    { requireLastMessage: true }
  );
  const list = prior?.invoice_list;
  if (
    prior?.intent !== 'cancelled_invoices' ||
    prior.scope?.branch_id !== String(req.tenantContext.branchId) ||
    !Number.isSafeInteger(list?.page) ||
    list.page < 1 ||
    list.page > 999999 ||
    typeof list.window !== 'string' ||
    !/^(?:today|yesterday|(?:this|last) (?:week|month|year))?$/.test(list.window)
  )
    return null;
  const action = (match[1] || match[3] || '').toLowerCase();
  const page = match[2]
    ? Number(match[2])
    : action === 'first' || action === 'last'
      ? 1
      : Math.max(1, list.page + (['previous', 'go back'].includes(action) ? -1 : 1));
  return { window: list.window, page, navigate: action === 'last' ? 'last' : 'bounded' };
}

function canRead(req) {
  return (
    req.user?.access?.sale?.read !== false &&
    allowed(req.user, 'sales', 'read') &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  );
}

// Sales receipts share the financial permission, but only invoice
// documents require the outlet's Invoices switch.
function canReadInvoices(req) {
  return (
    canRead(req) && require('./ai-assist-invoice-access').invoicesEnabled(req.assistFeatureValues)
  );
}

async function read(req, model, selection) {
  if (!canReadInvoices(req))
    throw Object.assign(new Error('Your role cannot read invoice reports.'), { statusCode: 403 });
  const { branchId, licenseId } = req.tenantContext;
  const branches = await model.getCollection('branches');
  const branch = await branches.findOne(
    { _id: branchId, license: licenseId },
    { projection: { time_zone: 1 } }
  );
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  const params = { status: 'cancelled', sort: 'cancelled_recent', limit: 10, page: selection.page };
  if (selection.window) params.cancelledRange = dateRange(periodFrom(selection.window), timezone);
  if (req.user.access?.sales?.session_filter === true) {
    const session = await receiptSessionDates(req, req.db);
    if (!session)
      throw Object.assign(new Error('Open an outlet session to view invoices.'), {
        statusCode: 403,
      });
    params.from = session.$gte.toISOString();
    params.to = session.$lte.toISOString();
  }
  const result = await new InvoiceRepository().listInvoices(params, {
    branchId,
    licenseId,
    pageNavigation: selection.navigate,
  });
  if (!result.status) throw new Error(result.message);
  const { total, page, pages, hasMore } = result.meta;
  const pageRequest = (number) =>
    'Show cancelled invoices' +
    (selection.window ? ' ' + selection.window : '') +
    ' page ' +
    number;
  const entries = result.data.map((doc) => ({
    id: String(doc._id),
    number: String(doc.invoice_id || doc._id),
    customer: String(doc.customer_name || ''),
    cancelled: doc.cancelled_date
      ? moment(doc.cancelled_date).tz(timezone).format('YYYY-MM-DD HH:mm')
      : '',
    reason: String(doc.cancel_reason || ''),
  }));
  const answer =
    (total === 1 ? '1 cancelled invoice' : total + ' cancelled invoices') +
    (selection.window ? ' · ' + selection.window : '') +
    (selection.navigate ? ' · Page ' + page + ' of ' + pages : '');
  return {
    answer,
    scope: { branch_id: String(branchId) },
    invoice_list: {
      entries,
      total,
      page,
      pages,
      window: selection.window || '',
      ...(page > 1 ? { previous: pageRequest(Math.min(pages, page - 1)) } : {}),
      ...(hasMore ? { next: pageRequest(page + 1) } : {}),
    },
  };
}

// The CSV contains individual receipts even when requested from a total.
function canExport(req, preferences) {
  return Boolean(
    req.assistAccess?.cloud &&
    canRead(req) &&
    require('./ask-posnic-platform.service').capabilityAllowed(preferences, 'insights', req.user) &&
    require('../controllers/dashboard.controller').checkPermission('report', 'read', req.user)
  );
}

module.exports = { parse, followPage, canRead, canReadInvoices, canExport, read };
