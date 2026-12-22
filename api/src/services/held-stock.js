'use strict';

const { stockQuantity } = require('../helpers/selling-units');

class HeldTrackingChanged extends Error {
  constructor() {
    super('Inventory tracking changed. Check any cash received and review the item settings before reopening this hold.');
  }
}

const tracked = item => [true, 'true'].includes(item.track_inventory);

// A Mongoose hydration default is not evidence of the setting on a legacy
// hold. Keep explicit false distinct from missing, including string flags.
function trackingPolicy(lines) {
  const policy = new Map();
  for (const line of lines) {
    if (line.$isDefault?.('track_inventory') ||
        ![true, false, 'true', 'false'].includes(line.track_inventory)) continue;
    const id = String(line.item_id);
    if (policy.has(id) && policy.get(id) !== tracked(line)) policy.set(id, null);
    else policy.set(id, tracked(line));
  }
  return policy;
}

function checkTracking(policy, id, item) {
  const key = String(id);
  if (policy.has(key) && (!item || policy.get(key) !== tracked(item)))
    throw new HeldTrackingChanged();
}

class HeldStockShortage extends Error {
  constructor() {
    super('Stock changed. Reduce the quantity on this parked sale before taking payment.');
  }
}

// A parked cart already owns its original quantities. Price edits and moving
// between lines or units of the same SKU must not reserve those units again.
function changes(before, after) {
  const totals = new Map();
  function count(lines, sign) {
    for (const line of lines) {
      const id = String(line.item_id);
      const entry = totals.get(id) || { item_id: line.item_id, item_name: line.item_name, delta: 0 };
      entry.delta += sign * stockQuantity(line);
      totals.set(id, entry);
    }
  }
  count(before, -1);
  count(after, 1);
  return [...totals.values()].map(({ item_id, item_name, delta }) => ({
    item_id, item_name,
    process: delta > 0 ? 'add' : 'cancel',
    stock_quantity: Math.round(Math.abs(delta) * 1e9) / 1e9,
  })).filter(change => change.stock_quantity > 0);
}

async function saveWithStock(repository, movements, save, policy = new Map(), recovery) {
  const reserved = [];
  let saving = false;
  try {
    for (const movement of movements) {
      const item = await repository.findItemById(movement.item_id);
      checkTracking(policy, movement.item_id, item);
      if (!item) throw new Error('Item unavailable. Review this parked sale.');
      // Use this checked decision for the post-save delta as well. A later
      // toggle must not suppress a release or invent one on an untracked item.
      movement.stockItem = item;
      if (movement.process !== 'add' || !tracked(item) || item.negative_stock === true) continue;
      const quantity = movement.stock_quantity;
      const result = recovery ? await recovery.deduct(repository, item._id, quantity) :
        await repository.deductStockIfAvailable(item._id, quantity);
      if (!result) throw new HeldStockShortage();
      reserved.push(movement);
      movement.reservation = { item, opening: Number(result.available_quantity) + quantity };
    }
    saving = true;
    return recovery ? await recovery.save(save) : await save();
  } catch (error) {
    if (recovery) {
      await recovery.failed(error);
      throw error;
    }
    // An interrupted acknowledgement may follow a committed sale. Only
    // compensate when no save ran or Mongo/Mongoose confirmed rejection.
    if (!saving || ['DocumentNotFoundError', 'ValidationError', 'VersionError'].includes(error.name) ||
        error.code === 11000) {
      await Promise.all(reserved.map(change =>
        repository.updateStock(change.reservation.item._id, change.stock_quantity)
      ));
    }
    throw error;
  }
}

module.exports = { changes, saveWithStock, HeldStockShortage, HeldTrackingChanged, trackingPolicy, checkTracking, tracked };
