'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const { changes } = require('./held-stock');
const { visibilityStages } = require('./parked-sales');
const { enqueue, enqueueInventory, REASONS } = require('../sync/outbox');

const revision = row => fingerprint({ snapshot: JSON.stringify(row) });
const tick = sale => new Date(Math.max(Date.now(), +new Date(sale.updated_date || 0) + 1));
const unavailable = () => ({ status: 409, body: { message: 'Review the parked sale again.' } });

// Only the installation which reserved these units can authorize release.
// Old sales, changed quantities and post-insert deductions are not proof.
async function proof(db, sale, digest, scope) {
  const pending = sale.hold_cancellation;
  if (pending) {
    const original = { ...sale, updated_date: pending.originalDate };
    delete original.hold_cancellation;
    if (pending.state !== 'releasing' || pending.revision !== digest ||
        revision(original) !== digest || await db.collection('transaction').findOne(
          { license: sale.license, sale_id: sale._id }, { projection: { _id: 1 } }
        )) return false;
  }
  // A new shift can finish an existing release, never start one against
  // another drawer. The original zero entry remains on its closed shift.
  if (sale.cashregister_id) {
    const id = String(sale.cashregister_id);
    const same = id === scope.register?.id;
    if (!scope.register?.id || scope.registerUnavailable || (!same && !pending) ||
        !/^[a-f0-9]{24}$/.test(id)) return false;
    const drawer = await db.collection('cashregister').findOne({
      _id: new ObjectId(id), license: sale.license, branch_id: sale.branch_id,
      register_status: same ? 'Opened' : 'Closed',
    }, { projection: { register_sales: { $filter: {
      input: { $ifNull: ['$register_sales', []] }, as: 'row',
      cond: { $in: [{ $ifNull: ['$$row.sales_id', '$$row.sale_id'] }, [sale._id, String(sale._id)]] },
    } } } });
    const entries = drawer?.register_sales;
    if (entries?.length !== 1 || entries[0].register_amount !== 0 ||
        entries[0].register_paymentmode || Object.keys(entries[0].multi_payment || {}).length) return false;
  }
  if (!sale.idempotency_key || !sale.submission_payload_hash || !sale.hold_initial_reservations?.length ||
      !sale.items?.length || sale.items.some(line => line.track_inventory !== true)) return false;
  const reserved = sale.hold_initial_reservations;
  const lines = changes([], sale.items);
  if (lines.length !== reserved.length || lines.some(line => !reserved.some(entry =>
    entry.item_id === String(line.item_id) && Number.isFinite(entry.quantity) &&
    entry.quantity > 0 && Math.abs(entry.quantity - line.stock_quantity) < 1e-9))) return false;
  return !!await db.collection('sale_hold_commands').findOne({
    _id: String(sale.license) + ':' + sale.idempotency_key, license: sale.license, branch_id: sale.branch_id,
    saleId: sale._id, state: 'saved', payload: sale.submission_payload_hash, revision: digest,
  }, { projection: { _id: 1 } });
}

function itemFilter(sale, id) {
  return { _id: new ObjectId(id), license: sale.license, 'branch_access.branch_id': sale.branch_id,
    track_inventory: { $in: [true, 'true'] }, negative_stock: { $ne: true },
    del_status: { $nin: [1, '1', true] }, available_quantity: { $type: 'number' } };
}

