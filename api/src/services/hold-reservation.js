'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');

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
    ...scope, _id: String(scope.license) + ':' + key, state: { $ne: 'released' },
  }, projection) || await db.collection('sales').findOne({
    ...scope, idempotency_key: key,
  }, projection));
}

function itemScope(id, scope) {
  return { _id: new ObjectId(id), license: scope.license,
    $or: [{ branch_id: scope.branch_id }, { 'branch_access.branch_id': scope.branch_id }] };
}

function refused(requestId, reason) {
  const shortage = reason === 'shortage';
  return {
    status: false,
    data: { submission_outcome: 'not_saved', request_id: requestId,
      code: shortage ? 'hold_stock_short' : 'hold_insert_rejected' },
    message: shortage ? 'Stock changed. Review the quantities before holding this sale.'
      : 'The hold was not saved. Review the cart before trying again.',
  };
}

// Record each restoration in the very same item write. Removing its proof
// before the command is terminal would make a lost reply indistinguishable
// from a missing deduction. The terminal record prevents stale retries from
// parking the cart after a restock.
async function restore(db, owner, plan, count) {
  const items = db.collection('items');
  const commands = db.collection('sale_hold_commands');
  const field = 'extension_stock_effects.hold_' + owner.saleId;
  if (!Array.isArray(plan) || !Number.isInteger(count) || count < 0 || count > plan.length)
    throw new Error('Check hold release plan');
  const affected = plan.slice(0, count);
  for (const { id, quantity } of affected) {
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Check hold quantity');
    const item = { ...itemScope(id, owner), [field + '.quantity']: quantity };
    const result = await items.updateOne({ ...item, [field + '.released']: { $exists: false } }, {
      $inc: { available_quantity: quantity },
      $set: { updated_date: new Date(), [field + '.released']: true },
    });
    if (!result.matchedCount && !await items.findOne({ ...item, [field + '.released']: true },
      { projection: { _id: 1 } })) {
      if (await commands.findOne({ ...owner, state: 'released' })) return;
      throw new Error('Missing hold release evidence');
    }
    await require('../sync/outbox').enqueueInventory(item._id, 'sale_inventory');
  }
  const done = await commands.updateOne({ ...owner, state: 'releasing', releaseCount: count },
    { $set: { state: 'released', completed: new Date() } });
  if (!done.matchedCount && !await commands.findOne({ ...owner, state: 'released' }))
    throw new Error('Check hold release status');
  await compact(db, owner, affected);
}

async function compact(db, owner, affected) {
  const field = 'extension_stock_effects.hold_' + owner.saleId;
  for (const { id } of affected)
    await db.collection('items').updateOne({ ...itemScope(id, owner), [field + '.released']: true },
      { $unset: { [field]: '' } });
  await db.collection('sale_hold_commands').updateOne({ ...owner, state: 'released' },
    { $unset: { next: '', plan: '', releaseCount: '' } });
}

async function recoverRelease(db, scope, actor, payload) {
  const request = require('./desktop-submission').identity(scope, actor, payload);
  const key = { _id: String(scope.license) + ':' + request, license: scope.license, branch_id: scope.branchId };
  const command = await db.collection('sale_hold_commands').findOne(key);
  if (!command) return null;
  if (command.payload !== fingerprint(payload)) return unknown();
  if (command.state === 'reserving') return null;
  const owner = { ...key, saleId: command.saleId };
  if (command.state === 'releasing') {
    const count = command.releaseCount;
    if (!command.saleId || !Array.isArray(command.plan) || !Number.isInteger(count)) return unknown();
    const shortage = command.reason === 'shortage' && count < command.plan.length && command.next === count + 1;
    const rejected = command.reason === 'rejected' && count === command.plan.length && command.next === count;
    if (!shortage && !rejected) return unknown();
    await restore(db, owner, command.plan, count);
  } else if (command.state === 'released') {
    if (command.plan) await compact(db, owner, command.plan.slice(0, command.releaseCount));
  } else return unknown();
  return refused(payload.idempotencyKey, command.reason);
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
  const base = id => itemScope(id, scope);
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
    if (receipt?.quantity !== quantity || receipt.released || !Number.isFinite(receipt.closing))
      throw new Error('Check pending stock reservation');
    return { available_quantity: receipt.closing };
  }
  async function lock() {
    const won = await commands.updateOne({ ...owner, state: 'reserving', next: plan.length },
      { $set: { state: 'inserting' } });
    if (won.matchedCount !== 1) throw new Error('Check pending hold');
  }
  async function finish(release, count = plan.length, archive = false) {
    // Only the claimant that encountered a shortage, or the single
    // insert owner after a definitive rejection, can restore inventory.
    if (release) {
      const shortage = count < plan.length;
      const result = await commands.updateOne({
        ...owner, state: shortage ? 'reserving' : 'inserting', next: shortage ? count + 1 : count,
      }, { $set: { state: 'releasing', releaseCount: count, reason: shortage ? 'shortage' : 'rejected' } });
      if (!result.matchedCount) throw new Error('Check hold release');
      return restore(db, owner, plan, count);
    }
    for (const { id, quantity } of plan) {
      const result = await items.updateOne({ ...base(id), [field + '.quantity']: quantity },
        { $unset: { [field]: '' } });
      if (!result.matchedCount) throw new Error('Check reserved stock');
    }
    if (archive && plan.length) {
      const sale = await db.collection('sales').findOne({ ...scope, _id: saleId, sale_process: 'Hold',
        payment_status: 'Unpaid', submission_payload_hash: payload });
      if (sale) {
        await commands.updateOne({ ...owner, state: 'inserting' }, {
          $set: { state: 'saved', revision: require('./hold-cancellation').revision(sale) },
          $unset: { next: '', plan: '' },
        });
        return;
      }
    }
    await commands.deleteOne(owner);
  }
  return { saleId, deduct, lock, finish };
}

module.exports = { begin, unknown, pending, recoverRelease, refused };
