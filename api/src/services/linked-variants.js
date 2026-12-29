'use strict';

const { catalogue, parentOf } = require('../utils/linked-catalogue');
const { ObjectId } = require('mongodb');
const { branchScope, withWriteLock } = require('../utils/item-barcodes');
const { plan, exportRow, indexItems, prices } = require('../utils/linked-variants');
const StockLogs = require('../repositories/stock-log.repository');

const fields = [
  'name',
  'branch_id',
  'branch_access',
  'category_id',
  'category_name',
  'unit',
  'item_weight_machine_based',
  'itemid',
  'barcode_id',
  'barcodes',
  ...prices,
  'available_quantity',
  'linked_pending_history',
  'track_inventory',
  'selling_price_hold_until',
  'variant_group_id',
  'variant_parent_name',
  'variant_axis',
  'variant_value',
  'variant_attributes',
  'variant_catalog_parent',
  'variant_generated_sku',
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
    if (members.some((i) => i.unresolvedParent))
      throw new Error(
        'Resolve the missing or conflicting parent identity before exporting this group.'
      );
    const owner = members.find(parentOf);
    const anchor =
      owner || selected || members.find((i) => key(i.itemid) && skus.get(key(i.itemid)) === i);
    if (!anchor) throw new Error('Resolve duplicate or missing SKUs before exporting variants.');
    for (const member of members) {
      const row = exportRow(member, anchor);
      if (owner) {
        const parent = parentOf(owner);
        Object.assign(row, {
          item_sku: parent.sku,
          item_barcode: parent.barcode,
          parent_name: parent.name,
        });
      }
      rows.push(row);
    }
  }
  return { rows };
}

function preview(op) {
  const { row, sku, product, value, kind, existing, patch } = op;
  const changes = Object.keys(patch)
    .filter((k) =>
      [
        ...prices,
        'barcode_id',
        'available_quantity',
        'category_name',
        'unit',
        'parent_name',
        'item_barcode',
      ].includes(k)
    )
    .map((field) => ({
      field,
      before: op.parentOnly
        ? existing.variant_catalog_parent[field === 'parent_name' ? 'name' : 'barcode']
        : (existing?.[field] ?? ''),
      after: patch[field],
    }));
  return { row, sku, product, value, kind, changes, parentSku: op.parentSku };
}

// The pending record is part of the same single-document write as its stock
// change. A later sale cannot change the balances or actor used to replay it.
function historyFor(op, context, branch, date) {
  if (op.kind === 'link') return null;
  const { existing, patch } = op;
  const event = {
    id: new ObjectId(),
    date,
    branch: context.branchId,
    name: existing?.name ?? patch.name,
    actor: context.loggedUserId || null,
    username: context.loggedUserName || 'System',
    before: {},
    after: {},
    ids: {},
  };
  if (existing) {
    for (const field of [...prices, 'barcode_id']) {
      if (patch[field] === undefined) continue;
      event.before[field] = existing[field] ?? null;
      event.after[field] = patch[field];
      event.ids[field] = new ObjectId();
    }
  }
  if (!existing || patch.available_quantity !== undefined) {
    const stock = patch.available_quantity ?? 0;
    const opening = existing ? Number(existing.available_quantity || 0) : stock;
    const code = patch.barcode_id ?? existing?.barcode_id ?? '';
    event.stock = {
      operationId: event.id,
      stocklog: branch.stock_management_log !== false,
      branch_id: context.branchId,
      item_barcode_id: code,
      item_name: event.name,
      item_quantity: String(stock),
      process: existing ? 'Edit Item' : 'Add Item',
      reference: code,
      date,
      action: 'Add',
      opening_balance: String(opening),
      closing_balance: String(stock),
      count: String(stock - opening),
      changed_by_userid: event.actor,
      changed_by: event.username,
    };
  }
  return event;
}

async function flushHistory(repo, collection, filter, context, id, event) {
  if (event.stock) {
    const result = await new StockLogs().createStockLog({
      ...event.stock,
      view_item_id: id,
      linkedHistoryWrite: true,
    });
    if (!result?.status) throw new Error('Stock history pending');
  }
  if (Object.keys(event.after).length) {
    await repo.logItemChanges(
      { _id: id, name: event.name, branch_id: event.branch },
      event.before,
      event.after,
      {
        ...context,
        loggedUserId: event.actor,
        loggedUserName: event.username,
        linkedHistory: event,
      },
      'Import'
    );
  }
  // Never acknowledge a newer event that replaced the one we just flushed.
  const cleared = await collection.updateOne(
    { ...filter, _id: id, 'linked_pending_history.id': event.id },
    { $unset: { linked_pending_history: '' }, $currentDate: { updated_date: true } }
  );
  if (cleared.matchedCount !== 1) throw new Error('Pending history changed during repair.');
}

