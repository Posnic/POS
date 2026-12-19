'use strict';

const { stockQuantity } = require('../helpers/selling-units');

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

async function saveWithStock(repository, movements, save) {
  const reserved = [];
  let saving = false;
  try {
    for (const movement of movements) {
      if (movement.process !== 'add') continue;
      const item = await repository.findItemById(movement.item_id);
      if (!item) throw new Error('Item unavailable. Review this parked sale.');
      if (![true, 'true'].includes(item.track_inventory) || item.negative_stock === true) continue;
      const quantity = movement.stock_quantity;
      const result = await repository.deductStockIfAvailable(item._id, quantity);
      if (!result) throw new HeldStockShortage();
      reserved.push(movement);
      movement.reservation = { item, opening: Number(result.available_quantity) + quantity };
    }
    saving = true;
    return await save();
  } catch (error) {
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

module.exports = { changes, saveWithStock, HeldStockShortage };
