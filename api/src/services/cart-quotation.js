'use strict';

const { ObjectId } = require('mongodb');
const math = require('./document-math');
const fingerprint = require('../utils/order-request-fingerprint');

function documentItems(pricing, inputs) {
  const items = pricing.items.map((line) => ({
    item_id: line.itemId,
    item_name: line.name,
    qty: line.quantity,
    unit_price: line.unitPrice,
    tax_value: line.taxRate,
    tax_type: line.taxType,
    discount: line.discountPercent > 0
      ? { type: 'percent', value: line.discountPercent }
      : { type: 'amount', value: math.round2((line.discountAmount || 0) * line.quantity) },
  }));
  const { lines } = math.normalizeLines(items);
  if (!lines || lines.length !== items.length || lines.some((line, i) =>
    !line.item_id || String(line.item_id) !== inputs[i].item_id ||
    line.line_total !== pricing.items[i].total ||
    line.tax_amount !== (pricing.items[i].taxAmount || 0))) return null;
  return {items, lines};
}

function buyerSnapshot(buyer) {
  return {
    customer_name: buyer?.name || '',
    customer_phone: buyer?.phone || '',
    customer_email: buyer?.email || '',
    customer_address: buyer?.address || '',
    customer_gstin: buyer?.gst_number || buyer?.gstin || '',
  };
}

// A quote is a document, never a held sale. Use only the authorized price
// decision, and decline a lossy conversion before clearing the operator's cart.
function prepare(pricing, buyer, inputs, policy, draft) {
  if (policy?.needsApproval) return { issue: 'approval' };
  if (draft.create_customer_on_save) return { issue: 'customer' };
  if (draft.redeem_points || draft.coupon_code || draft.tip_amount) return { issue: 'sale' };
  if (inputs.some((line) => line.item_unit)) return { issue: 'unit' };
  if (draft.charges?.some((charge) => charge.taxed)) return { issue: 'tax' };
  const converted = documentItems(pricing, inputs);
  if (!converted) return { issue: 'amount' };
  const { items, lines } = converted;
  const header = pricing.header;
  const discount = { type: 'amount', value: header.salesExtraDiscount || 0 };
  const charges = (draft.charges || []).map(({name, amount}) =>
    ({name, type: 'amount', value: Math.abs(amount), sign: amount < 0 ? -1 : 1}));
  const rounding = header.roundOffForDoc || 0;
  if (rounding) charges.push({name: 'Rounding', type: 'amount', value: Math.abs(rounding), sign: Math.sign(rounding)});
  const money = math.computeTotals({lines, discount, charges: math.normalizeCharges(charges)});
  if (money.total !== header.salesTotalForDoc || money.charges.length !== charges.length ||
      money.tax_total !== math.round2(pricing.tax || 0)) return { issue: 'amount' };
  const data = {
    items, charges, discount,
    customer_id: draft.customer_id,
    ...buyerSnapshot(buyer),
  };
  return {data, revision: fingerprint(data), total: money.total};
}

// A lost response can only recover a document within this cashier's shop,
// outlet and reviewed revision. No additional sale or payment journal entry.
function identity(scope, body, invoice = false) {
  const { key, revision } = body;
  if (typeof key !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key) ||
      typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) return null;
  const hash = fingerprint({type:invoice ? 'cart-invoice' : 'cart-quotation', shop:String(scope.licenseId),
    branch:String(scope.branchId), cashier:String(scope.userId), key, revision});
  return new ObjectId(hash.slice(0,24));
}

module.exports = {buyerSnapshot, prepare, identity, documentItems};
