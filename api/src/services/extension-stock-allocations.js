'use strict';
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const fail = (code) => {
  const error = new Error(code);
  error.code = code;
  error.status = 409;
  throw error;
};
const asId = (value) => {
  if (!/^[a-f\d]{24}$/i.test(String(value ?? ''))) fail('invalid_allocation_scope');
  return new ObjectId(String(value));
};
const grants = new WeakMap();

/** Allocate a subset of a committed stock operation to one immutable sale.
 * Only the host payment coordinator may call this module. An allocation is
 * never automatically released on an error: the payment/sale may have committed.
 * The single funding document arbitrates all competing partial sales.
 */
async function allocateForSale(db, scope, input, { recordShortage = false } = {}) {
  const license = asId(scope?.license),
    branchId = asId(scope?.branchId),
    actorId = asId(scope?.actorId);
  const saleId = asId(input?.saleId);
  if (
    !/^[a-f\d]{64}$/.test(input?.stockOperationId ?? '') ||
    !/^[a-z0-9.-]{3,100}$/.test(input?.extensionId ?? '') ||
    !Array.isArray(input?.lines) ||
    input.lines.length < 1 ||
    input.lines.length > 100
  )
    fail('invalid_stock_allocation');
  const lines = input.lines
    .map((line) => {
      if (!Number.isSafeInteger(line?.quantityMilli) || line.quantityMilli <= 0)
        fail('invalid_allocation_quantity');
      return { itemId: String(asId(line.itemId)), quantityMilli: line.quantityMilli };
    })
    .sort((a, b) => a.itemId.localeCompare(b.itemId));
  if (new Set(lines.map((line) => line.itemId)).size !== lines.length)
    fail('duplicate_allocation_item');
  const digest = hash(JSON.stringify({ actorId: String(actorId), lines }));
  const collection = db.collection('extension_stock_commands', { writeConcern: { j: true } });
  const filter = {
    _id: input.stockOperationId,
    license,
    branch_id: branchId,
    extensionId: input.extensionId,
    phase: 'committed',
    lifecycle: { $exists: false },
  };
  const key = String(saleId);
  for (let attempt = 0; attempt < 30; attempt++) {
    const journal = await collection.findOne(filter);
    if (!journal) {
      // Clearing replaces a settled basket with an immutable tombstone. A
      // preparation interrupted after refusal cannot reserve it on replay.
      if (
        recordShortage &&
        (await collection.findOne({ ...filter, phase: 'cleared' }, { projection: { _id: 1 } }))
      )
        return null;
      fail('stock_allocation_unavailable');
    }
    const previous = journal.allocations?.[key];
    if (previous) {
      if (previous.digest !== digest) fail('stock_allocation_conflict');
      if (previous.state === 'released') {
        if (recordShortage && previous.shortage === true) return null;
        fail('stock_allocation_released');
      }
      const grant = Object.freeze({});
      grants.set(grant, {
        db,
        license,
        branchId,
        actorId,
        saleId,
        lines,
        digest,
        stockOperationId: input.stockOperationId,
        extensionId: input.extensionId,
      });
      return grant;
    }
    const remaining = {
      ...(journal.remaining ||
        Object.fromEntries(journal.lines.map((line) => [line.itemId, line.quantityMilli]))),
    };
    let shortage = false;
    for (const line of lines) {
      const available = remaining[line.itemId];
      if (!Number.isSafeInteger(available) || available < 0) fail('stock_allocation_exhausted');
      if (available < line.quantityMilli) shortage = true;
    }
    if (shortage && !recordShortage) fail('stock_allocation_exhausted');
    if (!shortage) {
      for (const line of lines) remaining[line.itemId] -= line.quantityMilli;
    }
    // Decide against the same revision as competing allocations and releases.
    // A delayed writer must never allocate this sale after another sale cancels.
    const allocation = shortage
      ? { digest, state: 'released', shortage: true }
      : { digest, actorId: String(actorId), lines, createdAt: new Date() };
    const revision = journal.allocationRevision || 0;
    const result = await collection.updateOne(
      {
        ...filter,
        allocationRevision:
          journal.allocationRevision === undefined ? { $exists: false } : revision,
      },
      {
        $set: {
          ...(shortage ? {} : { remaining }),
          allocationRevision: revision + 1,
          [`allocations.${key}`]: allocation,
        },
      }
    );
    if (result.modifiedCount !== 1) continue;
    if (shortage) return null;
    const grant = Object.freeze({});
    grants.set(grant, {
      db,
      license,
      branchId,
      actorId,
      saleId,
      lines,
      digest,
      stockOperationId: input.stockOperationId,
      extensionId: input.extensionId,
    });
    return grant;
  }
  fail('stock_allocation_busy');
}

