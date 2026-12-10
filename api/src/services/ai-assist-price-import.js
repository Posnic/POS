'use strict';

const ItemRepository = require('../repositories/item.repository');
const { activeCatalog } = require('./ask-posnic-catalog');
const { fail, outlet } = require('./ai-assist-catalog');

function reportErrors(errors) {
  if (!errors.length) return;
  const shown = errors.slice(0, 12);
  if (errors.length > shown.length)
    shown.push('Additional issues: ' + (errors.length - shown.length) + '.');
  fail(shown.join('\n'));
}

async function preview(req, db, rows, rowNumbers) {
  const firstRow = new Map(),
    errors = [];
  for (const [i, row] of rows.entries()) {
    const number = rowNumbers?.[i] ?? i + 2;
    if (!row.itemid || row.itemid.length > 200)
      errors.push('Row ' + number + ' needs an exact SKU.');
    else if (firstRow.has(row.itemid))
      errors.push(
        'Rows ' +
          firstRow.get(row.itemid) +
          ' and ' +
          number +
          ' repeat SKU ' +
          row.itemid +
          '. Keep one price for this SKU.'
      );
    else firstRow.set(row.itemid, number);
    if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(row.selling_price))
      errors.push('Row ' + number + ' needs a non-negative price with up to two decimals.');
  }
  reportErrors(errors);
  const items = await db
    .collection('items')
    .find(
      { ...outlet(req), ...activeCatalog(), itemid: { $in: [...firstRow.keys()] } },
      {
        projection: { name: 1, itemid: 1, selling_price: 1, company_price: 1, mrp_price: 1 },
      }
    )
    .toArray();
  const bySku = new Map();
  for (const item of items) {
    bySku.set(item.itemid, bySku.has(item.itemid) ? null : item);
  }
  const repository = new ItemRepository();
  const changes = [];
  for (const row of rows) {
    const item = bySku.get(row.itemid),
      after = Number(row.selling_price);
    const label = 'Row ' + firstRow.get(row.itemid) + ' · SKU ' + row.itemid;
    if (!item) {
      errors.push(
        label +
          (item === null
            ? ' matches multiple active items. Resolve the duplicate before importing.'
            : ' was not found at this outlet.')
      );
      continue;
    }
    const violation = repository._priceRuleViolation(item, 'selling_price', after);
    if (violation) {
      errors.push(
        label +
          ' selling price ' +
          (violation.rule === 'exceeds_mrp' ? 'exceeds MRP' : 'is below cost') +
          ' (' +
          violation.limit +
          ').'
      );
      continue;
    }
    changes.push({
      id: item._id,
      sku: item.itemid,
      name: item.name,
      before: item.selling_price ?? null,
      cost: item.company_price ?? null,
      mrp: item.mrp_price ?? null,
      after,
    });
  }
  reportErrors(errors);
  return changes;
}

async function recheck(req, db, changes, rowNumbers) {
  const reviewed = await preview(
    req,
    db,
    changes.map((c) => ({ itemid: c.sku, selling_price: String(c.after) })),
    rowNumbers
  );
  const errors = [];
  for (const [i, current] of reviewed.entries()) {
    const previous = changes[i];
    if (JSON.stringify(current) === JSON.stringify(previous)) continue;
    const detail =
      current.before !== previous.before
        ? 'selling price changed from ' +
          (previous.before ?? 'unset') +
          ' to ' +
          (current.before ?? 'unset')
        : 'catalog details changed';
    errors.push('Row ' + (rowNumbers?.[i] ?? i + 2) + ' · SKU ' + current.sku + ' ' + detail + '.');
  }
  reportErrors(errors);
}

async function apply(req, db, changes) {
  const scope = outlet(req),
    items = new (require('./item.service'))(),
    repo = new ItemRepository(),
    skipped = [],
    historyMissing = [];
  let saved = 0,
    unchanged = 0;
  for (const change of changes) {
    if (change.before !== null && Number(change.before) === change.after) {
      unchanged++;
      continue;
    }
    // Keep the price and its cost/MRP checks valid even during another till's edit.
    const guard = {
      ...scope,
      ...activeCatalog(),
      itemid: change.sku,
      selling_price: change.before,
      company_price: change.cost,
      mrp_price: change.mrp,
    };
    const result = await items.quickPatch(
      change.id,
      { selling_price: change.after },
      req.tenantContext,
      guard
    );
    if (!result.status) {
      skipped.push(change.sku);
      continue;
    }
    saved++;
    try {
      await repo.logItemChanges(
        { _id: change.id, name: change.name, branch_id: scope.branch_id },
        { selling_price: change.before },
        { selling_price: change.after },
        { userName: req.user.username, userId: req.user._id },
        'Bulk'
      );
    } catch {
      historyMissing.push(change.sku);
    }
  }
  return (
    'Selling prices updated: ' +
    saved +
    '. Already at requested price: ' +
    unchanged +
    '.' +
    (skipped.length ? ' Changed during import; review again: ' + skipped.join(', ') + '.' : '') +
    (historyMissing.length
      ? ' Price history could not be recorded for: ' + historyMissing.join(', ') + '.'
      : '')
  );
}

module.exports = { preview, recheck, apply };
