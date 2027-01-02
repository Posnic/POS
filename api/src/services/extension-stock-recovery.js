'use strict';
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { isMultiTenant } = require('../db/tenant-context');
const outbox = require('../sync/outbox');
const access = require('../utils/branch-access');

function enabled() {
  return !isMultiTenant() && [undefined, '1'].includes(process.env.POSNIC_EXTENSION_STOCK_V1);
}
function filter(scope) {
  return { license: scope.license, branch_id: scope.branchId, '_syncMeta.stock.pending': true };
}
const projection = {
  name: 1,
  item_name: 1,
  available_quantity: 1,
  updated_date: 1,
  '_syncMeta.stock': 1,
};
const markerProjection = { attempts: 1, lastError: 1, revision: 1, updatedAt: 1 };
function revision(scope, row, marker) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        scope.license,
        scope.branchId,
        row._id,
        row.updated_date,
        row.available_quantity,
        row._syncMeta.stock,
        // A later failure can supersede a review without changing the item.
        marker && [
          marker._id,
          marker.revision,
          marker.attempts,
          marker.lastError,
          marker.updatedAt,
        ],
      ])
    )
    .digest('hex');
}
function ready(row) {
  const s = row._syncMeta.stock;
  return (
    !s.unbound &&
    Number.isSafeInteger(s.sequence) &&
    Number.isSafeInteger(s.acknowledged) &&
    s.acknowledged >= 0 &&
    s.sequence > s.acknowledged &&
    Number.isSafeInteger(s.base) &&
    Number.isSafeInteger(s.total) &&
    Number.isFinite(row.available_quantity) &&
    s.base + s.total === Math.round(row.available_quantity * 1000) &&
    Array.isArray(s.trail) &&
    s.trail.length === Math.min(64, s.sequence - s.acknowledged) &&
    new Set(s.trail).size === s.trail.length &&
    s.trail.every(
      (mark) =>
        typeof mark === 'string' &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(mark)
    )
  );
}
function state(row, marker) {
  if (!ready(row) || marker?.lastError === 'gateway /v1/sync/push -> 409') return 'review';
  if (!marker) return 'pending';
  return marker.attempts > 0 ? 'retry' : 'queued';
}
async function list(db, scope, after) {
  const query = filter(scope);
  if (after !== undefined) {
    if (typeof after !== 'string' || !/^[a-f0-9]{24}$/.test(after)) access.fail('Refresh stock.');
    query._id = { $gt: new ObjectId(after) };
  }
  const rows = await db
    .collection('items')
    .find(query, { projection, maxTimeMS: 3000 })
    .sort({ _id: 1 })
    .limit(26)
    .toArray();
  const page = rows.slice(0, 25);
  const markers = page.length
    ? await db
        .collection(outbox.COLLECTION)
        .find(
          {
            collection: 'items',
            documentId: { $in: page.map((row) => row._id) },
            dedupe: true,
          },
          { projection: { documentId: 1, ...markerProjection }, maxTimeMS: 3000 }
        )
        .limit(25)
        .toArray()
    : [];
  return {
    branch: String(scope.branch.branch_name || '').slice(0, 120),
    more: rows.length > page.length,
    items: page.map((row) => {
      const marker = markers.find((m) => String(m.documentId) === String(row._id));
      const name = row.name || row.item_name;
      return {
        id: String(row._id),
        revision: revision(scope, row, marker),
        name: typeof name === 'string' ? name.slice(0, 150) : '',
        quantity: Number.isFinite(row.available_quantity) ? row.available_quantity : null,
        state: state(row, marker),
      };
    }),
  };
}
async function retry(db, scope, input, guard) {
  if (
    !input ||
    Object.keys(input).sort().join(',') !== 'id,revision' ||
    typeof input.id !== 'string' ||
    !/^[a-f0-9]{24}$/.test(input.id) ||
    typeof input.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.revision)
  )
    access.fail('Refresh stock.');
  const loadItem = () =>
    db
      .collection('items')
      .findOne({ ...filter(scope), _id: new ObjectId(input.id) }, { projection });
  const row = await loadItem();
  if (!row || !ready(row)) access.fail('Stock changed. Refresh stock before trying again.', 409);
  const marker = await db
    .collection(outbox.COLLECTION)
    .findOne(
      { collection: 'items', documentId: row._id, dedupe: true },
      { projection: markerProjection }
    );
  if (
    revision(scope, row, marker) !== input.revision ||
    !['pending', 'retry'].includes(state(row, marker))
  )
    access.fail('Check the current stock sync status.', 409);
  await guard();
  // The till may have received an acknowledgement during the permission check.
  // requestInventorySync separately compares the marker at write time.
  const current = await loadItem();
  if (!current || revision(scope, current, marker) !== input.revision)
    access.fail('Stock changed. Refresh stock before trying again.', 409);
  // Only schedule the existing record. No quantity, payment, checkpoint or
  // receipt is modified. The agent reads the live item and verifies its history.
  if (!outbox.isEnabled())
    access.fail('Priority sync is unavailable. Check the connection and refresh stock.', 503);
  if (!(await outbox.requestInventorySync(db, row._id, marker)))
    access.fail('Check the current stock sync status.', 409);
  return { queued: true };
}
// A private sync agent proposes these only when the sole local change is
// a catalogue name. This API can record consent but cannot write items.
function nameScope(scope) {
  return {
    license: scope.license,
    branch_id: scope.branchId,
    status: { $in: ['waiting', 'approved'] },
  };
}
function sameEdit(row, item) {
  return (
    ['name', 'item_name'].includes(row.field) &&
    typeof row.localName === 'string' &&
    typeof row.cloudName === 'string' &&
    row.localName !== row.cloudName &&
    row.localName === item?.[row.field] &&
    row.localQuantity === item.available_quantity &&
    Number.isFinite(row.cloudQuantity) &&
    row.localAt instanceof Date &&
    +row.localAt === +item.updated_date &&
    item._syncMeta?.stock &&
    !item._syncMeta.stock.pending &&
    item._syncMeta.stock.sequence === item._syncMeta.stock.acknowledged
  );
}
async function names(db, scope) {
  const rows = await db
    .collection('extension_stock_name_reviews')
    .find(nameScope(scope), {
      maxTimeMS: 3000,
    })
    .sort({ cloudAt: -1 })
    .limit(25)
    .toArray();
  if (!rows.length) return [];
  const items = await db
    .collection('items')
    .find(
      {
        license: scope.license,
        branch_id: scope.branchId,
        _id: { $in: rows.map((row) => row._id) },
      },
      { projection, maxTimeMS: 3000 }
    )
    .toArray();
  return rows
    .filter((row) =>
      sameEdit(
        row,
        items.find((item) => item._id.equals(row._id))
      )
    )
    .map((row) => ({
      id: String(row._id),
      revision: row.revision,
      localName: row.localName,
      cloudName: row.cloudName,
      localQuantity: row.localQuantity,
      cloudQuantity: row.cloudQuantity,
      approved: row.status === 'approved' && row.until > new Date(),
    }));
}
async function approveName(db, scope, input, guard, actor) {
  if (
    Object.keys(input).sort().join(',') !== 'action,id,revision' ||
    typeof input.id !== 'string' ||
    !/^[a-f0-9]{24}$/.test(input.id) ||
    typeof input.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(input.revision)
  )
    access.fail('Refresh stock.');
  const selector = {
    ...nameScope(scope),
    _id: new ObjectId(input.id),
    revision: input.revision,
    $or: [{ status: 'waiting' }, { status: 'approved', until: { $lte: new Date() } }],
  };
  const reviews = db.collection('extension_stock_name_reviews');
  const row = await reviews.findOne(selector);
  const item = await db.collection('items').findOne(
    {
      license: scope.license,
      branch_id: scope.branchId,
      _id: selector._id,
    },
    { projection }
  );
  if (!row || !sameEdit(row, item)) access.fail('Stock changed. Refresh stock.', 409);
  await guard();
  const at = new Date();
  const result = await reviews.updateOne(
    selector,
    {
      $set: { status: 'approved', actor, at, until: new Date(+at + 300000) },
    },
    { writeConcern: { j: true } }
  );
  if (result.matchedCount !== 1) access.fail('Stock changed. Refresh stock.', 409);
  return { approved: true };
}
module.exports = { enabled, list, retry, names, approveName };
