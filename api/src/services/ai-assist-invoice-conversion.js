'use strict';

const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');

// Bind the full source, including line identities and customer, even when
// an import keeps the previous timestamp and the same financial totals.
function sourceDigest(source) {
  return createHash('sha256').update(JSON.stringify(source)).digest('hex');
}

function lineRows(lines) {
  return lines.map((line) => [
    String(line.item_name || line.description || ''),
    Number(line.qty),
    Number(line.unit_price),
  ]);
}

function review(req, kind, source, document) {
  const lines = kind === 'order' ? document.lines : document.items;
  if (!Array.isArray(lines) || !lines.length)
    throw Object.assign(new Error('The source has no lines to invoice.'), { statusCode: 409 });
  return {
    kind,
    source_id: String(source._id),
    branch_id: String(req.tenantContext.branchId),
    number: String(kind === 'order' ? source.sales_id : source.quote_id),
    total: Number(document.total),
    tax: Number(document.tax_total || 0),
    rows: lineRows(lines),
  };
}

// Sign the displayed fields in a fixed order. Large baskets stay out of the token.
function digest(view) {
  const { kind, source_id, branch_id, number, total, tax, rows } = view || {};
  return createHash('sha256')
    .update(JSON.stringify([kind, source_id, branch_id, number, total, tax, rows]))
    .digest('hex');
}

async function verified(req, data) {
  const view = req.assistConversion;
  if (!view) return data;
  const { branchId, licenseId } = req.tenantContext;
  const wall = { branch_id: branchId, license: licenseId };
  const order = view.kind === 'order';
  const invoice = await req.db.collection('invoices').findOne(
    {
      ...wall,
      _id: new ObjectId(data.id),
      [order ? 'sale_id' : 'source_quote_id']: {
        $in: [view.source_id, new ObjectId(view.source_id)],
      },
    },
    { projection: { invoice_id: 1, status: 1, total: 1, tax_total: 1, items: 1 } }
  );
  const linked = await req.db.collection(order ? 'sales' : 'quotes').findOne(
    {
      ...wall,
      _id: new ObjectId(view.source_id),
      [order ? 'source_invoice_id' : 'invoice_id']: {
        $in: [String(data.id), new ObjectId(data.id)],
      },
    },
    { projection: { _id: 1 } }
  );
  if (
    !linked ||
    !invoice?.invoice_id ||
    invoice.status === 'cancelled' ||
    invoice.total !== view.total ||
    invoice.tax_total !== view.tax ||
    !Array.isArray(invoice.items) ||
    digest({ ...view, rows: lineRows(invoice.items) }) !== digest(view)
  )
    throw Object.assign(new Error('Check the linked invoice in Invoices before continuing.'), {
      statusCode: 409,
    });
  return {
    ...data,
    invoice_id: invoice.invoice_id,
    conversion_receipt: {
      kind: view.kind,
      branch_id: view.branch_id,
      source_id: view.source_id,
      id: String(invoice._id),
      total: invoice.total,
      tax: invoice.tax_total,
      status: invoice.status,
    },
  };
}

module.exports = { review, digest, sourceDigest, verified };
