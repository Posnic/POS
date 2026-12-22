'use strict';

const { activeCatalog } = require('./ask-posnic-catalog');
const { policy } = require('../utils/currency');
const ItemRepository = require('../repositories/item.repository');
const margin = require('./ai-assist-margin-review');
const netPrice = require('./ai-assist-net-price');
const batch = require('./ai-assist-category-prices');

function parse(text) {
  const match =
    /^(?:(?:please|could you|can you|would you)\s+)*(?:adjust|raise|set|increase|update|change)\s+(?:the |our |my )?(?:all )?(?:(?:product|item|selling|retail) )?prices(?: for all (?:items|products))?\s+(?:for|to|so as to)(?: (?:maintain|reach|achieve|keep|ensure|hit|get))?(?: a| at least a| a minimum of)?\s+(\d{1,2}(?:\.\d{1,2})?)\s*(?:%|percent)(?: gross)?(?: profit)? margin[.?!]?$/i.exec(
      text
    );
  if (!match) return null;
  return { kind: 'margin_prices', bps: Math.round(Number(match[1]) * 100) };
}

async function follow(req, text) {
  if (
    !req.body.conversation_id ||
    !/^(?:please )?(?:apply|use|prepare|make) (?:these|those|the suggested|the recommended)(?: price changes| prices| increases| changes| recommendations)[.!?]?$/i.test(
      text.trim()
    )
  )
    return null;
  const prior = await require('./ask-posnic-platform.service').previousAnswer(
    req,
    req.body.conversation_id
  );
  if (
    prior?.intent !== margin.intent ||
    prior.catalog_branch !== String(req.tenantContext.branchId)
  )
    return null;
  const view = prior.presentation;
  if (
    !Array.isArray(view?.rows) ||
    !Array.isArray(view.itemIds) ||
    view.rows.length !== view.itemIds.length
  )
    return null;
  // Bind follow-ups to visible recommendations. Never include hidden CSV rows or new items.
  const selected = view.rows.flatMap((row, i) =>
    row[7] === 'Review increase' ? [{ id: view.itemIds[i], row }] : []
  );
  return { kind: 'margin_prices', bps: prior.bps, selected };
}

async function review(req, db, op, options = {}) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  if (!Number.isInteger(op.bps) || op.bps < 1 || op.bps > 9999)
    fail('Choose a margin between 0.01% and 99.99%.');
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches)
    fail('Review outlet sharing in Items before changing prices.');
  const { currencyCode: currency, currencyDigits: digits } = policy(branch);
  if (!currency || digits > 2) fail('Review currency precision in Edit prices.');
  const demo = await require('./demo-data').filter(req.tenantContext);
  const fields = [
    'branch_id',
    'branch_access',
    'name',
    'cost_price',
    'purchase_price',
    'open_price',
    ...netPrice.fields,
    'selling_price_hold_until',
  ];
  const projection = Object.fromEntries(
    [...fields, 'sku', 'itemid', 'selling_price', 'company_price', 'mrp_price'].map((k) => [k, 1])
  );
  const table = await netPrice.taxTable(db, req.tenantContext, options);
  const selected = op.selected && new Map(op.selected.map((x) => [x.id, x.row]));
  const { ObjectId } = require('mongodb');
  const filter = selected
    ? { _id: { $in: [...selected.keys()].map((id) => new ObjectId(id)) } }
    : {};
  const cursor = db
    .collection('items')
    .find({ ...scope, ...demo, ...activeCatalog(), ...filter }, { ...options, projection })
    .sort({ _id: 1 })
    .maxTimeMS(15000);
  const repo = new ItemRepository();
  const changes = [],
    issues = new Map();
  let atTarget = 0;
  for await (const item of cursor) {
    const line = margin.evaluate(item, digits, op.bps, currency, table);
    if (selected && JSON.stringify(line?.row) !== JSON.stringify(selected.get(String(item._id))))
      fail('The suggested prices changed. Run the margin review again.', 409);
    if (!line) {
      atTarget++;
      continue;
    }
    const after = Number(line.row[5]);
    const reason =
      line.row[5] === '-'
        ? line.row[7]
        : after > 99999999.99 || repo._priceRuleViolation(item, 'selling_price', after)
          ? 'Price outside limits'
          : null;
    if (reason) {
      issues.set(reason, (issues.get(reason) || 0) + 1);
      continue;
    }
    if (changes.length >= 500)
      fail('More than 500 prices need changes. Use Edit prices to review smaller groups.');
    changes.push({
      id: item._id,
      sku: item.itemid ?? null,
      name: line.row[0],
      before: item.selling_price,
      after,
      cost: item.company_price ?? null,
      mrp: item.mrp_price ?? null,
      unitCost: line.row[2],
      taxLabel: line.taxLabel,
      net: line.net,
      conditions: { ...Object.fromEntries(fields.map((k) => [k, item[k] ?? null])), ...demo },
    });
  }
  if (selected && changes.length !== selected.size)
    fail('Some suggested prices are no longer eligible. Run the margin review again.', 409);
  return {
    branch: branch.branch_name || 'Current outlet',
    currency,
    digits,
    category: op.bps / 100 + '% gross margin',
    changes,
    atTarget,
    issues: [...issues],
  };
}

function preview(op, plan) {
  const { currency, digits, category, branch, changes, atTarget, issues } = plan;
  const count = changes.length;
  const showTax = changes.some((c) => c.taxLabel !== '0%');
  const excluded = issues.map(([reason, n]) => reason + ' (' + n + ')').join(', ');
  return {
    answer:
      (count
        ? 'Review ' + count + ' selling price increase' + (count === 1 ? '' : 's')
        : 'No eligible increases') +
      ' for a minimum ' +
      category +
      ' at ' +
      branch +
      '.' +
      (atTarget
        ? ' ' +
          atTarget +
          (atTarget === 1 ? ' product already meets' : ' products already meet') +
          ' the target.'
        : '') +
      (excluded ? ' Excluded from changes: ' + excluded + '.' : ''),
    presentation: {
      version: 1,
      title: category + ' · ' + currency,
      layout: 'visitHistory',
      paginate: true,
      columns: [
        'Product',
        'SKU',
        'Current',
        'Proposed',
        'Cost',
        ...(showTax ? ['Sales tax', 'Proposed net'] : []),
      ],
      rows: changes.map((c) => [
        c.name,
        c.sku || '—',
        Number(c.before).toFixed(digits),
        c.after.toFixed(digits),
        c.unitCost,
        ...(showTax ? [c.taxLabel, c.net] : []),
      ]),
      note: 'Approval raises every listed price, including rows hidden by search. The target uses the net selling price for one unit after included tax and before discounts.',
    },
  };
}
module.exports = {
  parse,
  follow,
  review,
  preview,
  confirm: (req, db, filter, row) => batch.confirm(req, db, filter, row, review),
};
