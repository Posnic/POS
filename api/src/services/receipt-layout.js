'use strict';

const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { formats, layoutFor, normalize, insertable, blockProperties, fieldAvailable } = require('../helpers/receipt-design');
const { resolveReceiptDesign } = require('../helpers/resolve-receipt-design');

// Same branch settings as Classic's editor. Never send the entire branch or
// overwrite unrelated settings when applying a design.
const fields = [
  'receipt_designs', 'branch_name', 'printing_address', 'store_telephone', 'store_email',
  'website', 'print_type', 'print_width', 'print_logoimg', 'header_print', 'customer_print',
  'print_sale_notes', 'footer_print', 'footer_image_caption', 'footer_qr_url', 'footer_image',
  'receipt_barcode', 'print_url', 'bill_print_hsn', 'bill_print_total_qty', 'country',
  'table_options', 'logo', 'invoice_terms', 'branch_fssai_number',
];

function snapshot(row) {
  const presentation = Object.fromEntries(fields.map(key => [key, row[key]]));
  const revision = createHash('sha256').update(JSON.stringify([row._id, presentation])).digest('hex');
  return { revision, presentation };
}

function applyBlocks(layout, edits, branch) {
  if (!Array.isArray(edits) || edits.length > 40) return false;
  const existing = new Map(layout.blocks.map(block => [block.id, block]));
  const next = [];
  for (const patch of edits) {
    if (typeof patch?.id !== 'string' || typeof patch.type !== 'string') return false;
    const { id, type, field } = patch;
    const previous = existing.get(id);
    if (previous ? previous.type !== type : !insertable.includes(type)) return false;
    if (type === 'field' && typeof field !== 'string') return false;
    if (type === 'field' && (previous ? field !== previous.field : !fieldAvailable(field, branch))) return false;
    const block = previous ? { ...previous } : { id, type, ...(type === 'field' ? { field } : {}) };
    for (const key of blockProperties(type)) {
      if (!Object.hasOwn(patch, key)) continue;
      const value = patch[key];
      if (key === 'fontSize' && value === null) delete block.fontSize;
      else {
        if (['width', 'thickness', 'fontSize'].includes(key)) {
          if (!Number.isFinite(value)) return false;
          if (key === 'width' && (value < 15 || value > 100)) return false;
        } else if (['bold', 'showRowNumbers', 'showUnit', 'showPaymentMethod'].includes(key)) {
          if (typeof value !== 'boolean') return false;
        } else if (typeof value !== 'string') return false;
        if (key === 'align' && !['left', 'center', 'right'].includes(value)) return false;
        block[key] = value;
      }
    }
    next.push(block);
  }
  // A hidden restaurant field must survive a retail layout edit.
  for (const block of existing.values()) {
    if (block.type !== 'field' || fieldAvailable(block.field, branch)) continue;
    if (!next.some(item => item.id === block.id && JSON.stringify(item) === JSON.stringify(block))) return false;
  }
  layout.blocks = next;
  return true;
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

  // Keep quote settings and branding. First use imports Classic's shared defaults.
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
  if (input.blocks !== undefined) {
    if (!input.blocks || typeof input.blocks !== 'object' || Array.isArray(input.blocks)) return { status: 400 };
    for (const [paper, edits] of Object.entries(input.blocks)) {
      if (!Object.hasOwn(formats, paper) || !applyBlocks(resolved.layouts[paper], edits, row))
        return { status: 400 };
    }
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