async function cancel(db, scope, input, log) {
  if (!scope.canCancelHold || typeof input?.id !== 'string' || typeof input.revision !== 'string' ||
      !/^[a-f0-9]{24}$/.test(input?.id || '') ||
      !/^[a-f0-9]{64}$/.test(input?.revision || '') || input.confirmed !== true ||
      input.register_id !== scope.register?.id) return unavailable();
  const filter = { _id: new ObjectId(input.id), license: new ObjectId(scope.licenseId),
    branch_id: new ObjectId(scope.branchId), sale_process: 'Hold', payment_status: 'Unpaid' };
  const sales = db.collection('sales');
  let sale = await sales.findOne(filter);
  if (!sale || sale.is_deleted || sale.hold_settlement_id) return unavailable();
  const actor = new ObjectId(scope.userId);
  const success = duplicate => ({ status: 200, body: { cancelled: true, id: input.id,
    number: sale.sales_id, duplicate } });
  if (sale.hold_cancellation?.revision === input.revision && sale.hold_cancellation.state === 'complete')
    return success(true);
  if (!await proof(db, sale, input.revision, scope)) return unavailable();
  if (!sale.hold_cancellation) {
    const review = await require('./held-sale').reviewOrSettle(db, scope, {
      settle_hold: input.id, register_id: input.register_id,
    }, false);
    if (!review.body?.canCancel || review.body.revision !== input.revision ||
        revision(sale) !== input.revision || !await sales.aggregate([
          { $match: filter }, ...visibilityStages(), { $limit: 1 },
        ]).hasNext()) return unavailable();
    for (const line of sale.hold_initial_reservations) {
      const item = await db.collection('items').findOne(itemFilter(sale, line.item_id),
        { projection: { available_quantity: 1 } });
      if (!Number.isFinite(item?.available_quantity)) return unavailable();
    }
    // Compete with settlement at the sale write, before changing any item.
    const now = tick(sale);
    const marker = { state: 'releasing', revision: input.revision, actor, name: scope.userName || 'System',
      originalDate: sale.updated_date, at: now, log: !!scope.stockManagement, logs: sale.hold_initial_reservations.map(() => new ObjectId()) };
    sale = await sales.findOneAndUpdate({ ...filter, $expr: { $eq: ['$$ROOT', { $literal: sale }] } },
      { $set: { hold_cancellation: marker, updated_date: now } }, { returnDocument: 'after' });
    if (!sale) return unavailable();
  }
  const mark = sale.hold_cancellation;
  const items = db.collection('items');
  const token = 'cancel_hold_' + sale._id;
  const field = 'extension_stock_effects.' + token;
  // Retain a local receipt. A late retry may already have read 'releasing'
  // on another connection even after the visible sale is cancelled.
  for (const [index, line] of sale.hold_initial_reservations.entries()) {
    const where = itemFilter(sale, line.item_id);
    const qty = line.quantity;
    const row = await items.findOneAndUpdate({ ...where, [field]: { $exists: false } }, [{
      $set: { [field]: { quantity: qty, opening: '$available_quantity', operation: mark.logs[index] },
        available_quantity: { $add: ['$available_quantity', qty] }, updated_date: '$$NOW' },
    }], { returnDocument: 'after' }) || await items.findOne(where);
    const receipt = row?.extension_stock_effects?.[token];
    if (!receipt || receipt.quantity !== qty || !Number.isFinite(receipt.opening) ||
        String(receipt.operation) !== String(mark.logs[index])) throw new Error('Check hold inventory');
    await enqueueInventory(where._id, 'sale_inventory');
    if (mark.log) {
      const result = await log.createStockLog({
        operationId: receipt.operation, branch_id: sale.branch_id, view_item_id: where._id,
        item_name: row.name || row.item_name, item_barcode_id: row.barcode_id || '',
        item_quantity: qty, process: 'Cancel Hold', date: mark.at, action: 'add',
        opening_balance: receipt.opening, closing_balance: receipt.opening + qty,
        count: '+' + qty, reference: sale.sales_id, changed_by: mark.name, changed_by_userid: mark.actor,
      });
      if (!result.status) throw new Error('Check hold log');
    }
  }
  const done = await sales.updateOne({ ...filter, 'hold_cancellation.revision': input.revision,
    'hold_cancellation.state': 'releasing' }, { $set: { status: 'cancelled',
    'hold_cancellation.state': 'complete', updated_date: tick(sale) } });
  if (!done.matchedCount) {
    if (!await sales.findOne({ ...filter, 'hold_cancellation.revision': input.revision,
      'hold_cancellation.state': 'complete' })) throw new Error('Check hold status');
    return success(true);
  }
  await enqueue({ collection: 'sales', documentId: sale._id, reason: REASONS.SALE });
  return success(false);
}

module.exports = { cancel, proof, revision };
