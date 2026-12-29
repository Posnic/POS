'use strict';

const { randomUUID } = require('node:crypto');
const ItemRepository = require('../repositories/item.repository');
const { activeCatalog } = require('./ask-posnic-catalog');
const {
  fail,
  outlet,
  priceRuleMessage,
  priceViolation,
  legacyCostGuard,
} = require('./ai-assist-catalog');

function reportErrors(errors) {
  if (!errors.length) return;
  const shown = errors.slice(0, 12);
  if (errors.length > shown.length)
    shown.push('Additional issues: ' + (errors.length - shown.length) + '.');
  fail(shown.join('\n'));
}

async function preview(req, db, rows, rowNumbers, options = {}) {
  const scope = outlet(req);
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches === true)
    fail('Review branch sharing in Items before changing prices at this outlet.');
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
        ...options,
        projection: {
          name: 1,
          itemid: 1,
          selling_price: 1,
          company_price: 1,
          cost_price: 1,
          purchase_price: 1,
          mrp_price: 1,
          branch_access: 1,
        },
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
    if (
      (item.branch_access || []).some(
        (b) => String(b.branch_id) !== String(req.tenantContext.branchId)
      )
    ) {
      errors.push(label + ' is shared across outlets. Review branch pricing in Items.');
      continue;
    }
    const violation = priceViolation(repository, item, 'selling_price', after);
    if (violation) {
      errors.push(label + ' selling price ' + priceRuleMessage(req, violation));
      continue;
    }
    changes.push({
      id: item._id,
      conditions: {
        ...legacyCostGuard(item),
        branch_access: item.branch_access ?? null,
        name: item.name,
      },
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

async function recheck(req, db, changes, rowNumbers, options) {
  const reviewed = await preview(
    req,
    db,
    changes.map((c) => ({ itemid: c.sku, selling_price: String(c.after) })),
    rowNumbers,
    options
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

// A standalone database cannot isolate a batch. On conflict, undo confirmed
// margin writes in reverse order only while their item versions still match.
// Keep the original history and append reversals for an auditable timeline.
async function reverseMargin(req, items, repo, writes, skipped, historyMissing, unverified) {
  const restored = [];
  for (const { change, guard, writtenAt, revision } of writes.reverse()) {
    const label = change.sku || change.name || String(change.id);
    if (!(writtenAt instanceof Date)) {
      unverified.push(label);
      continue;
    }
    const original = Number(change.before);
    if (!Number.isFinite(original) || Math.round(original * 100) / 100 !== original) {
      unverified.push(label);
      continue;
    }
    let result;
    try {
      result = await items.quickPatch(
        change.id,
        {
          selling_price: original,
          ...(change.receipt ? { cost_receipt_id: guard.cost_receipt_id } : {}),
        },
        req.tenantContext,
        {
          ...guard,
          ...(change.receipt ? { cost_receipt_id: change.receipt } : {}),
          selling_price: change.after,
          updated_date: writtenAt,
          selling_price_revision: revision,
        },
        undefined,
        randomUUID()
      );
    } catch {
      unverified.push(label);
      continue;
    }
    if (!result?.status) {
      unverified.push(label);
      continue;
    }
    restored.push(label);
    try {
      await repo.logItemChanges(
        { _id: change.id, name: change.name, branch_id: guard.branch_id },
        { selling_price: change.after },
        { selling_price: original },
        { userName: req.user.username, userId: req.user._id },
        'Bulk reversal'
      );
    } catch {
      if (!historyMissing.includes(label)) historyMissing.push(label);
    }
  }
  return {
    saved: unverified.length ? null : 0,
    unchanged: 0,
    skipped,
    historyMissing,
    restored,
    unverified,
  };
}

async function apply(req, db, changes, detailed = false, session, compensate = false) {
  const scope = outlet(req),
    items = new (require('./item.service'))(),
    repo = new ItemRepository(),
    skipped = [],
    historyMissing = [];
  let saved = 0,
    unchanged = 0;
  const writes = [],
    unverified = [];
  async function stop(index) {
    for (const line of changes.slice(index)) skipped.push(line.sku || line.name || String(line.id));
    return reverseMargin(req, items, repo, writes, skipped, historyMissing, unverified);
  }
  for (const [index, change] of changes.entries()) {
    if (change.before !== null && Number(change.before) === change.after) {
      unchanged++;
      continue;
    }
    // Keep the price and its cost/MRP checks valid even during another till's edit.
    const guard = {
      ...change.conditions,
      ...scope,
      ...activeCatalog(),
      itemid: change.sku,
      selling_price: change.before,
      company_price: change.cost,
      mrp_price: change.mrp,
    };
    const revision = !session && compensate ? randomUUID() : undefined;
    let result;
    try {
      result = await items.quickPatch(
        change.id,
        {
          selling_price: change.after,
          ...(change.receipt ? { cost_receipt_id: change.receipt } : {}),
        },
        req.tenantContext,
        guard,
        session,
        revision
      );
    } catch (error) {
      if (session || !compensate) throw error;
      result = { status: false, unconfirmed: true };
    }
    if (!result.status) {
      if (!session && compensate) {
        if (result.unconfirmed) {
          // A lost reply may conceal a successful write. It is neither a
          // confirmed skip nor a safe candidate for a blind compensating write.
          const label = change.sku || change.name || String(change.id);
          unverified.push(label);
          historyMissing.push(label);
          return stop(index + 1);
        }
        return stop(index);
      }
      if (session)
        fail(
          'The catalog changed during approval. No prices were saved. Review the latest prices again.',
          409
        );
      skipped.push(change.sku || change.name || String(change.id));
      continue;
    }
    saved++;
    if (!session && compensate)
      writes.push({ change, guard, writtenAt: result.writtenAt, revision });
    try {
      await repo.logItemChanges(
        { _id: change.id, name: change.name, branch_id: scope.branch_id },
        { selling_price: change.before },
        { selling_price: change.after },
        { userName: req.user.username, userId: req.user._id },
        'Bulk',
        session
      );
    } catch (error) {
      if (session) throw error;
      historyMissing.push(change.sku || change.name || String(change.id));
      if (compensate) return stop(index + 1);
    }
    if (result.reconciled && compensate && !session) return stop(index + 1);
  }
  if (detailed) return { saved, unchanged, skipped, historyMissing };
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

function withPriceTransaction(db, write) {
  return require('../utils/write-stock-movement')((options) => {
    if (!options.session && db.client.topology?.description?.type !== 'Single')
      fail('Waiting for the database to reconnect. Try the approval again.', 503);
    return write(options);
  });
}

module.exports = { preview, recheck, apply, withPriceTransaction };
