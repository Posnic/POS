'use strict';

const { ObjectId, BSON } = require('mongodb');
const { tracked } = require('./held-stock');
const { inventory } = require('./held-edit-reservation');
const saleRegisterReview = require('./sale-register-review');

// Persist only the outstanding effects, in the same atomic write as the
// payment. No client-supplied movement, drawer row or recovery plan is used.
function prepare({ movements = [], receipt, recovery, shift, registerData, first, expectedRow, at, userName, reference, log }) {
  const effects = movements.filter(change => tracked(change.stockItem)).map(change => ({
    item: change.stockItem._id, name: change.item_name || '', barcode: change.stockItem.barcode_id || '',
    delta: change.process === 'add' ? -change.stock_quantity : change.stock_quantity,
    ...(change.reservation ? { opening: change.reservation.opening } : {}),
    ...(log ? { operationId: new ObjectId() } : {}),
  }));
  return {
    stage: 'paid', receipt, ...(recovery ? { recovery } : {}), actor: shift.userId, at, userName, reference, effects,
    // Mongoose minimizes empty objects in mixed fields. Preserve the exact
    // BSON row (including an empty multi_payment) for the conditional update.
    ...(registerData ? { drawer: { registerData, first, device: shift.deviceId,
      row: expectedRow && BSON.serialize(expectedRow).toString('base64') } } : {}),
  };
}

async function projectDrawer(db, sale, job, context) {
  if (!job.drawer) return false;
  const { registerData, first, row, device } = job.drawer;
  const expectedRow = row && BSON.deserialize(Buffer.from(row, 'base64'));
  const { branch_id: branchId, license: licenseId, _id: saleId } = sale;
  const needsReview = () => saleRegisterReview(sale, branchId, licenseId, { db, heldCash: sale.sales_total });
  if (!await needsReview()) return false; // Already written before a crash.
  if (context.registerUnavailable || device !== context.deviceId ||
      String(context.register?.id || '') !== String(sale.cashregister_id) ||
      String(registerData.sales_id) !== String(saleId) || registerData.register_amount !== sale.sales_total)
    return true;
  // Only the exact unpaid row may become paid. Never replace a later
  // reconciliation, transfer to another drawer or reopen a closed shift.
  if (!first && (!expectedRow || expectedRow.register_amount !== 0 || expectedRow.register_paymentmode ||
      Object.keys(expectedRow.multi_payment || {}).length)) return true;
  const Register = require('../repositories/register.repository');
  const register = new Register({ getCollection: async name => db.collection(name) });
  const options = { registerId: sale.cashregister_id, branchId, licenseId, userId: job.actor,
    deviceId: device, registerData, holdLock: saleId };
  const result = first ? await register.addSaleRegisterEntry(options) :
    await register.updateSaleRegisterEntry({ ...options, saleId, expectedRow });
  return !result.status && await needsReview();
}

