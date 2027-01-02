'use strict';
const { ObjectId } = require('mongodb');
const { createHash } = require('node:crypto');
const Invoice = require('../repositories/invoice.repository');
const platform = require('./ask-posnic-platform.service');
const version = (sale) => createHash('sha256').update(JSON.stringify(sale)).digest('hex');

function request(text) {
  return /^(?:(?:please|could you|can you)\s+)*(?:convert|turn|change)\s+(?:(?:my|the|a|an)\s+)?(?:(last|latest)\s+)?(?:sales?\s+order|sale|receipt)(?:\s+#?([\w./-]+))?\s+(?:in)?to\s+(?:an?\s+)?invoice[.!?]?$/i.exec(
    text.trim()
  );
}
function fail(message, statusCode = 409) {
  throw Object.assign(new Error(message), { statusCode });
}

async function access(req) {
  const prefs = await platform.getPreferences(req);
  if (
    !require('./ai-assist-invoice-list').canRead(req) ||
    !prefs.allowed_actions.includes('sale_checkout')
  )
    fail('Sales checkout and invoice access are required.', 403);
  const wall = { branch_id: req.tenantContext.branchId, license: req.tenantContext.licenseId };
  const filter = { ...wall };
  if (req.user.access?.sales?.session_filter === true) {
    filter.date = await require('./ai-assist-recorded-sales').receiptSessionDates(req, req.db);
    if (!filter.date) fail('Open an outlet session first.', 403);
  }
  return { filter, wall };
}

async function existing(db, wall, sale, options = {}) {
  const invoice = await db
    .collection('invoices')
    .findOne({ ...wall, sale_id: { $in: [sale._id, String(sale._id)] } }, options);
  if (!sale.source_invoice_id && !invoice) return null;
  if (
    !invoice ||
    String(invoice._id) !== String(sale.source_invoice_id) ||
    invoice.status === 'cancelled'
  )
    fail('Check the invoice link for this order in Sales History.');
  return { existing: true, id: String(invoice._id), invoice_id: invoice.invoice_id };
}

async function prepare(req, match, sign) {
  const { filter, wall } = await access(req);
  if (!match[1] && !match[2])
    return {
      intent: 'order_number_input',
      answer: 'Which order should I invoice? Include the receipt number from Sales History.',
    };
  if (match[2]) filter.sales_id = match[2];
  else filter.sale_process = { $in: ['Add', 'Edit'] };
  const rows = await req.db
    .collection('sales')
    .find(filter)
    .sort({ date: -1, _id: -1 })
    .limit(match[2] ? 2 : 1)
    .toArray();
  if (rows.length !== 1)
    return {
      intent: 'order_number_input',
      answer: 'Check the order number in Sales History for this outlet.',
    };
  const sale = rows[0];
  if (sale.sale_process === 'Hold')
    return {
      intent: 'receipt_help',
      answer:
        'Resume this held order in New Sale and finish checkout first. Stock has not been booked again.',
    };
  const prior = await existing(req.db, wall, sale);
  if (prior)
    return {
      intent: 'invoice_lookup',
      invoice_id: prior.id,
      answer: 'Order ' + sale.sales_id + ' already has invoice ' + prior.invoice_id + '.',
    };
  const data = Invoice.orderDocument(sale);
  const previews = require('./ai-assist-invoice-conversion');
  const conversion = previews.review(req, 'order', sale, data);
  return {
    intent: 'order_invoice_review',
    conversion,
    invoice_review: sign({
      order: String(sale._id),
      version: version(sale),
      preview: previews.digest(conversion),
    }),
    answer:
      'Issue an invoice for order ' +
      sale.sales_id +
      '? The existing sale, stock and payments will be reused.',
    presentation: {
      version: 1,
      title: 'Order ' + sale.sales_id,
      columns: ['Product', 'Qty', 'Unit price'],
      rows: data.lines.map((l) => [l.item_name, l.qty, l.unit_price]),
      note: [
        data.customer_name || 'Walk-in customer',
        sale.payment_status,
        'Total ' + data.total.toFixed(2),
        'Tax ' + data.tax_total.toFixed(2),
      ].join(' · '),
    },
  };
}

async function confirm(req, review) {
  const { filter, wall } = await access(req);
  const db = req.db;
  return require('../utils/write-stock-movement')(async (options) => {
    if (!options.session) fail('Invoice conversion requires a transaction-enabled outlet.');
    const sale = await db
      .collection('sales')
      .findOne({ ...filter, _id: new ObjectId(review.order) }, options);
    if (!sale) fail('Review the order again.');
    const prior = await existing(db, wall, sale, options);
    // Read current session dates outside the order transaction's snapshot.
    // A shift can end while the order or its existing invoice is loading.
    const window = await require('./ai-assist-recorded-sales').recoveryWindow(req, db, [sale.date]);
    if (!window.allowed) fail('This order is outside your current outlet session.', 403);
    await req.assistConversionClaim.verify();
    if (prior) return prior;
    if (version(sale) !== review.version) fail('The order changed. Review it again.');
    const invoice = await new Invoice().invoiceBookedOrder(
      sale,
      {
        ...req.tenantContext,
        userName: req.user.username,
        conversionClaim: req.assistConversionClaim,
      },
      options
    );
    await platform.audit(
      req,
      'assist_action_completed',
      { kind: 'order_invoice', sale: review.order, invoice: invoice.id },
      options.session
    );
    return invoice;
  });
}
module.exports = { request, prepare, confirm };
