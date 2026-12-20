'use strict';

const { ObjectId } = require('mongodb');

// Local execution state. Only the sale and stock balance travel to peers.
// A request may have several lines in different units for the same SKU.
// The sale service has already combined them in base units.
const unknown = () => ({
  status: false, data: { submission_outcome: 'unknown' },
  message: 'Check the parked sale and stock before starting another sale.',
});

// A new pricing or register refusal must not clear the original retry
// key while an interrupted attempt still owns inventory.
async function pending(db, context, payload) {
  const scope = { license: new ObjectId(context.licenseId), branch_id: new ObjectId(context.branchId) };
  const key = require('./desktop-submission').identity(
    { branchId: scope.branch_id }, String(context.userId), payload
  );
  const projection = { projection: { _id: 1 } };
  return !!(await db.collection('sale_hold_commands').findOne({
    ...scope, _id: String(scope.license) + ':' + key,
  }, projection) || await db.collection('sales').findOne({
    ...scope, idempotency_key: key,
  }, projection));
}

async function begin(db, sale, requests) {
  const commands = db.collection('sale_hold_commands');
  const items = db.collection('items');
  const scope = { license: sale.license, branch_id: sale.branch_id };
  const key = { _id: String(sale.license) + ':' + sale.idempotency_key, ...scope };
  const plan = Array.from(requests, ([id, entry]) => ({ id, quantity: entry.quantity }));
  const payload = sale.submission_payload_hash;
  if (!payload || !sale.idempotency_key) throw new Error('Missing hold identity');
  const proposed = new ObjectId();
  let current;
  try {
    current = await commands.findOneAndUpdate(key, {
      $setOnInsert: { saleId: proposed, payload, plan, next: 0, state: 'reserving', created: new Date() },
    }, { upsert: true, returnDocument: 'after' });
  } catch (error) {
    if (error.code !== 11000) throw error;
    current = await commands.findOne(key);
  }
  if (!current || current.state !== 'reserving' || current.payload !== payload ||
      JSON.stringify(current.plan) !== JSON.stringify(plan)) throw new Error('Check the previous hold');
  const { saleId } = current;
  const owner = { ...key, saleId };
  // A slower request can reach this point after the winner has removed
  // its completed command. Recheck before moving any inventory.
  if (await db.collection('sales').findOne({ ...scope, idempotency_key: sale.idempotency_key },
    { projection: { _id: 1 } })) {
    await commands.deleteOne({ ...owner, next: 0, state: 'reserving' });
    throw new Error('Hold already saved');
  }

  // Both sync endpoints preserve this host-only receipt map on inbound
  // replacements and omit it on outbound writes. No shopper data or key.
  const field = 'extension_stock_effects.hold_' + saleId;
  const base = id => ({ _id: new ObjectId(id), license: scope.license,
    $or: [{ branch_id: scope.branch_id }, { 'branch_access.branch_id': scope.branch_id }] });
  async function deduct(repository, index) {
    const { id, quantity } = plan[index];
    const claim = await commands.updateOne({ ...owner, state: 'reserving', next: index },
      { $inc: { next: 1 } });
    if (claim.matchedCount === 1)
      return repository.deductStockIfAvailable(new ObjectId(id), quantity, { field, filter: base(id) });

    // A lost response is recoverable only with a matching item receipt.
    // Never infer an earlier deduction from today's available quantity.
    const row = await items.findOne(base(id), { projection: { [field]: 1 } });
    const receipt = row?.extension_stock_effects?.['hold_' + saleId];
    if (receipt?.quantity !== quantity || !Number.isFinite(receipt.closing))
      throw new Error('Check pending stock reservation');
    return { available_quantity: receipt.closing };
  }
  async function lock() {
    const won = await commands.updateOne({ ...owner, state: 'reserving', next: plan.length },
      { $set: { state: 'inserting' } });
    if (won.matchedCount !== 1) throw new Error('Check pending hold');
  }
  async function finish(release, count = plan.length) {
    // Only the claimant that encountered a shortage, or the single
    // insert owner after a definitive rejection, can restore inventory.
    if (release) {
      const result = await commands.updateOne({ ...owner, state: count < plan.length ? 'reserving' : 'inserting' },
        { $set: { state: 'releasing' } });
      if (!result.matchedCount) throw new Error('Check hold release');
    }
    for (const { id, quantity } of plan.slice(0, count)) {
      const result = await items.updateOne({ ...base(id), [field + '.quantity']: quantity },
        { $unset: { [field]: '' }, ...(release ? {
          $inc: { available_quantity: quantity }, $set: { updated_date: new Date() },
        } : {}) });
      if (!result.matchedCount) throw new Error('Check reserved stock');
      if (release) await require('../sync/outbox').enqueueInventory(new ObjectId(id), 'sale_inventory');
    }
    await commands.deleteOne(owner);
  }
  return { saleId, deduct, lock, finish };
}

module.exports = { begin, unknown, pending };
