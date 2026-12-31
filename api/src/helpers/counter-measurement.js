'use strict';

// Counted packs carry the base unit and factor the operator saw. A product may change
// between the scan, basket review and collection of payment.
const weighed = (item) => [true, 'true', 1, '1'].includes(item.item_weight_machine_based);
const measured = (line) => line.item_unit !== undefined;
function validQuantity(line) {
  const value = line.item_quantity;
  if (line.counter_pack !== undefined) {
    const pack = line.counter_pack;
    return (
      Number.isSafeInteger(value) &&
      value > 0 &&
      !!pack &&
      typeof pack.base === 'string' &&
      Number.isFinite(pack.factor) &&
      pack.factor > 0 &&
      typeof line.item_unit === 'string' &&
      !!line.item_unit &&
      line.item_unit === line.item_unit.trim() &&
      typeof line.line_id === 'string' &&
      /^pack_[a-zA-Z0-9_-]{1,75}$/.test(line.line_id)
    );
  }
  if (!measured(line)) return Number.isSafeInteger(value) && value > 0;
  return (
    typeof line.item_unit === 'string' &&
    /^(kg|kgs|kilograms?|g|gm|grams?|tonnes?)$/i.test(line.item_unit) &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 100000 &&
    Number(value.toFixed(3)) === value
  );
}

// A pack and a piece may share one catalogue ID. Never combine two
// representations of the same unit, or reuse one reference for two lines.
function validPackLines(items) {
  const seen = new Map();
  try {
    require('../utils/order-line').validate(items);
    for (const line of items) {
      const key = String(line.item_id);
      const prior = seen.get(key);
      if (!prior) seen.set(key, { pack: line.counter_pack, units: new Set([line.item_unit]) });
      else {
        if (!prior.pack || !line.counter_pack || prior.units.has(line.item_unit)) return false;
        prior.units.add(line.item_unit);
      }
    }
    return true;
  } catch {
    return false;
  }
}

function matchesMeasurement(line, product) {
  if (line.counter_pack !== undefined) {
    if (!validQuantity(line) || weighed(product)) return false;
    try {
      const current = require('./selling-units').resolve(product, line.item_unit);
      return (
        current.base_unit === line.counter_pack.base && current.factor === line.counter_pack.factor
      );
    } catch {
      return false;
    }
  }
  return (
    validQuantity(line) &&
    measured(line) === weighed(product) &&
    (!measured(line) || line.item_unit === product.unit)
  );
}

// The saved unit alone cannot distinguish a counted pack labelled kg from
// a weighed product. Only validated counter holds record the selling mode.
function parkedQuantity(line) {
  const conversion = line.unit_conversion;
  if (
    conversion?.factor !== 1 ||
    conversion.base_unit !== line.item_unit ||
    (conversion.unit !== undefined && conversion.unit !== line.item_unit)
  )
    return false;
  if (conversion.measured === true)
    return measured(line) && conversion.unit === line.item_unit && validQuantity(line);
  // Older counted previews may only carry the base unit and factor.
  return (
    (conversion.measured === undefined || conversion.measured === false) &&
    Number.isSafeInteger(line.item_quantity) &&
    line.item_quantity > 0
  );
}

// Only counter-created pack lines can share a product across the hold,
// settlement and verified receipt. Other lines still require base units.
function parkedPack(line) {
  const c = line?.unit_conversion;
  if (
    !line?.line_id?.startsWith?.('pack_') ||
    c?.whole_units !== true ||
    c.measured === true ||
    c.unit !== line.item_unit ||
    !c.base_unit ||
    (c.unit === c.base_unit && c.factor !== 1)
  )
    return null;
  // Saved lines may be hydrated subdocuments with prototype accessors.
  const { item_id, item_unit, item_quantity, line_id } = line;
  const pack = {
    item_id,
    item_unit,
    item_quantity,
    line_id,
    counter_pack: { base: c.base_unit, factor: c.factor },
  };
  return validQuantity(pack) ? pack : null;
}

function validParkedLines(items) {
  const lines = [];
  for (const line of items) {
    const pack = parkedPack(line);
    if (!pack && (!line || line.counter_pack !== undefined || !parkedQuantity(line))) return false;
    lines.push(pack || line);
  }
  return validPackLines(lines);
}

function matchesParkedMeasurement(line, product) {
  const pack = parkedPack(line);
  if (pack) return matchesMeasurement(pack, product);
  return (
    parkedQuantity(line) &&
    line.item_unit === String(product.unit || 'qty') &&
    (line.unit_conversion.measured === true) === weighed(product)
  );
}

function measurementReview(itemId, outcome, line) {
  return {
    status: false,
    message: 'Selling unit changed. Remove the item and scan it again.',
    data: {
      ...outcome,
      code: 'measurement_review',
      item_id: itemId,
      ...(line?.counter_pack && validQuantity(line) ? { line_id: line.line_id } : {}),
    },
  };
}

module.exports = {
  validParkedLines,
  validPackLines,
  parkedQuantity,
  matchesParkedMeasurement,
  weighed,
  measured,
  validQuantity,
  matchesMeasurement,
  measurementReview,
};
