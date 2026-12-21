'use strict';

const { ObjectId } = require('mongodb');
const { enqueueInventory } = require('../sync/outbox');
const { HeldStockShortage, HeldTrackingChanged } = require('./held-stock');

// The sale carries a local fence while its reviewed quantities are being
// reserved. The item receipt is written atomically with the deduction. Only
// the original settlement can resume the work after an interrupted reply.
async function claim(db, doc, expected, receipt, movements) {
  const sales = db.collection('sales');
  const items = db.collection('items');
  const previous = expected.hold_edit_pending;
  if (previous && (previous.receipt !== receipt || previous.until > new Date()))
    throw new Error('Check the pending hold edit');
  const scope = { _id: expected._id, branch_id: expected.branch_id, license: expected.license };
  const owner = new ObjectId();
  const marker = { receipt, owner, until: new Date(Date.now() + 5 * 60000) };
  const acquired = await sales.updateOne({ ...scope, $expr: doc.$where.$expr },
    { $set: { hold_edit_pending: marker } });
  if (!acquired.matchedCount) throw new Error('Hold changed during review');
  const locked = { ...scope, 'hold_edit_pending.owner': owner };
  delete doc.$where.hold_edit_pending; // Included in the exact snapshot below.
  doc.$where.$expr = { $eq: ['$$ROOT', { $literal: { ...expected, hold_edit_pending: marker } }] };
  // The document was hydrated before the claim. Explicitly mark the unset
  // so completing the payment and dropping the fence are one sale write.
  doc.set('hold_edit_pending', undefined);
  doc.markModified('hold_edit_pending');

  const token = 'held_edit_' + receipt;
  const field = 'extension_stock_effects.' + token;
  const itemScope = id => ({
    _id: new ObjectId(String(id)), license: scope.license,
    $or: [{ branch_id: scope.branch_id }, { 'branch_access.branch_id': scope.branch_id }],
  });
  async function deduct(repository, id, quantity) {
    const filter = itemScope(id);
    const result = await repository.deductStockIfAvailable(id, quantity, { field, filter });
    if (result) return result;
    const row = await items.findOne(filter, { projection: { [field]: 1 } });
    const prior = row?.extension_stock_effects?.[token];
    if (!prior) return null;
    if (prior.released) throw new HeldStockShortage();
    if (prior.quantity !== quantity || !Number.isFinite(prior.closing))
      throw new Error('Check hold inventory');
    await enqueueInventory(filter._id, 'sale_inventory');
    return { available_quantity: prior.closing };
  }

  // Reductions and stock that may go negative move only after the sale
  // commits. Recover an interrupted reply from the same atomic item write,
  // never by comparing today's balance to the reviewed quantity.
  async function applyAfter(id, delta) {
    const filter = itemScope(id);
    let row;
    try {
      row = await items.findOneAndUpdate({
        ...filter, [field]: { $exists: false }, available_quantity: { $type: 'number' },
      }, [{ $set: {
        [field]: { delta, opening: '$available_quantity' },
        available_quantity: { $add: ['$available_quantity', delta] }, updated_date: '$$NOW',
      } }], { returnDocument: 'after' });
    } catch (error) {
      row = await items.findOne(filter, { projection: { [field]: 1 } });
      if (!row?.extension_stock_effects?.[token]) throw error;
    }
    if (!row) row = await items.findOne(filter, { projection: { [field]: 1 } });
    const effect = row?.extension_stock_effects?.[token];
    if (!effect || effect.released) throw new Error('Check the edited hold stock movement');
    let opening;
    if (effect.delta === delta) opening = effect.opening;
    // Negative-stock policy may have changed since a previous deduction.
    else if (delta < 0 && effect.quantity === -delta) opening = effect.closing - delta;
    if (!Number.isFinite(opening)) throw new Error('Check the edited hold quantity');
    await enqueueInventory(filter._id, 'sale_inventory');
    return { opening };
  }

  async function save(write) {
    try {
      return await write();
    } catch (error) {
      // A disconnected driver can report failure after the exact sale
      // committed. Continue the existing stock log and drawer path once.
      const paid = await sales.findOne({ ...scope, hold_settlement_id: receipt, payment_status: 'Paid' },
        { projection: { _id: 1 } });
      if (paid) return doc;
      throw error;
    }
  }

  async function failed(error) {
    const rejected = error instanceof HeldStockShortage || error instanceof HeldTrackingChanged ||
      ['ValidationError', 'DocumentNotFoundError', 'VersionError'].includes(error.name) || error.code === 11000;
    if (!rejected) {
      await sales.updateOne(locked, { $set: { 'hold_edit_pending.until': new Date(0) } });
      return;
    }
    if (!await sales.findOne(locked, { projection: { _id: 1 } })) throw new Error('Check hold ownership');
    for (const change of movements) {
      if (change.process !== 'add') continue;
      const item = itemScope(change.item_id);
      const result = await items.updateOne({
        ...item, [field + '.quantity']: change.stock_quantity, [field + '.released']: { $exists: false },
      }, {
        $inc: { available_quantity: change.stock_quantity },
        $set: { [field + '.released']: true, updated_date: new Date() },
      });
      if (result.matchedCount) await enqueueInventory(item._id, 'sale_inventory');
    }
    await sales.updateOne(locked, { $unset: { hold_edit_pending: '' } });
  }
  return { deduct, save, failed, applyAfter };
}

module.exports = { claim };
