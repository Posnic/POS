'use strict';
const { ObjectId } = require('mongodb');
const sync = require('../services/invoice-sync');
const InvoiceRepository = require('../repositories/invoice.repository');
const BaseModel = require('../models/base.model');
const paymentMethods = require('../services/payment-methods');
const currency = require('./receipt-currency');

function exact(amount, digits) {
  const units = Math.round(amount * 10 ** digits);
  return Number.isSafeInteger(units) && units > 0 && units / 10 ** digits === amount;
}

// One bounded lookup for the displayed page. No payment keys or tender
// details leave the database when listing invoices on another register.
async function pendingIds(docs, scope) {
  const issued = docs.filter(
    (doc) =>
      ['unpaid', 'partial', 'paid'].includes(doc.status) && ObjectId.isValid(String(doc.sale_id))
  );
  const ids = issued.map((doc) => new ObjectId(String(doc.sale_id)));
  if (!ids.length) return new Set();
  const db = await BaseModel.getDb();
  const pending = await db
    .collection('sales')
    .find(
      {
        _id: { $in: ids },
        license: new ObjectId(String(scope.licenseId)),
        branch_id: new ObjectId(String(scope.branchId)),
        invoice_payment_pending: { $ne: null },
      },
      { projection: { source_invoice_id: 1 } }
    )
    .toArray();
  const links = new Map(pending.map((sale) => [String(sale._id), sale.source_invoice_id]));
  return new Set(
    issued
      .filter((doc) => {
        const sale = String(doc.sale_id);
        const source = links.get(sale);
        // Legacy sales may lack the reverse link, as in loadInvoiceSale.
        return links.has(sale) && (source == null || String(source) === String(doc._id));
      })
      .map((doc) => String(doc._id))
  );
}

async function linked(doc, access, scope) {
  if (
    !access.write ||
    !access.buyers ||
    !doc.sale_id ||
    !doc.customer_id ||
    doc.issue_pending ||
    !['unpaid', 'partial', 'paid'].includes(doc.status)
  )
    return;
  const sale = await sync.loadInvoiceSale(doc.sale_id, doc._id, scope);
  if (
    !sale ||
    String(sale.source_invoice_id) !== String(doc._id) ||
    String(sale.customer_id) !== String(doc.customer_id)
  )
    return;
  return sale;
}

function hasDocumentRows(doc) {
  const validRows = (rows) =>
    Array.isArray(rows) &&
    rows.every((row) => row && typeof row === 'object' && !Array.isArray(row));
  return (
    validRows(doc.items) && doc.items.length > 0 && (doc.charges == null || validRows(doc.charges))
  );
}

async function proposal(doc, sale, access, scope, methods) {
  if (!sale) return;
  if (sale.invoice_payment_pending) {
    const row = sale.invoice_payment_receipts?.find(
      (r) => r.requestId === sale.invoice_payment_pending
    );
    if (!row?.input || String(row.register_id || '') !== access.registerId)
      return { check: { blocked: true } };
    return { check: { request_id: row.requestId, method: row.input.method, amount: row.amount } };
  }
  if (!hasDocumentRows(doc)) return;
  const snapshot = sync.snapshotFromSale(sale);
  const saved = currency(sale);
  if (
    !snapshot ||
    !['unpaid', 'partial'].includes(doc.status) ||
    sale.sale_process !== 'Add' ||
    sale.deleted ||
    sale.cancelled ||
    sale.is_return ||
    sale.items_return?.length ||
    sale.items_return_total ||
    sale.return_total ||
    sale.is_training ||
    ![0, 1, 2].includes(access.digits) ||
    doc.currencyCode !== access.currencyCode ||
    doc.currencyDigits !== access.digits ||
    saved.currencyCode !== access.currencyCode ||
    saved.currencyDigits !== access.digits ||
    !exact(doc.balance, access.digits) ||
    doc.balance !== snapshot.balance ||
    sale.payment_pending !== doc.balance ||
    doc.paid_amount !== snapshot.paid_amount ||
    doc.sale_total !== snapshot.total ||
    doc.total !== snapshot.total ||
    doc.payment_revision !== snapshot.payment_revision ||
    (await sync.paymentReviewIssue(sale))
  )
    return;
  methods = methods || (await paymentMethods.read(await BaseModel.getDb(), scope.branchSettings));
  if (!methods.includes('Cash')) return;
  return {
    collectible: true,
    methods: methods.map((m) => (m === 'Upi' ? 'UPI' : m)),
    paymentReview: sync.paymentIdentity(sale, doc),
    revision: snapshot.payment_revision,
  };
}

async function review(doc, access, scope) {
  const sale = await linked(doc, access, scope);
  const offer = await proposal(doc, sale, access, scope);
  const receipts = confirmedReceipts(doc, sale);
  return receipts ? { ...offer, receipts } : offer;
}

