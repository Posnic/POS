'use strict';

const batch = require('./item-category-batch');

function parse(text) {
  if (
    /^(?:(?:please|can you|could you|would you|automatically|auto)\s+)*(?:categori[sz]e|classify|assign categories to|sort)\s+(?:(?:all|the|my|our)\s+)*(?:uncategori[sz]ed (?:products|items)|(?:products|items) (?:without (?:a category|categories)|missing categories|with no category))(?: automatically)?[.!?]?$/i.test(
      text.trim()
    )
  )
    return { kind: 'categorise' };
  return null;
}

async function review(req, db, op, options = {}) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const plan = await batch.prepare(db, req.tenantContext, outlet(req), options);
  if (plan.error) fail(plan.error, 409);
  return plan;
}

function preview(op, { branch, changes, manual }) {
  if (!changes.length && !manual.length)
    return { answer: 'All active products at ' + branch + ' already have a category.' };
  const count = changes.length;
  const all = [...changes, ...manual];
  const suffix = manual.length
    ? ' Review ' + manual.length + ' separately in Items. These will stay unchanged.'
    : '';
  return {
    answer:
      (count
        ? 'Assign categories to ' +
          count +
          (count === 1 ? ' product' : ' products') +
          ' at ' +
          branch +
          '?'
        : 'No clear category matches at ' + branch + '.') + suffix,
    assignmentCount: count,
    presentation: {
      version: 1,
      title: 'Category review',
      proposedCount: count,
      layout: 'visitHistory',
      paginate: true,
      columns: ['Product', 'SKU', 'Category', 'Reason'],
      itemIds: all.map((c) => String(c.id)),
      rows: all.map((c) => [c.name, c.sku, c.category || 'No change', c.reason]),
    },
  };
}

function confirm(req, db, filter, row) {
  return require('./ai-assist-item-batch')(req, db, filter, row, {
    review,
    assign: batch.assign,
    verify: batch.verify,
    summary: ({ saved }, plan) =>
      'Categorised ' +
      saved +
      (saved === 1 ? ' product' : ' products') +
      ' at ' +
      plan.branch +
      '.' +
      (plan.manual.length ? ' Left ' + plan.manual.length + ' unchanged for review.' : ''),
  });
}
module.exports = { parse, review, preview, confirm };
