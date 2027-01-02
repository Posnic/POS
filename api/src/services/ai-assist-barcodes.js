'use strict';

const batch = require('./item-barcode-batch');
function parse(text) {
  if (!/\b(?:bar\s*codes|products|items|skus|every)\b/i.test(text)) return null;
  if (
    /^(?:(?:please|can you|could you|would you)\s+)*(?:generate|create|assign|add|make)\s+(?:new\s+)?(?:internal\s+)?(?:missing\s+bar\s*codes?|bar\s*codes?\s+(?:for|to)\s+(?:(?:all|the|any)\s+)*(?:products|items|skus)\s+(?:without(?:\s+(?:one|them|(?:a )?bar\s*codes?))?|missing\s+bar\s*codes?|(?:that |which )?(?:do not|don't) have (?:one|(?:a )?barcodes?)))[.!?]?$/i.test(
      text.trim()
    )
  )
    return { kind: 'barcodes' };
  return null;
}

async function review(req, db, op, options = {}) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const plan = await batch.prepare(db, req.tenantContext, outlet(req), options);
  if (plan.error) fail(plan.error, 409);
  return plan;
}

function preview(op, plan) {
  const { changes, branch, shared } = plan;
  const note = shared
    ? ' ' +
      shared +
      (shared === 1 ? ' shared product' : ' shared products') +
      ' excluded. Review them in Items.'
    : '';
  if (!changes.length)
    return { answer: 'No outlet-only products need barcodes at ' + branch + '.' + note };
  return {
    answer:
      'Assign internal Code 128 barcodes to ' +
      changes.length +
      (changes.length === 1 ? ' product' : ' products') +
      ' at ' +
      branch +
      '? Existing codes will stay unchanged.' +
      note,
    presentation: {
      version: 1,
      title: 'Proposed barcodes',
      layout: 'visitHistory',
      barcodeColumn: 2,
      paginate: true,
      columns: ['Product', 'SKU', 'Barcode'],
      rows: changes.map((c) => [c.name, c.sku, c.code]),
    },
  };
}

function confirm(req, db, filter, row) {
  return require('./ai-assist-item-batch')(req, db, filter, row, {
    review,
    assign: batch.assign,
    verify: batch.verify,
    summary: ({ saved }, plan) =>
      'Assigned ' +
      saved +
      (saved === 1 ? ' internal barcode' : ' internal barcodes') +
      ' at ' +
      plan.branch +
      '.',
  });
}
module.exports = { parse, review, preview, confirm };
