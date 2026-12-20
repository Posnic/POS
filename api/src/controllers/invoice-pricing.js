'use strict';

const { canPos } = require('../utils/pos-permission.util');

// Both invoice entry points use the issuing operator's current authority.
// Approval tokens from a different transaction are never carried on drafts.
module.exports = function invoicePricing(req, branch = {}) {
  const sales = require('./sales.controller');
  const quick = branch.sale_quick_edit_enable !== false;
  const editPrices = quick && canPos(req.user, 'price_override') && !!req.user?._id;
  const editDiscounts = quick && canPos(req.user, 'discount_apply');
  function allowLines(fields) {
    // Documents already have extended, rounded line amounts. Measure the
    // total concession against gross, not the discounted document subtotal.
    // Keep the highest explicit percentage for the shared per-line limit.
    const minor = amount => Math.round((amount || 0) * 100);
    let gross = 0;
    let reduction = minor(fields.discount?.computed);
    let percent = fields.discount?.type === 'percent' ? fields.discount.value : 0;
    for (const line of fields.items) {
      gross += minor(line.unit_price * line.qty);
      reduction += minor(line.discount?.computed);
      if (line.discount?.type === 'percent') percent = Math.max(percent, line.discount.value);
    }
    for (const charge of fields.charges || []) {
      if (charge.sign < 0) reduction += minor(charge.computed);
    }
    if (!reduction && !percent) return true;
    return !sales.manualDiscountPolicy(req.user, {
      items: [{ sale_inline_discount_pervalue: percent }],
      extra_discount: reduction, extra_discount_type: 'price',
      sales_sub_total: gross, sales_total: minor(fields.total),
    }).needsApproval;
  }
  const quickSale = canPos(req.user, 'quick_sale');
  const editCustom = quickSale && branch.quick_sale_enable === true;
  return { editPrices, editDiscounts, allowLines, quickSale, editCustom, editCharges: branch.custom_charges_enable === true };
};
