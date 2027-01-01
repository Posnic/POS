'use strict';
// Decimal quantity contract: thousandths of the configured selling unit;
// prices and results remain integer minor currency units.
function lineAmounts(line, deduction = 0) {
  const scale = line.quantityScale === 1000 ? 1000 : 1;
  const units = Math.round(line.quantity * scale);
  if (
    !Number.isSafeInteger(units) ||
    units <= 0 ||
    units / scale !== line.quantity ||
    !Number.isSafeInteger(line.price) ||
    line.price < 0 ||
    !Number.isInteger(line.taxBps) ||
    line.taxBps < 0 ||
    line.taxBps > 10000
  )
    throw Error('Invalid price or quantity.');
  let raw = BigInt(line.price) * BigInt(units) - BigInt(deduction) * BigInt(scale);
  if (raw * 2n < -BigInt(scale)) throw Error('Invalid discount.');
  if (raw < 0n) raw = 0n;
  const round = (n, d) => Number((n * 2n + d) / (d * 2n));
  const base = round(raw, BigInt(scale));
  const tax = round(
    raw * BigInt(line.taxBps),
    BigInt(scale) * BigInt(line.taxInclusive ? 10000 + line.taxBps : 10000)
  );
  const amount = base + (line.taxInclusive ? 0 : tax);
  if (!Number.isSafeInteger(amount)) throw Error('Sale amount is too large.');
  return { amount, tax };
}
function validReturnQuantity(value, scale = 1) {
  if (!Number.isFinite(value) || (scale !== 1 && scale !== 1000)) return false;
  const units = Math.round(value * scale);
  return Number.isSafeInteger(units) && units > 0 && units / scale === value;
}
module.exports = { lineAmounts, validReturnQuantity };
