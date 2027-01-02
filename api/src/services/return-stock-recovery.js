'use strict';
const StockLogs = require('../repositories/stock-log.repository');
const { version, writeFilter } = require('../utils/refund-version');
const journal = (db) => db.collection('_local_return_stock');
const conflict = () =>
  Object.assign(new Error('Check the recorded refund and inventory before continuing.'), {
    status: 409,
  });

function scope(sale, actor, payload, device, context) {
  if (
    !sale.idempotency_key?.startsWith?.('desktop-sale-') ||
    !sale.submission_payload_hash ||
    !actor ||
    !sale.license ||
    !sale.branch_id ||
    String(sale.branch_id) !== String(context.currentBranch) ||
    String(sale.license) !== String(context.license) ||
    !Number.isSafeInteger(payload.expected_return_count) ||
    payload.return_register_id
  )
    return null;
  return {
    sale: sale._id,
    branch: sale.branch_id,
    license: sale.license,
    actor: String(actor),
    device: String(device || ''),
    request: require('../utils/order-request-fingerprint')(payload),
    receipt: version(sale),
  };
}

async function stage(db, identity, entry, updates, rows, loyalty) {
  const record = {
    ...identity,
    loyalty,
    _id: entry.returnObjId,
    returnId: entry.returnId,
    amount: entry.itemsTotalAmount,
    updates,
    rows,
  };
  await journal(db).insertOne(record);
  return record;
}

// A compare-and-set carries the movement ID with the quantity. Its predecessor
// fences delayed writers even when a later sale brings the balance back.
async function apply(db, record) {
  const logs = new StockLogs();
  for (const { previous, raw, log } of record.rows) {
    const { view_item_id, operationId, opening_balance, closing_balance, item_quantity } = log;
    if (
      !(item_quantity > 0) ||
      !Number.isFinite(closing_balance) ||
      opening_balance + item_quantity !== closing_balance
    )
      throw conflict();
    const audit = {
      _id: operationId,
      license: record.license,
      branch_id: record.branch,
      view_item_id,
      opening_balance,
      closing_balance,
      item_quantity,
      process: 'Return Sale',
    };
    if (await db.collection('stocklogs').findOne(audit)) continue;
    const item = { _id: view_item_id, license: record.license };
    const items = db.collection('items');
    const moved = await items.updateOne(
      {
        ...item,
        track_inventory: { $in: [true, 'true'] },
        available_quantity: raw,
        last_return_stock_id: previous,
      },
      {
        $set: {
          available_quantity: closing_balance,
          last_return_stock_id: operationId,
          updated_date: new Date(),
        },
      }
    );
    if (
      !moved.matchedCount &&
      !(await items.findOne({ ...item, last_return_stock_id: operationId }))
    )
      throw conflict();
    const result = await logs.createStockLog(
      { ...log, linkedHistoryWrite: true },
      { db, license: record.license }
    );
    if (!result.status || !(await db.collection('stocklogs').findOne(audit))) throw conflict();
  }
}
async function discard(db, record) {
  if (record)
    await journal(db)
      .deleteOne({ _id: record._id, sale: record.sale })
      .catch(() => {});
}

async function resume(db, sale, identity, expected) {
  const tx = sale.return_refund_transactions?.at(-1);
  const entry = sale.items_return?.at(-1)?.returnArray;
  if (
    !identity ||
    !tx ||
    !entry ||
    sale.items_return.length !== expected + 1 ||
    tx.cashregister_id ||
    tx.mobile_review_id ||
    String(tx.created_by) !== identity.actor ||
    tx.return_id !== sale.refund_reconciliation_pending.return_id ||
    entry.returnId !== tx.return_id ||
    String(entry.returnObjId) !== String(tx.return_obj_id) ||
    entry.itemsTotalAmount !== tx.amount
  )
    return false;
  const record = await journal(db).findOne({
    ...identity,
    _id: tx.return_obj_id,
    returnId: tx.return_id,
    amount: tx.amount,
  });
  if (!record) return false;
  await apply(db, record);
  if (record.loyalty) {
    const LoyaltyService = require('./loyalty.service');
    await new LoyaltyService().reverse(
      sale._id,
      { userId: identity.actor, userName: require('../models/base.model').loggedUserName },
      { ...record.loyalty, returnId: record.returnId }
    );
  }
  const done = await db.collection('sales').updateOne(
    {
      _id: sale._id,
      ...writeFilter(sale),
      'refund_reconciliation_pending.return_id': record.returnId,
      return_refund_transactions: { $eq: sale.return_refund_transactions },
      payment_correction_pending: { $exists: false },
    },
    {
      $set: { ...record.updates, updated_date: new Date() },
      $unset: { refund_reconciliation_pending: 1, return_refund_lock: 1 },
    },
    { writeConcern: { j: true } }
  );
  if (!done.matchedCount) return false;
  await discard(db, record);
  try {
    const { enqueue, REASONS } = require('../sync/outbox');
    enqueue({ collection: 'sales', documentId: sale._id, reason: REASONS.RETURN });
    require('../sync/nudge').nudgeSyncAgent();
  } catch {
    /* periodic sync remains available */
  }
  return true;
}
module.exports = { scope, stage, apply, resume, discard };
