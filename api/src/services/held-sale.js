'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const Money = require('../utils/currency');
const { visibilityStages } = require('./parked-sales');

function transferable(sale, branch) {
  const total = sale.sales_total;
  return sale.sale_process === 'Hold' && sale.payment_status === 'Unpaid' &&
    !sale.hold_settlement_id && !sale.is_deleted && !sale.cashregister_id &&
    !sale.table_id && !sale.table_number && !sale.captain_payment_plan &&
    !sale.payment_correction_pending && !sale.kitchen_required && !sale.extension_stock_operation &&
    !sale.outlet_id && !sale.source_quote_id && !sale.source_invoice_id &&
    !sale.tip_amount && !sale.wallet_amount && !sale.loyalty_redeem_points &&
    !sale.coupon_code && !sale.charges?.length && !sale.customer_creation_pending &&
    !sale.partial_balance && !sale.paid_amount && !sale.payment_mode &&
    !Object.keys(sale.multi_payment || {}).length && !sale.items_return?.length &&
    Number.isFinite(total) && total > 0 && sale.payment_pending === total &&
    Money.fromMinor(Money.toMinor(total, branch), branch) === total &&
    Array.isArray(sale.items) && sale.items.length > 0 && sale.items.length <= 100 &&
    sale.items.every(item => !item.return && !item.modifiers?.length &&
      item.item_quantity > 0 && ObjectId.isValid(String(item.item_id)));
}

async function reviewOrSettle(db, scope, input, settle, processSale) {
  const id = input?.settle_hold;
  const key = input?.idempotencyKey;
  const fail = (status, message, release = false) => ({
    status, body: { type: 'error', message, ...(release ? {
      data: { submission_outcome: 'not_saved', request_id: key },
    } : {}) },
  });
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) ||
      (settle && (typeof key !== 'string' || !key.trim() || key.length > 128 ||
        typeof input.revision !== 'string' || !Number.isFinite(input.sales_total))))
    return fail(422, 'Check the held sale.');
  const where = {
    _id: new ObjectId(id), license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId),
  };
  const sales = db.collection('sales');
  const receipt = settle && fingerprint({
    actor: String(scope.userId), request: key, sale: id, revision: input.revision, total: input.sales_total,
  });
  const success = () => ({ status: 200, body: { type: 'success', data: { _id: id }, message: 'Sale paid.' } });
  const sale = await sales.findOne(where);
  if (!sale) return fail(404, 'Held sale unavailable.');
  if (settle && sale.hold_settlement_id === receipt) return success();
  const changed = () => fail(409, 'Hold changed or already settled. Check the sale and any cash received before trying again.', true);
  if (sale.sale_process !== 'Hold' || sale.payment_status !== 'Unpaid' || sale.is_deleted) return changed();
  const visible = await sales.aggregate([{ $match: where }, ...visibilityStages(), { $project: { _id: 1 } }]).toArray();
  if (!visible.length) return changed();

  // Snapshot the issuing database document, including nested line IDs and dates.
  // The atomic save below compares the same document that was reviewed.
  const revision = fingerprint({ snapshot: JSON.stringify(sale) });
  const eligible = transferable(sale, scope.branchSettings) &&
    !await db.collection('transaction').findOne({ license: where.license, sale_id: sale._id }, { projection: { _id: 1 } });
  if (!settle) {
    return { status: 200, body: {
      id, revision, eligible, number: sale.sales_id, customer: sale.customer_name, total: sale.sales_total,
      items: (sale.items || []).map(item => ({
        item_name: item.item_name, item_quantity: item.item_quantity, item_unit: item.item_unit,
        total_amount: item.total_amount,
      })),
    } };
  }
  if (!eligible || input.revision !== revision || input.sales_total !== sale.sales_total) return changed();

  // Only the saved sale supplies the customer, lines, discounts and prices.
  const payload = {
    items: sale.items.map(item => ({
      item_id: String(item.item_id), item_quantity: item.item_quantity,
      line_id: item.line_id, item_unit: item.item_unit, item_name: item.item_name,
      sale_inline_item_price: item.sale_inline_item_price,
      sale_inline_discount_value: item.sale_inline_discount_value,
      sale_inline_discount_pervalue: item.sale_inline_discount_pervalue,
    })),
    customer_id: sale.customer_id ? String(sale.customer_id) : '',
    customer_name: sale.customer_name,
    extra_discount: sale.extra_discount || 0, extra_discount_type: sale.extra_discount_type || 'price',
    sales_total: sale.sales_total, payment_mode: 'Cash', multi_payment: { Cash: sale.sales_total },
  };
  const result = await processSale(payload, id, 'Edit', scope, {
    heldCash: { total: sale.sales_total, receipt, snapshot: sale },
  });
  if (result.status) return success();
  // A competing confirmation can win after the first read. Resolve by the
  // exact actor and request identity, never by the amount alone.
  const after = await sales.findOne(where);
  if (after?.hold_settlement_id === receipt) return success();
  if (!after) return fail(409, 'Payment status unknown. Check this sale.');
  if (after.sale_process !== 'Hold' || after.payment_status !== 'Unpaid') return changed();
  return fail(409, 'Unable to settle this hold. Review the items and price in Classic.', true);
}

module.exports = { reviewOrSettle };
