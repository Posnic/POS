'use strict';
const { ObjectId } = require('mongodb');
const StockLogs = require('../repositories/stock-log.repository');
const outbox = require('../sync/outbox');

const { netChanges, stockUnits } = require('../helpers/parked-stock-units');
const { stockBalanceExpression, stockChange } = require('../helpers/selling-units');

// Review is advisory. Only the conditional stock movement can authorize payment.
async function shortageIndex(db, scope, items, counts) {
  const changes = [];
  const increased = new Map();
  for (const [index, line] of items.entries()) {
    const delta = counts[index] - line.item_quantity;
    if (!delta) continue;
    const id = String(line.item_id);
    changes.push({
      item_id: id,
      process: delta > 0 ? 'add' : 'cancel',
      stock_quantity: stockChange(line, line.item_quantity, counts[index]),
    });
    if (delta > 0 && !increased.has(id)) increased.set(id, index);
  }
  const net = netChanges(changes);
  const ids = [...net].filter(([, milli]) => milli < 0).map(([id]) => new ObjectId(id));
  if (!ids.length) return -1;
  const tracked = await db
    .collection('items')
    .find(
      {
        ...scope,
        _id: { $in: ids },
        track_inventory: { $in: [true, 'true'] },
        negative_stock: { $ne: true },
      },
      { projection: { available_quantity: 1 } }
    )
    .toArray();
  const short = new Set(
    tracked
      .filter((item) => item.available_quantity < -stockUnits(net.get(String(item._id))))
      .map((item) => String(item._id))
  );
  for (const [id, index] of increased) if (short.has(id)) return index;
  return -1;
}

async function plan(db, scope, changes, audit) {
  const quantities = netChanges(changes);
  const lines = [];
  for (const [id, milli] of quantities) {
    if (!milli) continue;
    const item = await db
      .collection('items')
      .findOne(
        { ...scope, _id: new ObjectId(id) },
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
  const key = { ...scope, _id: line.id };
  const field = 'parked_stock.' + line.forward;
  const movement = stockUnits(line.milli);
  const amount = reverse ? -movement : movement;
  const current = '$available_quantity';
  const balance = stockBalanceExpression(current, amount);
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
        'parked_checkout_locks.attempt': audit.attempt,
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
      [line.forward, saved, movement],
      [line.reverse, saved.undo, -movement],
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
          item_quantity: Math.abs(delta),
          opening_balance: record.opening,
          closing_balance: record.closing,
          count: (delta > 0 ? '+' : '') + delta,
        },
        { db, license: scope.license }
      );
      if (!log.status) throw new Error('Stock movement audit pending.');
    }
  }
  return true;
}

async function reserve(db, scope, stock, onRefusal) {
  for (const line of stock.lines) {
    if (line.milli < 0 && !(await move(db, scope, line, stock.audit))) {
      onRefusal?.(line);
      return false;
    }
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
        filter: { ...scope, _id: line.id, [field]: { $exists: true } },
        update: { $unset: { [field]: '' }, $inc: { parked_stock_revision: 1 } },
      },
    };
  });
  await db.collection('items').bulkWrite(requests, { ordered: false });
}

module.exports = { shortageIndex, plan, reserve, finish, retire };