async function applyRow(repo, collection, filter, context, branch, op, groupId) {
  const { existing, kind, patch } = op;
  const now = new Date();
  if (op.parentOnly) {
    const prior = existing.variant_catalog_parent;
    const updated = {
      ...prior,
      name: patch.parent_name || prior.name,
      barcode: patch.item_barcode || prior.barcode,
      updated_at: now,
      updated_by: context.loggedUserId,
    };
    const result = await collection.updateOne(
      {
        ...filter,
        _id: existing._id,
        variant_group_id: existing.variant_group_id,
        variant_catalog_parent: { $eq: prior },
      },
      { $set: { variant_catalog_parent: updated, updated_date: now } }
    );
    if (result.matchedCount !== 1) throw Error('Parent changed. Preview again.');
    return { id: existing._id };
  }
  const event = historyFor(op, context, branch, now);
  if (kind === 'insert') {
    const saved = await repo._upsertItem({ ...patch, variant_group_id: groupId }, '', {
      ...context,
      pendingHistory: event,
    });
    if (saved?.status !== true) throw new Error(saved?.message || 'Item creation failed');
    return { id: new ObjectId(saved.data.id), event };
  }
  // Only write the fields explicitly changed. Compare against the same item
  // and branch snapshot used in preview, including concurrent stock changes.
  const expected = Object.fromEntries(
    fields.map((k) => [k, existing[k] === undefined ? { $exists: false } : { $eq: existing[k] }])
  );
  const update = {
    ...patch,
    ...(event ? { linked_pending_history: event } : {}),
    updated_date: now,
    updated_by: context.loggedUserName,
    updated_by_id: context.loggedUserId,
  };
  if (kind === 'link') update.variant_group_id = groupId;
  const conditions = [filter];
  if (patch.selling_price !== undefined) {
    conditions.push(require('../utils/selling-price-hold').writable(patch.selling_price));
  }
  const saved = await collection.updateOne(
    { $and: conditions, _id: existing._id, ...expected },
    { $set: update }
  );
  if (saved.matchedCount !== 1) throw new Error('Item changed. Preview again.');
  return { id: existing._id, event };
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
  const documents = await repo.readLinkedCatalogue(licenseId, branchId, projection);
  const { items, retired } = catalogue(documents, branchId);
  if (body.mode === 'repair') {
    const pending = items.filter(
      (i) =>
        i.linked_pending_history &&
        String(i.linked_pending_history.branch) === String(branchId) &&
        String(i.branch_id) === String(branchId)
    );
    let repaired = 0;
    for (const item of pending) {
      try {
        await flushHistory(
          repo,
          collection,
          filter,
          context,
          item._id,
          item.linked_pending_history
        );
        repaired++;
      } catch {
        break;
      }
    }
    const remaining = await collection.countDocuments({
      ...filter,
      'linked_pending_history.branch': branchId,
    });
    if (repaired) require('../sync/nudge').nudgeSyncAgent();
    return { repaired, pending: remaining };
  }
  if (body.mode === 'export') return exportItems(items, body.item_id);
  if (!['preview', 'apply'].includes(body.mode)) throw new Error('Choose preview or apply.');
  const pending = items.filter(
    (i) => i.linked_pending_history && String(i.linked_pending_history.branch) === String(branchId)
  );
  if (pending.length)
    return {
      pending: pending.length,
      errors: [{ row: '—', message: 'Finish pending history before applying more changes.' }],
    };
  if (branch.catalogue_apply_all_branches === true)
    throw new Error('Linked imports require a branch without automatic catalogue sharing.');
  const limit = await repo.checkPlan('items', 'import', ctx.user);
  if (limit > 0 && body.rows?.length > limit)
    throw new Error('Your import limit is ' + limit + ' rows. Split the file.');
  const categories = new Map();
  if (
    Array.isArray(body.rows) &&
    (body.rows.some((r) => r?.category) || items.some((i) => i.category_name))
  ) {
    const active = await (
      await repo.getCollection('categories')
    )
      .find(
        {
          license: licenseId,
          branch_id: branchId,
          is_deleted: { $ne: true },
          is_active: { $in: [true, null] },
          del_status: { $nin: [1, '1', true] },
        },
        { projection: { name: 1 } }
      )
      .toArray();
    for (const category of active) {
      const name = key(category.name);
      categories.set(name, categories.has(name) ? null : category);
    }
  }
  const seed =
    body.mode === 'preview'
      ? typeof body.allocationSeed === 'string' && /^[0-9a-f]{32}$/.test(body.allocationSeed)
        ? body.allocationSeed
        : require('node:crypto').randomBytes(16).toString('hex')
      : String(body.token || '').split('.')[0];
  if (!/^[0-9a-f]{32}$/.test(seed)) throw Error('Preview again.');
  const {
    token: checksum,
    errors,
    operations,
    groups,
  } = plan(
    body.rows,
    items,
    [String(licenseId), String(branchId), String(ctx.loggedUserId)],
    categories,
    seed,
    retired
  );
  const token = checksum && seed + '.' + checksum;
  for (const op of operations) {
    const member = op.existing || groups.get(op.anchor).parent;
    if (
      member &&
      (String(member.branch_id) !== String(branchId) || member.branch_access?.length > 1)
    )
      errors.push({ row: op.row, message: 'Use an item owned only by this branch.' });
  }
  if (body.mode === 'preview')
    return {
      token: errors.length ? null : token,
      allocationSeed: seed,
      errors,
      rows: operations.map(preview),
    };
  if (errors.length || !token || token !== body.token)
    throw new Error('The file or catalogue changed. Preview again.');
  const ids = new Map();
  for (const group of groups.values())
    ids.set(group.anchor, group.gid ? new ObjectId(group.gid) : new ObjectId());
  const writes = operations.filter((o) => o.kind !== 'skip');
  writes.sort(
    (a, b) =>
      Number(!!a.parentOnly) - Number(!!b.parentOnly) ||
      Number(key(b.sku) === b.anchor) - Number(key(a.sku) === a.anchor)
  );
  const applied = [];
  try {
    for (const op of writes) {
      try {
        const { id, event } = await applyRow(
          repo,
          collection,
          filter,
          context,
          branch,
          op,
          ids.get(op.anchor)
        );
        applied.push(op.row);
        if (event) {
          try {
            await flushHistory(repo, collection, filter, context, id, event);
          } catch {
            return {
              applied,
              pending: 1,
              errors: [
                {
                  row: op.row,
                  message:
                    'Item saved. History pending. Finish history without changing stock again.',
                },
              ],
            };
          }
        }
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
  ['apply', 'repair'].includes(body.mode)
    ? withWriteLock(ctx, () => execute(repo, body, ctx))
    : execute(repo, body, ctx);