// Show only a complete, reconciled breakdown. The invoice notes alone
// cannot establish that the sale finished posting each payment.
function confirmedReceipts(doc, sale) {
  if (
    !sale ||
    sale.invoice_payment_pending ||
    sale.deleted ||
    sale.cancelled ||
    sale.is_return ||
    sale.items_return?.length ||
    sale.return_total ||
    sale.items_return_total ||
    sale.is_training ||
    sale.sale_process !== 'Add' ||
    !['partial', 'paid'].includes(doc.status) ||
    !Array.isArray(doc.payments) ||
    !Array.isArray(sale.invoice_payment_receipts) ||
    ![0, 1, 2].includes(doc.currencyDigits)
  )
    return;
  const saved = currency(sale);
  const snapshot = sync.snapshotFromSale(sale);
  if (
    saved.currencyCode !== doc.currencyCode ||
    saved.currencyDigits !== doc.currencyDigits ||
    snapshot?.payment_revision !== doc.payments.length ||
    doc.payment_revision !== doc.payments.length ||
    doc.sale_total !== doc.total ||
    sale.payment_pending !== doc.balance ||
    snapshot.paid_amount !== doc.paid_amount ||
    snapshot.balance !== doc.balance ||
    snapshot.total !== doc.total ||
    !exact(doc.paid_amount, doc.currencyDigits)
  )
    return;
  const notes = new Map(doc.payments.map((p) => [p?.request_id, p]));
  const receipts = [];
  let paid = 0;
  const scale = 10 ** doc.currencyDigits;
  for (const entry of sale.invoice_payment_receipts) {
    const note = notes.get(entry?.requestId);
    if (
      !note ||
      !entry?.requestId ||
      entry.amount !== note.amount ||
      !exact(entry.amount, doc.currencyDigits) ||
      !(entry.date instanceof Date) ||
      !Number.isFinite(entry.date.getTime()) ||
      entry.input?.method !== note.method ||
      !['Cash', 'Bank transfer', 'UPI', 'Card', 'Cheque', 'Other'].includes(note.method)
    )
      return;
    notes.delete(entry.requestId);
    paid += Math.round(entry.amount * scale);
    receipts.push({ amount: entry.amount, method: note.method, date: entry.date });
  }
  if (paid === Math.round(doc.paid_amount * scale)) return receipts.reverse();
}

async function record(body, res, access, scope, methods, register_id) {
  const {
    request_id,
    amount,
    method,
    reference = '',
    expectedBalance,
    paymentReview,
    revision,
  } = body;
  const checking = body.action === 'check-payment';
  if (
    !sync.validPaymentRequestId(request_id) ||
    (!checking &&
      (body.confirm !== true ||
        typeof amount !== 'number' ||
        !exact(amount, access.digits) ||
        typeof reference !== 'string' ||
        reference.length > 80))
  )
    return res.sendStatus(400);
  const found = await new InvoiceRepository().listInvoices({ invoiceId: body.id, limit: 1 }, scope);
  if (!found.status) return res.sendStatus(503);
  const doc = found.data[0];
  if (!doc) return res.sendStatus(404);
  const sale = await linked(doc, access, scope);
  if (!sale) return res.sendStatus(409);
  const context = {
    ...scope,
    counterPayment: true,
    explicitRecovery: true,
    checkExistingOnly: checking,
  };
  let input;
  if (checking) {
    const entry = sale.invoice_payment_receipts?.find((r) => r.requestId === request_id);
    if (!entry || String(entry.register_id || '') !== register_id) return res.sendStatus(409);
    input = entry.input;
  } else {
    const offer = await proposal(doc, sale, access, scope, methods);
    if (
      !offer?.collectible ||
      !offer.methods.includes(method) ||
      expectedBalance !== doc.balance ||
      amount > doc.balance ||
      revision !== offer.revision ||
      paymentReview !== offer.paymentReview
    )
      return res.sendStatus(409);
    // A return or edit can race the register reservation. Recheck the exact
    // sale state as part of the existing single-document payment claim.
    context.paymentClaimFilter = Object.fromEntries(
      [
        'updated_date',
        'sale_process',
        'items_return',
        'items_return_total',
        'return_total',
        'deleted',
        'cancelled',
        'is_return',
        'is_training',
      ].map((key) => [key, { $eq: sale[key] ?? null }])
    );
    context.reviewedBalance = expectedBalance;
    context.reviewedIdentity = paymentReview;
    input = { amount, method, reference, payment_revision: revision };
  }
  let result;
  try {
    result = await sync.recordPayment(doc, { ...input, request_id, register_id }, context);
  } catch (error) {
    if (error.code === 'INVOICE_PAYMENT_PENDING') return res.sendStatus(503);
    throw error;
  }
  if (!result.status) return res.sendStatus(409);
  return res.json({ received: result.data.amount });
}
module.exports = { review, record, pendingIds, hasDocumentRows };