async function validateSaleGrant(grant, context, items) {
  const record = grants.get(grant);
  if (
    !record ||
    String(record.license) !== String(context.licenseId) ||
    String(record.branchId) !== String(context.branchId) ||
    String(record.actorId) !== String(context.userId)
  )
    fail('invalid_stock_grant');
  const requested = new Map();
  for (const item of items) {
    const raw = Number(item.item_quantity) * 1000,
      amount = Math.round(raw);
    if (
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      Math.abs(raw - amount) > Math.min(0.000001, Number.EPSILON * Math.abs(raw) * 4)
    )
      fail('invalid_stock_grant_quantity');
    const key = String(asId(item.item_id));
    requested.set(key, (requested.get(key) || 0) + amount);
  }
  if (
    requested.size !== record.lines.length ||
    record.lines.some((line) => requested.get(line.itemId) !== line.quantityMilli)
  )
    fail('stock_grant_quantity_mismatch');
  const live = await record.db.collection('extension_stock_commands').findOne(
    {
      _id: record.stockOperationId,
      license: record.license,
      branch_id: record.branchId,
      phase: 'committed',
      [`allocations.${record.saleId}.digest`]: record.digest,
      [`allocations.${record.saleId}.state`]: { $ne: 'released' },
    },
    { projection: { _id: 1 } }
  );
  if (!live) fail('stock_grant_no_longer_available');
  return {
    saleId: record.saleId,
    stockOperationId: record.stockOperationId,
    extensionId: record.extensionId,
    itemIds: new Set(record.lines.map((line) => line.itemId)),
  };
}

async function releaseCancelledAllocation(db, scope, paymentId) {
  const payment = await db.collection('extension_payments').findOne({
    _id: paymentId,
    license: asId(scope.license),
    branch_id: asId(scope.branchId),
    status: 'cancelling',
  });
  if (!payment) fail('stock_release_not_authorized');
  if (
    await db
      .collection('sales')
      .findOne({ _id: payment.saleId, license: payment.license }, { projection: { _id: 1 } })
  )
    fail('stock_release_sale_exists');
  const collection = db.collection('extension_stock_commands', { writeConcern: { j: true } });
  const filter = {
    _id: payment.stockOperationId,
    license: payment.license,
    branch_id: payment.branch_id,
    extensionId: payment.extensionId,
    phase: 'committed',
    lifecycle: { $exists: false },
  };
  for (let attempt = 0; attempt < 30; attempt++) {
    const row = await collection.findOne(filter),
      key = String(payment.saleId);
    if (!row?.allocations?.[key]) fail('stock_release_unavailable');
    if (row.allocations[key].state === 'released') return { released: true };
    const remaining = { ...row.remaining };
    for (const line of row.allocations[key].lines) remaining[line.itemId] += line.quantityMilli;
    const result = await collection.updateOne(
      { ...filter, allocationRevision: row.allocationRevision },
      {
        $set: {
          remaining,
          allocationRevision: row.allocationRevision + 1,
          [`allocations.${key}.state`]: 'released',
        },
      }
    );
    if (result.modifiedCount === 1) return { released: true };
  }
  fail('stock_release_busy');
}
module.exports = { allocateForSale, validateSaleGrant, releaseCancelledAllocation };
