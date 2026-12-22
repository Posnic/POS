'use strict';

// Purchase orders store two decimal places. Multiply decimal inputs before
// rounding each line once, including fractional stock and sub-cent prices.
function decimal(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0)
    throw new RangeError('Check purchase quantities and prices.');
  const [base, exponent = '0'] = String(number).split('e');
  const [whole, fraction = ''] = base.split('.');
  return { units: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

function lineCents(quantity, cost) {
  const q = decimal(quantity);
  const price = decimal(cost);
  const scale = q.scale + price.scale - 2;
  const product = q.units * price.units;
  const divisor = 10n ** BigInt(Math.max(0, scale));
  const cents = Number(
    scale < 0 ? product * 10n ** BigInt(-scale) : (product + divisor / 2n) / divisor
  );
  if (!Number.isSafeInteger(cents))
    throw new RangeError('Purchase line exceeds supported precision.');
  return cents;
}

function orderCents(items) {
  const total = items.reduce((sum, item) => sum + lineCents(item.qty_ordered, item.unit_cost), 0);
  if (!Number.isSafeInteger(total))
    throw new RangeError('Purchase total exceeds supported precision.');
  return total;
}

module.exports = { lineCents, orderCents };
