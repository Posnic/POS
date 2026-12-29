'use strict';

// A receipt uses price for the same fixed discount that the KOT editor calls amount.
function kind(type) {
  if (type === 'percent' || type === 'percentage') return 'percent';
  if (type == null || type === '' || ['fixed', 'price', 'amount'].includes(type)) return 'amount';
  return null;
}

function savedValue(sale) {
  const type = kind(sale.extra_discount_type);
  const raw = Number(sale.extra_discount || 0);
  // Some older fixed discounts only have the applied amount. It is never a rate.
  return type === 'amount' && !raw ? Number(sale.sale_extra_discount || 0) : raw;
}

function snapshot(sale) {
  return {
    extra_discount: sale.extra_discount,
    extra_discount_type: sale.extra_discount_type,
    sale_extra_discount: sale.sale_extra_discount,
    discount_description: sale.discount_description,
  };
}

module.exports = { kind, savedValue, snapshot };
