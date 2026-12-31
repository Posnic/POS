'use strict';

// Existing checkout locks store thousandths of a stock unit. Keep that scale
// for recovery, with up to six fractional digits for precision conversions.
function stockUnits(milli) {
  if (!Number.isFinite(milli)) throw new Error('Invalid held stock movement.');
  return Number((milli / 1000).toFixed(9));
}

// Accumulate integer billionths so two lines for the same product can
// cancel exactly, including a large pack paired with a very small one.
function netChanges(changes) {
  const totals = new Map();
  const precisionError = 'Check unit precision before resuming this sale.';
  for (const change of changes) {
    const id = String(change.item_id);
    const value = Number(change.stock_quantity ?? change.item_quantity);
    if (
      !(value > 0) ||
      value > Number.MAX_SAFE_INTEGER / 1000 ||
      Math.abs(value - Number(value.toFixed(9))) > 1e-12
    )
      throw new Error(precisionError);
    const scaled = BigInt(value.toFixed(9).replace('.', ''));
    if (!scaled) throw new Error(precisionError);
    totals.set(id, (totals.get(id) || 0n) + (change.process === 'add' ? -scaled : scaled));
  }
  const quantities = new Map();
  for (const [id, total] of totals) {
    const milli = Number(total + 'e-6');
    if (
      Math.abs(milli) > Number.MAX_SAFE_INTEGER ||
      BigInt(stockUnits(milli).toFixed(9).replace('.', '')) !== total
    )
      throw new Error(precisionError);
    quantities.set(id, milli);
  }
  return quantities;
}

module.exports = { stockUnits, netChanges };
