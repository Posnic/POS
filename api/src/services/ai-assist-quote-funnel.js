'use strict';

const { ObjectId } = require('mongodb');
const { units, currencyProjection, recordedCurrency } = require('./ai-assist-daily-ledger');
const { branchTimezone } = require('../utils/date-preference');
const { reportableSales } = require('../helpers/reportable-sales');
const demo = require('./demo-data');
const intent = 'quote_funnel';

function conversionRate(count, total) {
  // The cohort limit is 5,000. Use hundredths when tenths would imply none or all.
  const tenths = Math.round((count * 1000) / total);
  if (count > 0 && count < total && (tenths === 0 || tenths === 1000))
    return (Math.round((count * 10000) / total) / 100).toFixed(2) + '%';
  return (tenths / 10).toFixed(1) + '%';
}

function matches(q) {
  if (/\bhow many (?:of (?:our|the) )?(?:quotes|quotations) (?:did (?:we|i) )?convert\b/i.test(q))
    return true;
  return (
    /\b(?:quotes?|quotations?)\b/i.test(q) &&
    /\b(?:funnel|pipeline|conversion(?:s| rate)?|converted|became|turned into|led to|resulted in|win rate|close rate)\b/i.test(
      q
    ) &&
    !/\b(?:create|convert|change|send|issue|cancel|update|delete|edit|make|schedule|email|how to|how do i)\b/i.test(
      q
    )
  );
}
function supported(q) {
  return !/\b(?:customers?|employees?|cashiers?|sellers?|by branch|by outlet|branches|outlets|only|except|excluding|over|under|average|compare|versus|vs|forecast|products?|items?|revenue|amount|total value|QUO-|INV-)\b/i.test(
    q
  );
}
function restriction(req, prefs, previous) {
  if (
    !req.assistAccess?.cloud ||
    req.user.access?.sales?.session_filter === true ||
    (previous && previous.scope?.branch_id !== String(req.tenantContext.branchId)) ||
    !require('./ai-assist-invoice-list').canRead(req) ||
    !require('./ask-posnic-platform.service').capabilityAllowed(prefs, 'insights', req.user)
  )
    return 'This report requires outlet-wide sales, financial and insights access in the original outlet.';
  // Only explain the outlet setting to an operator who can otherwise read the report.
  if (!require('./ai-assist-invoice-access').invoicesEnabled(req.assistFeatureValues))
    return 'The Invoices feature is turned off for this outlet. Quote conversion requires Invoices in Settings > Features.';
  return null;
}
function canRead(req, prefs) {
  return !restriction(req, prefs);
}
function ids(keys) {
  return [...new Set(keys.filter((k) => /^[0-9a-f]{24}$/i.test(String(k))).map(String))].flatMap(
    (id) => [new ObjectId(id), id]
  );
}
function same(a, b) {
  return !!a && !!b && String(a) === String(b);
}
function validAmount(v) {
  return v !== null && v > 0n;
}
function settled(sale, invoice, branch) {
  const policy = recordedCurrency(sale, branch);
  if (
    !policy ||
    sale.payment_status !== 'Paid' ||
    sale.invoice_payment_pending ||
    sale.refund_reconciliation_pending
  )
    return false;
  const minor = (value) => units(value, policy.currencyDigits);
  const amount = minor(sale.sales_total ?? sale.total);
  if (!validAmount(amount) || (sale.payment_pending != null && minor(sale.payment_pending) !== 0n))
    return false;
  if (!invoice) return true;
  if (
    invoice.status !== 'paid' ||
    minor(invoice.balance) !== 0n ||
    minor(invoice.paid_amount) !== amount ||
    minor(invoice.total) !== amount
  )
    return false;
  const entries = sale.invoice_payment_receipts;
  if (entries == null) return true;
  if (!Array.isArray(entries)) return false;
  const seen = new Set();
  let due = amount;
  for (const row of entries) {
    const paid = minor(row?.amount);
    if (
      !validAmount(paid) ||
      !row.requestId ||
      seen.has(row.requestId) ||
      minor(row.previous) !== due ||
      minor(row.balance) !== due - paid
    )
      return false;
    seen.add(row.requestId);
    due -= paid;
  }
  return due === 0n;
}
async function answer(req, question, prefs, previous) {
  const { branchId, licenseId } = req.tenantContext;
  const denied = restriction(req, prefs, previous);
  if (denied) throw Object.assign(new Error(denied), { statusCode: 403 });
  if (!supported(question))
    return {
      intent: 'clarification',
      answer:
        'I can track all quotes created in one period at this outlet through to paid sales. Which period should I use?',
      suggestions: ['Quote conversion this month'],
    };
  const wall = { license: licenseId, branch_id: branchId };
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Current outlet unavailable.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  const period = require('./ask-posnic.service').periodFrom(question, null, 'month');
  const range = require('./ai-assist-largest-bill').reportWindow(
    question,
    period,
    timezone,
    branch
  );
  const end = new Date(Math.min(Date.now(), +range.end_date));
  const base = {
    intent,
    mode: 'direct',
    link: '#/quotes',
    period: range.period,
    scope: {
      branch_id: String(branchId),
      outlet: branch.branch_name,
      timezone,
      from: range.start_date?.toISOString(),
      to: end.toISOString(),
    },
  };
  const read = async (name, filter, projection) =>
    req.db
      .collection(name)
      .find(
        {
          ...wall,
          deleted: { $ne: true },
          is_deleted: { $ne: true },
          training: { $ne: true },
          is_training: { $ne: true },
          $and: [await demo.filterFor(name, { branchId, licenseId }), filter],
        },
        { projection }
      )
      .limit(5001)
      .maxTimeMS(15000)
      .toArray();
  const quotes = await read(
    'quotes',
    { created_date: { ...(range.start_date ? { $gte: range.start_date } : {}), $lte: end } },
    { invoice_id: 1, converted_sale_id: 1, status: 1 }
  );
  if (!quotes.length)
    return { ...base, answer: 'No quotes created during ' + range.label + ' at this outlet.' };
  if (quotes.length > 5000)
    return {
      ...base,
      answer: 'Choose a shorter period with up to 5,000 quotes. No partial rate was calculated.',
    };
  const invoiceIds = ids(quotes.map((q) => q.invoice_id));
  const invoices = invoiceIds.length
    ? await read(
        'invoices',
        { _id: { $in: invoiceIds } },
        { status: 1, sale_id: 1, source_quote_id: 1, total: 1, paid_amount: 1, balance: 1 }
      )
    : [];
  const byInvoiceId = new Map(invoices.map((doc) => [String(doc._id), doc]));
  const saleIds = ids([
    ...quotes.map((q) => q.converted_sale_id),
    ...invoices.map((i) => i.sale_id),
  ]);
  const sales = saleIds.length
    ? await read(
        'sales',
        { _id: { $in: saleIds }, ...reportableSales() },
        {
          source_invoice_id: 1,
          source_quote_id: 1,
          payment_status: 1,
          payment_pending: 1,
          sales_total: 1,
          total: 1,
          ...currencyProjection,
          invoice_payment_pending: 1,
          refund_reconciliation_pending: 1,
          'invoice_payment_receipts.requestId': 1,
          'invoice_payment_receipts.amount': 1,
          'invoice_payment_receipts.balance': 1,
          'invoice_payment_receipts.previous': 1,
        }
      )
    : [];
  if (sales.length > 5000)
    return { ...base, answer: 'Too many linked receipts. Choose a shorter period.' };
  const receipts = new Map(sales.map((s) => [String(s._id), s]));
  let advanced = 0,
    posted = 0,
    paid = 0,
    uncertain = 0;
  for (const quote of quotes) {
    if (['cancelled', 'declined'].includes(quote.status)) continue;
    const invoice = byInvoiceId.get(String(quote.invoice_id));
    if (quote.invoice_id && (!invoice || !same(invoice.source_quote_id, quote._id))) {
      uncertain++;
      continue;
    }
    if (invoice?.status === 'cancelled') continue;
    if (invoice?.status === 'draft' && !invoice.sale_id && !quote.converted_sale_id) {
      advanced++;
      continue;
    }
    const sale = receipts.get(String(invoice?.sale_id || quote.converted_sale_id));
    if (!sale) {
      if (invoice || quote.converted_sale_id || ['converted', 'invoiced'].includes(quote.status))
        uncertain++;
      continue;
    }
    if (
      (quote.converted_sale_id && !same(quote.converted_sale_id, sale._id)) ||
      (invoice
        ? !['paid', 'partial', 'unpaid'].includes(invoice.status) ||
          !same(sale.source_invoice_id, invoice._id) ||
          !same(invoice.sale_id, sale._id)
        : !same(sale.source_quote_id, quote._id) || sale.source_invoice_id) ||
      (sale.source_quote_id && !same(sale.source_quote_id, quote._id))
    ) {
      uncertain++;
      continue;
    }
    advanced++;
    posted++;
    if (settled(sale, invoice, branch)) paid++;
    else if (sale.payment_status === 'Paid' || invoice?.status === 'paid') uncertain++;
  }
  const rate = (n) => conversionRate(n, quotes.length);
  const labels = ['Quotes created', 'Invoiced or sold', 'Sales posted', 'Paid in full'];
  const rows = [quotes.length, advanced, posted, paid].map((n, i) => [labels[i], n, rate(n)]);
  const warning = uncertain
    ? 'Check ' +
      uncertain +
      ' quote link' +
      (uncertain === 1 ? '' : 's') +
      ' or payment records. Only confirmed stages are counted.'
    : '';
  return {
    ...base,
    answer:
      posted +
      ' of ' +
      quotes.length +
      (quotes.length === 1 ? ' quote' : ' quotes') +
      ' created during ' +
      range.label +
      ' led to verified sales (' +
      rate(posted) +
      '). Paid in full · ' +
      paid +
      '.',
    presentation: {
      version: 1,
      title: 'Quote conversion',
      layout: 'funnel',
      columns: ['Stage', 'Quotes', 'Share of quotes'],
      chartColumn: 1,
      rows,
      stats: [
        ['Quote to sale', rate(posted)],
        ['Quote to paid', rate(paid)],
      ],
      warning,
      note: 'All quotes created in the period count, including drafts and declines. Later outcomes are included. Direct sales skip invoicing. Draft invoices count only in the second stage.',
    },
  };
}
module.exports = { intent, matches, supported, canRead, answer };
