'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const Money = require('../utils/currency');
const savedSaleInput = require('./saved-sale-input');

// The receipt supplies every commercial term. This editor can change quantities
// on a direct cash bill only. Returns, collections and provider payments have
// separate authorizations, reconciliation and audit requirements.
function hasDiscountTerms(sale) {
  const amount = sale.extra_discount ?? 0;
  if (!Number.isFinite(amount) || amount < 0 ||
      (amount && !['price', 'percent'].includes(sale.extra_discount_type)) ||
      (sale.sale_extra_discount && !amount)) return false;
  let discounted = false;
  for (const line of sale.items) {
    const fixed = line.sale_inline_discount_value ?? 0;
    const rate = line.sale_inline_discount_pervalue ?? 0;
    // Never infer a per-unit amount from an old extended line total.
    if (!Number.isFinite(fixed) || !Number.isFinite(rate) || fixed < 0 || rate < 0 || rate > 100 ||
        (fixed && rate) || (line.item_discount ?? fixed) !== fixed ||
        (line.item_discount_percentage ?? rate) !== rate) return false;
    if (fixed || rate) discounted = true;
  }
  return discounted || !sale.discount;
}

async function offer(db, sale, scope) {
  const total = sale.sales_total;
  const methods = Object.entries(sale.multi_payment || {});
  if ((sale.channel && sale.channel !== 'pos') || sale.is_deleted || !['Add', 'Edit'].includes(sale.sale_process) ||
      sale.payment_status !== 'Paid' || sale.payment_mode !== 'Cash' ||
      (methods.length && (methods.length !== 1 || methods[0][0] !== 'Cash' || methods[0][1] !== total)) ||
      sale.payment_pending || sale.partial_balance !== total || sale.partial_check || sale.partial_amounts?.length ||
      sale.paid_amount || sale.payments?.length || sale.manual_card_amount || sale.denomination_values?.length ||
      !Number.isFinite(total) || total <= 0 || Money.fromMinor(Money.toMinor(total, scope.branchSettings), scope.branchSettings) !== total ||
      String(sale.cashregister_id || '') !== (scope.register?.id || '') ||
      sale.table_id || sale.table_number || sale.captain_payment_plan || sale.hold_edit_pending || sale.payment_correction_pending ||
      sale.payment_corrections?.length || sale.paid_bill_corrections?.length || sale.hold_settlement_id ||
      sale.balance_collection_id || sale.kitchen_required || sale.extension_stock_operation ||
      sale.exchange_origin || sale.outlet_id || sale.source_quote_id || sale.source_invoice_id || sale.billing_transaction_id ||
      sale.tip_amount || sale.wallet_amount || sale.loyalty_redeem_points || sale.loyalty_redeem_value ||
      sale.coupon_code || sale.coupon_discount_value || sale.channel_commission || sale.delivery_fee ||
      sale.charges?.length ||
      sale.customer_creation_pending || sale.items_return?.length ||
      !Array.isArray(sale.items) || !sale.items.length || sale.items.length > 100 ||
      !hasDiscountTerms(sale) || sale.items.some(item => item.return || item.modifiers?.length ||
        !(item.item_quantity > 0) || !ObjectId.isValid(String(item.item_id)))) return null;
  const filter = { license: new ObjectId(scope.licenseId), sale_id: sale._id };
  const options = { projection: { _id: 1 } };
  if (await db.collection('transaction').findOne(filter, options) ||
      (sale.customer_id && await db.collection('loyalty_ledger').findOne(filter, options))) return null;
  return {
    revision: fingerprint({ snapshot: JSON.stringify(sale) }),
    total,
    ...(sale.extra_discount ? { order: { value: sale.extra_discount, type: sale.extra_discount_type } } : {}),
    lines: sale.items.map(item => ({
      name: item.item_name, unit: item.item_unit, quantity: item.item_quantity,
      ...(item.sale_inline_discount_value ? { fixed: item.sale_inline_discount_value } : {}),
      ...(item.sale_inline_discount_pervalue ? { percent: item.sale_inline_discount_pervalue } : {}),
      whole: item.unit_conversion?.whole_units === true,
    })),
  };
}

async function correct(db, scope, input, save, processSale) {
  const { id, revision, quantities, pricing, total } = input;
  const fail = (status, code) => ({ status, body: { code } });
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || typeof revision !== 'string' ||
      !Array.isArray(quantities) || !quantities.length || quantities.length > 100 ||
      quantities.some(q => !Number.isFinite(q) || q <= 0 || q > 100000 || Number(q.toFixed(3)) !== q) ||
      (save && (typeof pricing !== 'string' || !/^[a-f0-9]{64}$/.test(pricing) ||
        !Number.isFinite(total) || total <= 0))) return fail(422, 'quantity');
  const where = { _id: new ObjectId(id), license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId) };
  const sale = await db.collection('sales').findOne(where);
  const original = sale && await offer(db, sale, scope);
  if (!original || original.revision !== revision || input.register_id !== scope.register?.id)
    return fail(409, 'changed');
  if (quantities.length !== original.lines.length ||
      original.lines.some((line, i) => line.whole && !Number.isInteger(quantities[i])) ||
      original.lines.every((line, i) => line.quantity === quantities[i])) return fail(422, 'quantity');

  const payload = savedSaleInput(sale, scope, quantities);
  payload.retail_revision = new Date(sale.updated_date || sale.created_date || 0).toISOString();
  payload.retail_original_total = original.total;
  if (save) Object.assign(payload, { sales_total: total, payment_mode: 'Cash', multi_payment: { Cash: total } });
  const result = await processSale(payload, id, 'Edit', scope, {
    preview: !save, retailCash: { snapshot: sale, ...(save ? { pricing, total } : {}) },
  });
  if (!result.status) {
    const code = result.data?.code;
    if (code === 'retail_discount_approval') return fail(403, code);
    if (['retail_stock_shortage', 'retail_tracking_changed', 'retail_bill_changed', 'retail_price_changed'].includes(code))
      return fail(409, code);
    return fail(save ? 500 : 409, 'check');
  }
  if (save) return { status: 200, saleNumber: sale.sales_id, body: { saved: true, registerReview: !!result.data?.register_review_required } };
  const amount = result.data.header.salesTotalForDoc;
  if (!Number.isFinite(amount) || amount <= 0 || result.data.items.length !== quantities.length)
    return fail(409, 'check');
  return { status: 200, body: {
    ...(result.data.lineDiscount || result.data.header.salesExtraDiscount ? {
      discounts: { lines: result.data.lineDiscount || 0, order: result.data.header.salesExtraDiscount || 0 },
    } : {}),
    pricing: fingerprint(result.data), total: amount, amounts: result.data.items.map(line => line.total),
  } };
}

module.exports = { offer, correct };
