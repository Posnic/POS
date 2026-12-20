'use strict';

const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { formats, layoutFor, normalize } = require('../helpers/receipt-design');
const { resolveReceiptDesign } = require('../helpers/resolve-receipt-design');

// Same branch settings as Classic's editor. Never send the entire branch or
// overwrite unrelated settings when applying a design.
const fields = [
  'receipt_designs', 'branch_name', 'printing_address', 'store_telephone', 'store_email',
  'website', 'print_type', 'print_width', 'print_logoimg', 'header_print', 'customer_print',
  'print_sale_notes', 'footer_print', 'footer_image_caption', 'footer_qr_url', 'footer_image',
  'receipt_barcode', 'print_url', 'bill_print_hsn', 'bill_print_total_qty', 'country',
  'table_options', 'logo', 'invoice_terms',
];

function snapshot(row) {
  const presentation = Object.fromEntries(fields.map(key => [key, row[key]]));
  const revision = createHash('sha256').update(JSON.stringify([row._id, presentation])).digest('hex');
  return { revision, presentation };
}

async function edit(db, scope, input) {
  const collection = db.collection('branches');
  const filter = { _id: new ObjectId(scope.branchId), license: new ObjectId(scope.licenseId) };
  const row = await collection.findOne(filter, {
    projection: Object.fromEntries(fields.map(key => [key, 1])),
  });
  if (!row || row.table_options) return { status: 403 };
  const current = snapshot(row);
  if (!input) return { data: current };
  if (input.revision !== current.revision) return { status: 409 };

  // Only these controls are editable here. Keep the server's block contents,
  // quote settings and branding. First use imports Classic's shared defaults.
  const design = row.receipt_designs || input.initial;
  if (!design?.layouts || (!row.receipt_designs && design.quoteFooter) ||
      typeof input.paper !== 'string' || !Object.hasOwn(formats, input.paper) ||
      typeof input.heading !== 'string' || input.heading.length > 60) return { status: 400 };
  let resolved;
  try {
    if (row.receipt_designs) {
      // Do not rewrite a saved image, extension property or QR while adjusting
      // typography. Only materialize the legacy 80 -> 112 and A4 -> A5 copies.
      resolved = { ...design, layouts: { ...design.layouts } };
      for (const format of Object.keys(formats)) {
        resolved.layouts[format] = { ...layoutFor(design, format) };
      }
    } else {
      resolved = await resolveReceiptDesign(design);
    }
  } catch {
    return { status: 400 };
  }
  for (const format of Object.keys(formats)) {
    const size = input.sizes?.[format];
    if (!Number.isFinite(size) || size < 8 || size > 18) return { status: 400 };
    resolved.layouts[format].fontSize = size;
  }
  resolved.defaultFormat = input.paper;
  resolved.customHeading = input.heading.trim();
  try {
    normalize(resolved);
  } catch {
    return { status: 400 };
  }
  const changes = {
    receipt_designs: resolved, print_type: formats[input.paper].height ? 'a4' : 'standard',
    updated_date: new Date(),
  };
  // Match the exact inputs again at write time, including a concurrent first save.
  for (const key of fields) filter[key] = row[key] === undefined ? { $exists: false } : { $eq: row[key] };
  const result = await collection.updateOne(filter, { $set: changes });
  if (!result.matchedCount) return { status: 409 };
  return { data: snapshot({ ...row, ...changes }) };
}

module.exports = { edit };
