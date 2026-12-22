'use strict';

// A missing code report never proposes, reserves or assigns an identifier.
function matches(question) {
  const text = question
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\bbar[ -]codes?\b/g, 'barcode')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/^(?:please |can you |could you |would you )+/, '')
    .replace(
      /^(?:(?:show|list|find|display|give|tell|check)(?: me)? |which |what |how many |are there |do (?:we|i) have )/,
      ''
    )
    .replace(/^(?:(?:all|any|my|the|active|our) )+/, '')
    .replace(/ (?:here|in this (?:shop|outlet)|at this outlet|right now|please)$/, '');
  return /^(?:missing barcodes?(?: report)?|(?:products?|items?|skus?) (?:(?:that |which )?(?:are |is )?missing|without|(?:that |which )?(?:have|has|with) no|(?:that |which )?(?:do not|don't|does not|doesn't) have) (?:a |any )?barcodes?)$/.test(
    text
  );
}

async function read(req, question, preferences) {
  const platform = require('./ask-posnic-platform.service');
  const c = await require('./mobile-inventory').access(req, false);
  if (
    !req.assistAccess.cloud ||
    !require('./ai-assist-operator').allowed(req.user, 'item', 'read') ||
    !platform.capabilityAllowed(preferences, 'insights', req.user) ||
    !req.user.branch_access?.some((b) => String(b.branch_id) === String(c.branchId)) ||
    c.branch.isActive === false ||
    ['inactive', 'deleted', 'suspended'].includes(c.branch.status)
  )
    throw Object.assign(Error('Current outlet inventory access required.'), { statusCode: 403 });
  if (!matches(question))
    return {
      intent: 'clarification',
      answer: 'I can list active products missing a barcode at this outlet. Show that list?',
    };
  const { codes, label } = require('../utils/item-barcodes');
  const demo = await require('./demo-data').filter(req.tenantContext);
  const cursor = req.db
    .collection('items')
    .find(
      {
        license: c.license,
        branch_id: c.branchId,
        ...require('./ask-posnic-catalog').activeCatalog(),
        ...demo,
        barcode_id: { $in: [null, /^\s*$/] },
      },
      {
        projection: {
          name: 1,
          itemid: 1,
          variant_value: 1,
          barcode_id: 1,
          barcodes: 1,
          branch_access: 1,
        },
      }
    )
    .sort({ _id: 1 });
  const rows = [];
  let total = 0,
    shared = 0,
    invalid = 0;
  for await (const item of cursor) {
    if (codes(item).length) continue;
    if (
      (item.barcodes != null && !Array.isArray(item.barcodes)) ||
      (item.branch_access != null && !Array.isArray(item.branch_access))
    ) {
      invalid++;
      continue;
    }
    const common =
      c.branch.catalogue_apply_all_branches === true ||
      item.branch_access?.some((b) => String(b?.branch_id) !== String(c.branchId));
    if (common) shared++;
    total++;
    if (rows.length < 500)
      rows.push([
        label(item),
        String(item.itemid ?? '').trim() || '—',
        common ? 'Shared' : 'Outlet',
      ]);
  }
  return {
    intent: 'missing_barcodes',
    answer:
      total +
      ' active ' +
      (total === 1 ? 'product has' : 'products have') +
      ' no primary or alternate barcode at this outlet.' +
      (invalid ? ' Check ' + invalid + ' incomplete records in Items.' : ''),
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      title: 'Missing barcodes',
      stats: [
        ['Missing', total],
        ['Outlet only', total - shared],
        ['Shared', shared],
      ],
      columns: ['Product', 'SKU', 'Catalogue'],
      rows,
      note:
        (total > rows.length ? 'Showing the first 500 matches. ' : '') +
        'Review shared products in Items. No barcodes were assigned.',
    },
  };
}

module.exports = {
  name: 'missingBarcodes',
  intent: 'missing_barcodes',
  category: 'Inventory',
  permission: 'catalogReportAllowed',
  description:
    'List active products with neither a primary nor alternate barcode in the current outlet. No assignments or past dates.',
  workspace: 'items',
  components: ['Answer', 'Metrics', 'Table'],
  currentOnly: true,
  matches,
  supports: matches,
  read,
};
