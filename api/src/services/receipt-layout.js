'use strict';

const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { formats, layoutFor, normalize, image, insertable, required, resetBlock, blockProperties, fieldAvailable } = require('../helpers/receipt-design');
const { resolveReceiptDesign, populateQr } = require('../helpers/resolve-receipt-design');

// Same branch settings as Classic's editor. Never send the entire branch or
// overwrite unrelated settings when applying a design.
const fields = [
  'receipt_designs', 'printall', 'branch_name', 'printing_address', 'store_telephone', 'store_email',
  'website', 'print_type', 'print_width', 'print_logoimg', 'header_print', 'customer_print',
  'print_sale_notes', 'footer_print', 'footer_image_caption', 'footer_qr_url', 'footer_image',
  'receipt_barcode', 'print_url', 'bill_print_hsn', 'bill_print_total_qty', 'country',
  'table_options', 'logo', 'invoice_terms', 'branch_fssai_number', 'branch_gstin_number',
  'branch_country', 'module_tax_enable', 'indian_gst', 'gst',
];

function snapshot(row) {
  const presentation = Object.fromEntries(fields.map(key => [key, row[key]]));
  const revision = createHash('sha256').update(JSON.stringify([row._id, presentation])).digest('hex');
  // Only send the first bundled QR for the editor sample. The checkout
  // assigns the actual verse and image when it records the sale.
  return { revision, presentation, canEditFoodLicence: fieldAvailable('fssai', row), autoPrint: [true, 'true'].includes(row.printall), sampleQuoteQr: require('../data/thirukkural/qr.json')[0] };
}

// Classic WebP layouts remain readable. Both editors re-encode new files
// as PNG or JPEG before sending, without their original names or metadata.
function uploadedImage(src) {
  if (!image(src)) return false;
  const [prefix, encoded] = src.split(',');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 24) return false;
  if (prefix === 'data:image/png;base64')
    return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.subarray(-8).equals(Buffer.from('49454e44ae426082', 'hex'));
  return prefix === 'data:image/jpeg;base64' && bytes[0] === 255 && bytes[1] === 216 &&
    bytes[2] === 255 && bytes.at(-2) === 255 && bytes.at(-1) === 217;
}

function applyBlocks(layout, edits, branch, qrChanges) {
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
    if (patch.reset !== undefined && (patch.reset !== true || !previous || !required.includes(type))) return false;
    const block = patch.reset ? resetBlock(previous, branch) :
      previous ? { ...previous } : { id, type, ...(type === 'field' ? { field } : {}) };
    if (type === 'qr' && (!previous || Object.hasOwn(patch, 'qrContent'))) {
      if (typeof patch.qrContent !== 'string' || patch.qrContent.length !== patch.contentLength)
        return false;
      block.text = patch.qrContent;
      delete block.src;
      qrChanges.push(block);
    }
    if (type === 'image' && (!previous || Object.hasOwn(patch, 'src')) && !uploadedImage(patch.src))
      return false;
    for (const key of blockProperties(type)) {
      if (type === 'qr' && key === 'text') continue;
      if (!Object.hasOwn(patch, key)) continue;
      const value = patch[key];
      if (key === 'fontSize' && value === null) delete block.fontSize;
      else {
        if (['fssaiText', 'fssaiInHeader'].includes(key) && !fieldAvailable('fssai', branch)) return false;
        if (key === 'hsn' && !fieldAvailable('hsn', branch)) return false;
        if (['width', 'thickness', 'fontSize', 'nameMaxChars'].includes(key)) {
          if (!Number.isFinite(value)) return false;
          if (key === 'width' && (value < 15 || value > 100)) return false;
        } else if (key.startsWith('show') || ['bold', 'fssaiInHeader', 'hsn'].includes(key)) {
          if (typeof value !== 'boolean') return false;
        } else if (typeof value !== 'string') return false;
        if (key === 'align' && !['left', 'center', 'right'].includes(value)) return false;
        if (key === 'taxDisplay' && !['breakdown', 'total', 'hidden'].includes(value)) return false;
        if (typeof value === 'string' && (key.endsWith('Text') || key === 'rowNumberLabel') && !value.trim())
          delete block[key];
        else block[key] = value;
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

  const changes = { updated_date: new Date() };
  if (input.autoPrint !== undefined) {
    if (typeof input.autoPrint !== 'boolean') return { status: 400 };
    changes.printall = input.autoPrint;
  }
  if (input.foodLicence !== undefined) {
    if (!fieldAvailable('fssai', row)) return { status: 403 };
    if (typeof input.foodLicence !== 'string' || input.foodLicence.length > 20 ||
        /[<>\r\n]/.test(input.foodLicence)) return { status: 400 };
    changes.branch_fssai_number = input.foodLicence.trim();
  }
  // A print preference alone must never import a default design or change the paper.
  if (input.autoPrintOnly === true || input.optionsOnly === true) {
    if (input.paper !== undefined || (changes.printall === undefined &&
        changes.branch_fssai_number === undefined)) return { status: 400 };
    return commit();
  }

  // Preserve omitted quote settings and branding. First use imports Classic's shared defaults.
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
  const qrChanges = [];
  if (input.blocks !== undefined) {
    if (!input.blocks || typeof input.blocks !== 'object' || Array.isArray(input.blocks)) return { status: 400 };
    for (const [paper, edits] of Object.entries(input.blocks)) {
      if (!Object.hasOwn(formats, paper) || !applyBlocks(resolved.layouts[paper], edits, row, qrChanges))
        return { status: 400 };
    }
  }
  if (input.showBranding !== undefined) {
    if (typeof input.showBranding !== 'boolean') return { status: 400 };
    resolved.showBranding = input.showBranding;
  }
  if (input.brandingText !== undefined) {
    if (typeof input.brandingText !== 'string' || input.brandingText.length > 200) return { status: 400 };
    resolved.brandingText = input.brandingText.trim();
  }
  resolved.defaultFormat = input.paper;
  resolved.customHeading = input.heading.trim();
  try {
    if (input.quoteFooter !== undefined) {
      if (!input.quoteFooter || Array.isArray(input.quoteFooter)) return { status: 400 };
      resolved.quoteFooter = normalize({ ...resolved, quoteFooter: input.quoteFooter }).quoteFooter;
    } else normalize(resolved);
    if (qrChanges.length) {
      await populateQr(qrChanges);
      // Include the generated PNGs in the shared aggregate image limit.
      normalize(resolved);
    }
  } catch {
    return { status: 400 };
  }
  changes.receipt_designs = resolved;
  changes.print_type = formats[input.paper].height ? 'a4' : 'standard';
  return commit();

  async function commit() {
    // Match the exact inputs again at write time, including a concurrent first save.
    for (const key of fields) filter[key] = row[key] === undefined ? { $exists: false } : { $eq: row[key] };
    const result = await collection.updateOne(filter, { $set: changes });
    if (!result.matchedCount) return { status: 409 };
    return { data: snapshot({ ...row, ...changes }) };
  }
}

module.exports = { edit };
