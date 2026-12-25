'use strict';

const { ObjectId } = require('mongodb');
const { branchScope, withWriteLock } = require('../utils/item-barcodes');
const { plan, exportRow, indexItems, prices } = require('../utils/linked-variants');
const StockLogs = require('../repositories/stock-log.repository');

const fields = [
  'name',
  'branch_id',
  'branch_access',
  'itemid',
  'barcode_id',
  'barcodes',
  ...prices,
  'available_quantity',
  'track_inventory',
  'variant_group_id',
  'variant_parent_name',
  'variant_axis',
  'variant_value',
  'variant_attributes',
  'date',
  'updated_date',
];
const projection = Object.fromEntries(fields.map((k) => [k, 1]));
const key = (sku) =>
  String(sku ?? '')
    .trim()
    .normalize('NFC')
    .toLowerCase();

function exportItems(items, itemId) {
  const { skus, families } = indexItems(items);
  const selected = itemId && items.find((i) => String(i._id) === itemId);
  if (itemId && !selected) throw new Error('Open this item again in its own branch.');
  if (selected && !selected.variant_group_id) {
    return {
      rows: [
        {
          action: 'link',
          item_id: itemId,
          sku: selected.itemid,
          group_sku: selected.itemid,
          product: selected.name,
          attributes: [],
        },
      ],
    };
  }
  const rows = [];
  for (const members of families.values()) {
    if (selected && !members.includes(selected)) continue;
    const anchor = selected || members.find((i) => key(i.itemid) && skus.get(key(i.itemid)) === i);
    if (!anchor) throw new Error('Resolve duplicate or missing SKUs before exporting variants.');
    for (const member of members) rows.push(exportRow(member, anchor));
  }
  return { rows };
}

function preview(op) {
  const { row, sku, product, value, kind, existing, patch } = op;
  const changes = Object.keys(patch)
    .filter((k) => [...prices, 'barcode_id', 'available_quantity'].includes(k))
    .map((field) => ({ field, before: existing?.[field] ?? '', after: patch[field] }));
  return { row, sku, product, value, kind, changes };
}

async function applyRow(repo, collection, filter, context, branch, op, groupId) {
  const { existing, kind, patch } = op;
  const now = new Date();
  if (kind === 'insert') {
    const saved = await repo._upsertItem({ ...patch, variant_group_id: groupId }, '', context);
    if (saved?.status !== true) throw new Error(saved?.message || 'Item creation failed');
    return;
  }
  // Only write the fields explicitly changed. Compare against the same item
  // and branch snapshot used in preview, including concurrent stock changes.
  const expected = Object.fromEntries(
    fields.map((k) => [k, existing[k] === undefined ? { $exists: false } : { $eq: existing[k] }])
  );
  const update = {
    ...patch,
    updated_date: now,
    updated_by: context.loggedUserName,
    updated_by_id: context.loggedUserId,
  };
  if (kind === 'link') update.variant_group_id = groupId;
  const saved = await collection.updateOne(
    { ...filter, _id: existing._id, ...expected },
    { $set: update }
  );
  if (saved.matchedCount !== 1) throw new Error('Item changed. Preview again.');
  if (patch.available_quantity !== undefined) {
    const opening = Number(existing.available_quantity || 0);
    const stock = patch.available_quantity;
    const code = patch.barcode_id ?? existing.barcode_id;
    const logged = await new StockLogs().createStockLog({
      stocklog: branch.stock_management_log !== false,
      branch_id: context.branchId,
      view_item_id: existing._id,
      item_barcode_id: code,
      item_name: existing.name,
      item_quantity: String(stock),
      process: 'Edit Item',
      reference: code,
      date: now,
      action: 'Add',
      opening_balance: String(opening),
      closing_balance: String(stock),
      count: String(stock - opening),
      changed_by_userid: context.loggedUserId,
      changed_by: context.loggedUserName,
    });
    if (!logged?.status) throw new Error('Stock changed but the history entry needs review.');
  }
  await repo.logItemChanges(existing, existing, patch, context, 'Import');
}

async function execute(repo, body, ctx) {
  const { branchId, licenseId } = ctx;
  const context = { ...ctx, linkedImport: true };
  const collection = await repo.getCollection('items');
  const filter = {
    license: licenseId,
    ...branchScope(branchId),
    del_status: { $nin: [1, '1', true] },
    is_deleted: { $ne: true },
  };
  const branch = await (
    await repo.getCollection('branches')
  ).findOne({ _id: branchId, license: licenseId });
  if (!branch) throw new Error('Select an active branch.');
  const items = await collection.find(filter, { projection }).sort({ _id: 1 }).toArray();
  if (body.mode === 'export') return exportItems(items, body.item_id);
  if (!['preview', 'apply'].includes(body.mode)) throw new Error('Choose preview or apply.');
  if (branch.catalogue_apply_all_branches === true)
    throw new Error('Linked imports require a branch without automatic catalogue sharing.');
  const limit = await repo.checkPlan('items', 'import', ctx.user);
  if (limit > 0 && body.rows?.length > limit)
    throw new Error('Your import limit is ' + limit + ' rows. Split the file.');
  const { token, errors, operations, groups } = plan(body.rows, items, [
    String(licenseId),
    String(branchId),
    String(ctx.loggedUserId),
  ]);
  for (const op of operations) {
    const member = op.existing || groups.get(op.anchor).parent;
    if (
      member &&
      (String(member.branch_id) !== String(branchId) || member.branch_access?.length > 1)
    )
      errors.push({ row: op.row, message: 'Use an item owned only by this branch.' });
  }
  if (body.mode === 'preview')
    return { token: errors.length ? null : token, errors, rows: operations.map(preview) };
  if (errors.length || !token || token !== body.token)
    throw new Error('The file or catalogue changed. Preview again.');
  const ids = new Map();
  for (const group of groups.values())
    ids.set(group.anchor, group.gid ? new ObjectId(group.gid) : new ObjectId());
  const writes = operations.filter((o) => o.kind !== 'skip');
  writes.sort((a, b) => Number(key(b.sku) === b.anchor) - Number(key(a.sku) === a.anchor));
  const applied = [];
  try {
    for (const op of writes) {
      try {
        await applyRow(repo, collection, filter, context, branch, op, ids.get(op.anchor));
        applied.push(op.row);
      } catch (e) {
        return {
          applied,
          errors: [
            { row: op.row, message: 'Stopped. Check this row and preview again. ' + e.message },
          ],
        };
      }
    }
    return { applied, errors: [] };
  } finally {
    if (writes.length) require('../sync/nudge').nudgeSyncAgent();
  }
}

module.exports = (repo, body, ctx) =>
  body.mode === 'apply'
    ? withWriteLock(ctx, () => execute(repo, body, ctx))
    : execute(repo, body, ctx);
