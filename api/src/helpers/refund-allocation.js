/* global window */
/* The Classic preview and the return writer allocate the same recorded amounts. */
(function (root) {
  'use strict';
  const server = typeof module === 'object' && module.exports;
  const money = server ? require('../utils/currency') : root.CaptainMoney;

  function share(amount, part, whole) {
    if (!whole) return 0;
    return Number((BigInt(amount) * BigInt(part) + BigInt(whole) / 2n) / BigInt(whole));
  }

  function allocate(sale, selected) {
    const policy = money.snapshot(sale.money || sale);
    const minor = (value) => money.toMinor(value, policy);
    const major = (value) => money.fromMinor(value, policy);
    const sum = (rows) => rows.reduce((total, row) => total + minor(row.total_amount), 0);
    const gross = sum(sale.items);
    const chosen = minor(selected);
    const remaining = minor(sale.sales_total) - minor(sale.items_return_total);
    const percent = ['percent', 'percentage'].includes(sale.extra_discount_type);
    const input = Number(sale.extra_discount || 0);
    let pool =
      sale.sale_extra_discount != null
        ? minor(sale.sale_extra_discount)
        : percent
          ? share(gross, Math.round(input * 100), 10000)
          : minor(input) - minor(sale.return_extra_discount);

    // Coupon and loyalty discounts reduce cash due. Keep their original
    // records intact and allocate only the portion belonging to these items.
    const reductions = minor(sale.coupon_discount_value) + minor(sale.loyalty_redeem_value);
    if (reductions) {
      const previous = sale.items_return || [];
      if (previous.length) {
        const billed =
          gross + previous.reduce((n, block) => n + sum(block.returnArray.returnValue), 0);
        const original = percent ? share(billed, Math.round(input * 100), 10000) : minor(input);
        pool = original + reductions - minor(sale.return_extra_discount);
      } else pool += reductions;
    }
    const discount = share(pool, chosen, gross);
    const rounding = minor(sale.sales_round_off) - minor(sale.return_round_off);
    const adjustment = chosen === gross && chosen > 0 ? rounding : 0;
    const amount = chosen - discount + adjustment;
    return {
      valid:
        sale.sales_total != null &&
        chosen >= 0 &&
        chosen <= gross &&
        pool >= 0 &&
        pool <= gross &&
        amount >= 0 &&
        amount <= remaining,
      amount: major(amount),
      discount: major(discount),
      remainingDiscount: major(pool - discount),
      roundOff: major(adjustment),
      remainingRoundOff: major(rounding - adjustment),
      policy,
    };
  }
  if (server) module.exports = { allocate, share };
  else root.PosnicRefund = { allocate };
})(typeof window !== 'undefined' ? window : globalThis);