async function finish(db, context, id, receipt) {
  const sales = db.collection('sales');
  const scope = { _id: new ObjectId(String(id)), branch_id: new ObjectId(String(context.branchId)),
    license: new ObjectId(String(context.licenseId)) };
  const paid = { ...scope, hold_settlement_id: receipt, payment_status: 'Paid', sale_process: 'Edit' };
  const sale = await sales.findOne(paid);
  if (!sale) throw new Error('Check the original paid sale');
  const job = sale.hold_edit_pending;
  if (!job) {
    await release(db, sale, receipt);
    return !!sale.register_review_required;
  }
  if (job.stage !== 'paid' || job.receipt !== receipt || String(job.actor) !== String(context.userId))
    throw new Error('Check the original held payment');
  const { applyAfter } = inventory(db, scope, receipt);
  const Logs = require('../repositories/stock-log.repository');
  const logs = new Logs();
  for (const effect of job.effects) {
    const { item, delta, operationId } = effect;
    // A guarded increase was deducted before the payment. Never submit
    // another debit, even if an old item receipt is no longer available.
    const opening = effect.opening ?? (await applyAfter(item, delta)).opening;
    if (!operationId) continue;
    const logged = await logs.createStockLog({
      operationId, holdLock: scope._id, branch_id: scope.branch_id, view_item_id: item, item_barcode_id: effect.barcode,
      item_quantity: Math.abs(delta), item_name: effect.name, process: 'Edit Sale', date: job.at,
      action: delta < 0 ? 'Subtract' : 'Add', changed_by_userid: job.actor, opening_balance: opening,
      closing_balance: opening + delta, count: delta < 0 ? String(delta) : '+' + delta,
      reference: job.reference, changed_by: job.userName,
    });
    if (!logged.status) throw new Error('Check the held sale stock log');
  }
  const review = await projectDrawer(db, sale, job, context);
  // A stop after publishing the sale must still leave enough local
  // evidence to unlock only its own register and log rows on replay.
  const commands = db.collection('sale_hold_commands');
  await commands.updateOne(cleanupKey(sale, receipt), { $setOnInsert: {
    ...(job.recovery ? { recovery: job.recovery } : {}),
    logs: job.effects.map(effect => effect.operationId).filter(Boolean),
    drawer: job.drawer && sale.cashregister_id ? new ObjectId(String(sale.cashregister_id)) : null,
  } }, { upsert: true });
  const result = await sales.updateOne({ ...paid, 'hold_edit_pending.receipt': receipt, 'hold_edit_pending.stage': 'paid' },
    { $unset: { hold_edit_pending: '' }, ...(review ? { $set: { register_review_required: true } } : {}) });
  if (!result.matchedCount) {
    const completed = await sales.findOne({ ...paid, hold_edit_pending: { $exists: false } });
    if (!completed) throw new Error('Check the held payment status');
    await release(db, completed, receipt);
    return !!completed.register_review_required;
  }
  await release(db, sale, receipt);
  const { enqueue, REASONS } = require('../sync/outbox');
  await enqueue({ collection: 'sales', documentId: scope._id, reason: REASONS.SALE });
  require('../sync/nudge').nudgeSyncAgent();
  return review;
}

function cleanupKey(sale, receipt) {
  return { _id: 'held-payment:' + receipt, license: sale.license, branch_id: sale.branch_id,
    saleId: sale._id, state: 'unlocking' };
}

async function release(db, sale, receipt) {
  const commands = db.collection('sale_hold_commands');
  const key = cleanupKey(sale, receipt);
  const job = await commands.findOne(key);
  if (!job) return;
  const owned = { license: sale.license, branch_id: sale.branch_id, hold_projection_locks: sale._id };
  if (job.logs.length) await db.collection('stocklogs').updateMany(
    { ...owned, _id: { $in: job.logs } }, { $unset: { hold_projection_locks: '' } });
  // A shared shift can have multiple interrupted payments.
  if (job.drawer) await db.collection('cashregister').updateOne(
    { ...owned, _id: job.drawer }, { $pull: { hold_projection_locks: sale._id } });
  await commands.deleteOne(key);
}

// A lost browser journal must not turn a payment into an empty checkout.
// Read the sale before the unlock queue so a concurrent handoff cannot
// fall between the two reads. Discovery never submits or unlocks anything.
async function pendingRequests(db, scope) {
  if (!scope.userId || !scope.deviceId) return [];
  const where = { branch_id: new ObjectId(String(scope.branchId)), license: new ObjectId(String(scope.licenseId)) };
  const owner = prefix => ({ [prefix + 'actor']: String(scope.userId), [prefix + 'device']: scope.deviceId });
  const sales = await db.collection('sales').find({
    ...where, ...owner('hold_edit_pending.recovery.'), is_deleted: { $ne: true },
  }, { projection: { 'hold_edit_pending.recovery.request': 1 } }).limit(20).toArray();
  const jobs = await db.collection('sale_hold_commands').find({
    ...where, ...owner('recovery.'), state: 'unlocking', _id: /^held-payment:/,
  }, { projection: { 'recovery.request': 1 } }).limit(20).toArray();
  const requests = new Map();
  for (const row of [...sales, ...jobs]) {
    const request = (row.hold_edit_pending || row).recovery.request;
    requests.set(request.idempotencyKey, request);
  }
  return [...requests.values()];
}

module.exports = { prepare, finish, release, pendingRequests };
