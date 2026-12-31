'use strict';

function normalize(value, baseUnit) {
  if (!Array.isArray(value) || value.length > 8)
    throw new Error('Use at most eight selling units.');
  const seen = new Set([
    String(baseUnit || 'qty')
      .trim()
      .toLowerCase(),
  ]);
  return value.map((row) => {
    const unit = String(row.unit || '').trim();
    const factor = Number(row.factor);
    if (!unit || unit.length > 20 || seen.has(unit.toLowerCase()))
      throw new Error('Selling units must have different names.');
    if (!Number.isFinite(factor) || factor <= 0 || factor > 1000000)
      throw new Error('Enter a positive unit conversion.');
    seen.add(unit.toLowerCase());
    const price = row.price === '' || row.price == null ? null : Number(row.price);
    if (price !== null && (!Number.isFinite(price) || price <= 0 || price > 1000000))
      throw new Error('Enter a valid selling-unit price.');
    if (row.whole_units != null && typeof row.whole_units !== 'boolean')
      throw new Error('Whole-unit setting must be true or false.');
    return { unit, factor, price, ...(row.whole_units === true ? { whole_units: true } : {}) };
  });
}

function resolve(product, submittedUnit, previous) {
  const base = String(product.unit || 'qty');
  const unit = String(submittedUnit || base).trim();
  if (previous?.unit_conversion) {
    if (unit !== previous.unit_conversion.unit)
      throw new Error('Keep the original selling unit when editing this line.');
    return { ...previous.unit_conversion };
  }
  if (previous) {
    const oldUnit = previous.item_unit || base;
    if (unit !== oldUnit) throw new Error('Keep the original selling unit when editing this line.');
    return { unit: oldUnit, base_unit: oldUnit, factor: 1 };
  }
  if (unit === base) return { unit: base, base_unit: base, factor: 1 };
  const row = normalize(product.selling_units || [], base).find((row) => row.unit === unit);
  if (!row) throw new Error('This selling unit is no longer configured. Refresh the item.');
  return {
    unit: row.unit,
    base_unit: base,
    factor: row.factor,
    price: row.price,
    ...(row.whole_units ? { whole_units: true } : {}),
  };
}

function stockQuantity(line, quantity = line.item_quantity ?? line.quantity) {
  const factor = Number(line.unit_conversion?.factor ?? 1);
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || !Number.isFinite(factor) || factor <= 0)
    throw new Error('Invalid stock quantity conversion.');
  if (line.unit_conversion?.whole_units === true && !Number.isInteger(qty))
    throw new Error('Enter a whole number of full lengths or packs.');
  return Math.round(qty * factor * 1e9) / 1e9;
}

// Match the nine decimal places used by stockQuantity and reportable-sales.
// Round at each movement, before a subsequent checkout tests the stored balance.
function stockBalance(opening, change) {
  return Number((Number(opening) + Number(change)).toFixed(9));
}

// A revised line must use exactly the stock of a fresh sale at that count.
// With a repeating factor, rounding the count difference alone can drift.
function stockChange(line, previous, next) {
  return Math.abs(stockBalance(stockQuantity(line, next), -stockQuantity(line, previous)));
}

function stockBalanceExpression(opening, change) {
  if (!Number.isFinite(change)) throw new Error('Invalid stock movement.');
  return { $round: [{ $add: [opening, change] }, 9] };
}

// Receipt quantities describe the conversion at purchase, independent
// of current catalogue settings and whether returned goods are restocked.
function returnUnit(line, converted) {
  const unit = line.item_unit;
  const conversion = line.unit_conversion;
  if (typeof unit !== 'string' || !unit || unit === 'qty') return {};
  if (
    conversion?.unit !== unit ||
    typeof conversion.base_unit !== 'string' ||
    !conversion.base_unit ||
    conversion.base_unit === unit ||
    !(conversion.factor > 0) ||
    !Number.isFinite(conversion.factor)
  )
    return { unit };
  return { unit, base: { quantity: converted ?? stockQuantity(line), unit: conversion.base_unit } };
}

module.exports = {
  normalize,
  resolve,
  stockQuantity,
  stockChange,
  stockBalance,
  stockBalanceExpression,
  returnUnit,
};
