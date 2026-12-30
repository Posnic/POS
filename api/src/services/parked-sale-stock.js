'use strict';
const { ObjectId } = require('mongodb');
const StockLogs = require('../repositories/stock-log.repository');
const outbox = require('../sync/outbox');

// An explicit outlet list takes precedence over any legacy branch field.
// Keep the access condition separate from the stock availability alternatives.
function itemScope({ license, branch_id }) {
  return {
    license,
    $and: [
      {
        $or: [
          { 'branch_access.branch_id': branch_id },
          { 'branch_access.0': { $exists: false }, branch_id },
        ],
      },
    ],
  };
}

// One net delta per SKU in stock units, even if the sale uses several packs.
async function plan(db, scope, changes, audit) {
  const quantities = new Map();
  for (const change of changes) {
    const key = String(change.item_id);
    const scaled = Number(change.stock_quantity ?? change.item_quantity) * 1000;
    if (
      !Number.isSafeInteger(Math.round(scaled)) ||
      scaled <= 0 ||
      Math.abs(scaled - Math.round(scaled)) > 1e-6
    )
      throw new Error('Check unit precision before resuming this sale.');
    quantities.set(
      key,
      (quantities.get(key) || 0) + (change.process === 'add' ? -1 : 1) * Math.round(scaled)
    );
  }
  const lines = [];
  for (const [id, milli] of quantities) {
    if (!milli) continue;
    const item = await db
      .collection('items')
      .findOne(
        { ...itemScope(scope), _id: new ObjectId(id) },
        { projection: { track_inventory: 1, name: 1, barcode_id: 1 } }
      );
    if (!item) throw new Error('Check the outlet for the changed item.');
    if (![true, 'true'].includes(item.track_inventory)) continue;
    lines.push({
      id: item._id,
      name: item.name,
      barcode: item.barcode_id || '',
      milli,
      forward: new ObjectId(),
      reverse: new ObjectId(),
    });
  }
  return { lines, audit };
}

// Stock and the receipt for its delta change in one item write. A rollback
// also fences a late reservation that never reached the item.
async function move(db, scope, line, audit, reverse = false) {
  const items = db.collection('items');
  const key = { ...itemScope(scope), _id: line.id };
  const field = 'parked_stock.' + line.forward;
  const amount = ((reverse ? -1 : 1) * line.milli) / 1000;
  const current = '$available_quantity';
  const balance = { $round: [{ $add: [current, amount] }, 3] };
  const receipt = { opening: current, closing: balance, at: '$$NOW' };
  const condition = reverse
    ? {
        [field + '.undo']: { $exists: false },
      }
    : {
        [field]: { $exists: false },
        track_inventory: { $in: [true, 'true'] },
        available_quantity: { $type: 'number' },
        ...(amount < 0
          ? { $or: [{ negative_stock: true }, { available_quantity: { $gte: -amount } }] }
          : {}),
      };
  const apply = reverse ? { $isNumber: '$' + field + '.opening' } : true;
  let saved;
  // Read the stock generation before checking the durable claim. Retiring
  // a claim advances that generation, so a delayed writer cannot reapply a
  // movement even after its per-item receipt has been removed.
  for (;;) {
    const prior = await items.findOne(key, { projection: { parked_stock_revision: 1 } });
    if (!prior) return false;
    const revision = prior.parked_stock_revision ?? null;
    const claim = await db.collection(audit.register ? 'cashregister' : 'sales').findOne(
      {
        ...scope,
        _id: audit.document,
        ...(audit.checkoutRelease
          ? {
              checkout_locks: { $elemMatch: { attempt: audit.attempt, phase: 'releasing' } },
              ...require('../utils/register-authority').localRegister,
            }
          : { 'parked_checkout_locks.attempt': audit.attempt }),
      },
      { projection: { _id: 1 } }
    );
    if (!claim) throw new Error('This checkout changed. Refresh the receipt before continuing.');
    await items.updateOne({ ...key, ...condition, parked_stock_revision: revision }, [
      {
        $set: {
          available_quantity: { $cond: [apply, balance, current] },
          updated_date: { $cond: [apply, '$$NOW', '$updated_date'] },
          [reverse ? field + '.undo' : field]: { $cond: [apply, receipt, { cancelled: true }] },
        },
      },
    ]);
    const item = await items.findOne(key, { projection: { [field]: 1, parked_stock_revision: 1 } });
    saved = item?.parked_stock?.[line.forward];
    // A competing checkout can retire its receipt after our revision read.
    // The original debit still exists then, but it proves nothing about undo.
    if (reverse ? saved?.undo : saved) break;
    if ((item?.parked_stock_revision ?? null) === revision) return false;
  }
  if (!saved || (!reverse && saved.undo)) return false;
  if (saved.undo?.cancelled) return true;
  await outbox.enqueueInventory(line.id, outbox.REASONS.ADJUSTMENT, db);
  if (audit.enabled) {
    for (const [operationId, record, delta] of [
      [line.forward, saved, line.milli],
      [line.reverse, saved.undo, -line.milli],
    ]) {
      if (!record) continue;
      const log = await new StockLogs().createStockLog(
        {
          operationId,
          branch_id: scope.branch_id,
          view_item_id: line.id,
          item_name: line.name,
          item_barcode_id: line.barcode,
          process: 'Edit Sale',
          reference: audit.reference,
          date: record.at,
          changed_by: audit.userName,
          changed_by_userid: audit.userId,
          action: delta > 0 ? 'Add' : 'Subtract',
          item_quantity: Math.abs(delta) / 1000,
          opening_balance: record.opening,
          closing_balance: record.closing,
          count: (delta > 0 ? '+' : '') + delta / 1000,
        },
        { db, license: scope.license }
      );
      if (!log.status) throw new Error('Stock movement audit pending.');
    }
  }
  return true;
}

async function reserve(db, scope, stock) {
  for (const line of stock.lines) {
    if (line.milli < 0 && !(await move(db, scope, line, stock.audit))) return false;
  }
  return true;
}
async function finish(db, scope, stock, paid) {
  if (!stock) return;
  for (const line of stock.lines) {
    if (!paid && line.milli > 0) continue;
    if (!(await move(db, scope, line, stock.audit, !paid)))
      throw new Error('Check stock before completing this parked sale.');
  }
}

async function retire(db, scope, stock) {
  const requests = stock.lines.map((line) => {
    const field = 'parked_stock.' + line.forward;
    return {
      updateOne: {
        filter: { ...itemScope(scope), _id: line.id, [field]: { $exists: true } },
        update: { $unset: { [field]: '' }, $inc: { parked_stock_revision: 1 } },
      },
    };
  });
  await db.collection('items').bulkWrite(requests, { ordered: false });
}

module.exports = { itemScope, plan, reserve, finish, retire };
