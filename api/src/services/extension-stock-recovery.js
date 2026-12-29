'use strict';
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { isMultiTenant } = require('../db/tenant-context');
const outbox = require('../sync/outbox');
const access = require('../utils/branch-access');

function enabled() {
  return !isMultiTenant() && process.env.POSNIC_EXTENSION_STOCK_V1 === '1';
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
function revision(scope, row) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        scope.license,
        scope.branchId,
        row._id,
        row.updated_date,
        row.available_quantity,
        row._syncMeta.stock,
      ])
    )
    .digest('hex');
}
function ready(row) {
  const s = row._syncMeta.stock;
  return (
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
          { projection: { documentId: 1, attempts: 1, lastError: 1 }, maxTimeMS: 3000 }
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
        revision: revision(scope, row),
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
  const row = await db
    .collection('items')
    .findOne({ ...filter(scope), _id: new ObjectId(input.id) }, { projection });
  if (!row || !ready(row) || revision(scope, row) !== input.revision)
    access.fail('Stock changed. Refresh stock before trying again.', 409);
  const marker = await db
    .collection(outbox.COLLECTION)
    .findOne(
      { collection: 'items', documentId: row._id, dedupe: true },
      { projection: { attempts: 1, lastError: 1 } }
    );
  if (!['pending', 'retry'].includes(state(row, marker)))
    access.fail('Check the current stock sync status.', 409);
  await guard();
  // Only schedule the existing record. No quantity, payment, checkpoint or
  // receipt is modified. The agent reads the live item and verifies its history.
  if (!(await outbox.enqueueInventory(row._id, outbox.REASONS.ADJUSTMENT, db)))
    access.fail('Priority sync is unavailable. Check the connection and refresh stock.', 503);
  return { queued: true };
}
module.exports = { enabled, list, retry };
