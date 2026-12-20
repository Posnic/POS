'use strict';

const { ObjectId } = require('mongodb');
const { toMinor } = require('../utils/currency');
const { verifyApproval } = require('../utils/approval-token.util');

function reconciled(session, sale, saved, row) {
  if (!session || !Array.isArray(session.register_sales)) return false;
  const rows = session.register_sales;
  if (rows.some(item => String(item.sales_id ?? item.sale_id) === String(saved.replacement))) return false;
  const local = String(sale.cashregister_id) === saved.register;
  const matches = rows.filter(item => local ? String(item.sales_id ?? item.sale_id) === saved.original :
    item.refund_id === saved.returnId && String(item.refund_sale_id) === saved.original);
  if (matches.length !== 1) return false;
  const [entry] = matches;
  const minor = value => toMinor(value, row.exchange);
  const credit = minor(saved.credit);
  const total = local ? sale.items_return.reduce((sum, block) => {
    const other = block.returnArray;
    if (other.cashregister_id && String(other.cashregister_id) !== saved.register) return sum;
    return sum + minor(other.itemsTotalAmount);
  }, 0) : credit;
  const net = local ? minor(sale.sales_total) - total : -credit;
  return Number.isFinite(entry.register_amount) && Number.isFinite(entry.registerItems_return_total) &&
    Number.isFinite(entry.multi_payment?.Cash) && Object.keys(entry.multi_payment).length === 1 &&
    minor(entry.registerItems_return_total) === total && minor(entry.register_amount) === net &&
    minor(entry.multi_payment.Cash) === net;
}

// The origin journal proves a rejected replacement and completed compensation.
// Never infer that outcome from a missing or not-yet-replicated sale.
module.exports = async function retain({ db, branch, identity, scope, saved, input, operation, uncertain }) {
  const { original, originalNumber, returnId, returnNumber, credit, replacement, register, actor } = saved;
  if (!scope.register || scope.registerUnavailable || scope.register.id !== register ||
      String(scope.userId) !== actor || (input.customer_id && !scope.customerAccess) ||
      original !== input.exchangeReturn.id || originalNumber !== input.originalNumber ||
      (input.exchangeReturn.method ?? 'Cash') !== 'Cash' || input.exchangeSplit ||
      !Number.isFinite(credit) || credit <= 0 || input.exchangeCredit !== credit) return uncertain();
  const success = () => ({ status: 200, body: { type: 'success', message: 'Return kept. No replacement sale.',
    data: { return_only: true, _id: original, original_id: original, sale_number: originalNumber,
      credit, return_id: returnNumber, request_id: input.idempotencyKey } } });
  if (saved.state === 'returned') return success();
  const sales = db.collection('sales');
  const filter = { ...branch, _id: new ObjectId(original), sales_id: originalNumber, is_deleted: { $ne: true } };
  const sale = await sales.findOne(filter);
  const rows = sale?.items_return?.filter(block => String(block.returnArray?.returnObjId) === returnId);
  if (rows?.length !== 1 || sale.register_review_required || sale.payment_correction_pending ||
      String(sale.customer_id || '') !== (input.customer_id || '') || sale.wallet_amount || sale.manual_card_amount ||
      Object.keys(sale.multi_payment || {}).length !== 1 || sale.multi_payment.Cash !== sale.sales_total)
    return uncertain();
  const row = rows[0].returnArray;
  if (row.returnId !== returnNumber || String(row.cashregister_id) !== register || row.itemsTotalAmount !== credit ||
      row.review_required || row.refund_allocation || row.manual_refund_method || row.points_reversed || row.points_restored ||
      await sales.findOne({ ...branch, _id: replacement }, { projection: { _id: 1 } })) return uncertain();
  // A lost acknowledgement after the atomic receipt change can be recovered
  // from the matching audit fact. Status checks do not write the journal.
  if (row.exchange_resolution) {
    const fact = row.exchange_resolution;
    return !row.exchange && fact.outcome === 'return_only' && fact.replacement_id === String(replacement) &&
      fact.cashier_id === actor && fact.approved_by ? success() : uncertain();
  }
  if (row.exchange?.replacement_id !== String(replacement) || row.exchange.completed ||
      row.exchange.points || row.exchange.price !== input.sales_total) return uncertain();
  const session = await db.collection('cashregister').findOne({ ...branch, _id: new ObjectId(register),
    register_status: 'Opened', lock_device_id: scope.deviceId, current_user_id: { $in: [new ObjectId(actor), actor] },
    'payment_correction_locks.0': { $exists: false } }, { projection: { register_sales: 1 } });
  if (!reconciled(session, sale, saved, row)) return uncertain();
  const review = { status: 409, body: { message: 'Manager review required.', data: {
    submission_outcome: 'cash_review', return_id: returnNumber, return_object_id: returnId, credit,
  } } };
  if (operation !== 'return-only') return review;
  const approval = verifyApproval(input.refundApproval);
  if (!approval || approval.action !== 'refund' || approval.cashier_user_id !== actor ||
      approval.entity_id !== returnId || !approval.approved_by_user_id) return review;
  const at = new Date();
  const fact = { outcome: 'return_only', replacement_id: String(replacement), cashier_id: actor,
    approved_by: approval.approved_by_user_id, at, proposed: row.exchange };
  const updated = await sales.updateOne({ ...filter, updated_date: sale.updated_date,
    items_return: { $elemMatch: { returnArray: row } } },
  { $unset: { 'items_return.$.returnArray.exchange': '' },
    $set: { 'items_return.$.returnArray.exchange_resolution': fact, updated_date: at } });
  if (!updated.matchedCount) return uncertain();
  await db.collection('sale_exchange_commands').updateOne({ ...identity, state: 'cash_review' },
    { $set: { state: 'returned', finished_at: at } });
  return success();
};
