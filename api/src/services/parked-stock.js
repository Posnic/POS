'use strict';
// Only the local writer knows which units it actually deducted. Never infer
// a reservation from a legacy cart, a replicated sale or a client payload.
const { stockQuantity, stockBalance } = require('../helpers/selling-units');
const ledger = (db) => db.collection('_local_parked_stock');
function conflict() {
  throw Object.assign(
    new Error(
      'Parked stock changed or needs reconciliation. Review the original till before retrying.'
    ),
    { statusCode: 409 }
  );
}
async function record(db, saleId, scope, reservations) {
  const lines = Array.from(reservations.values(), ({ itemId, quantity }) => ({ itemId, quantity }));
  await ledger(db).insertOne({
    _id: saleId,
    branch_id: scope.branch_id,
    license: scope.license,
    lines,
    created: new Date(),
  });
}
function itemScope(branchId) {
  return { $or: [{ branch_id: branchId }, { 'branch_access.branch_id': branchId }] };
}
async function prepare(db, sale) {
  if (sale.parked_release_pending && (!sale.parked_stock_local || sale.sale_process !== 'Hold'))
    conflict();
  if (!sale.parked_stock_local || sale.sale_process !== 'Hold') return false;
  if (
    !sale.branch_id ||
    !sale.license ||
    sale.payment_status !== 'Unpaid' ||
    sale.parked_checkout_attempt
  )
    conflict();
  const identity = { _id: sale._id, branch_id: sale.branch_id, license: sale.license };
  const proof = await ledger(db).findOne(identity);
  if (!proof || proof.claimed || !proof.lines?.length) conflict();
  const totals = new Map();
  for (const item of sale.items) {
    const key = String(item.item_id || item.item || item.id);
    const qty = stockQuantity(item, item.item_quantity ?? item.quantity);
    if (!Number.isFinite(qty) || qty <= 0) conflict();
    totals.set(key, stockBalance(totals.get(key) || 0, qty));
  }
  const seen = new Set();
  for (const { itemId, quantity } of proof.lines) {
    if (!itemId || !Number.isFinite(quantity) || quantity <= 0 || seen.has(String(itemId)))
      conflict();
    seen.add(String(itemId));
    if (totals.get(String(itemId)) !== stockBalance(0, quantity)) conflict();
    const item = await db.collection('items').findOne(
      {
        _id: itemId,
        license: sale.license,
        ...itemScope(sale.branch_id),
        track_inventory: { $in: [true, 'true'] },
      },
      { projection: { _id: 1 } }
    );
    if (!item) conflict();
  }
  // A process may exit after locking the sale but before claiming the local
  // receipt. Only the successful receipt claimant may perform side effects.
  return async () => {
    const lock = await db.collection('sales').updateOne(
      {
        ...identity,
        sale_process: 'Hold',
        payment_status: 'Unpaid',
        parked_stock_local: true,
        parked_checkout_attempt: null,
        parked_release_pending: sale.parked_release_pending === true ? true : { $exists: false },
        items: { $eq: sale.items },
      },
      { $set: { parked_release_pending: true } }
    );
    if (!lock.matchedCount) conflict();
    const claimed = await ledger(db).updateOne(
      { ...identity, lines: { $eq: proof.lines }, claimed: { $exists: false } },
      { $set: { claimed: new Date() } }
    );
    if (!claimed.matchedCount) conflict();
    return proof.lines.map(({ itemId, quantity }) => ({
      item_id: itemId,
      item_quantity: quantity,
    }));
  };
}
module.exports = { record, prepare, itemScope };
