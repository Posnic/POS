'use strict';

// The till sends a base unit only for measured lines. A product may change
// between the scan, basket review and collection of payment.
const weighed = (item) => [true, 'true', 1, '1'].includes(item.item_weight_machine_based);
const measured = (line) => line.item_unit !== undefined;
function validQuantity(line) {
  const value = line.item_quantity;
  if (!measured(line)) return Number.isSafeInteger(value) && value > 0;
  return typeof line.item_unit === 'string' &&
    /^(kg|kgs|kilograms?|g|gm|grams?|tonnes?)$/i.test(line.item_unit) &&
    Number.isFinite(value) && value > 0 && value <= 100000 && Number(value.toFixed(3)) === value;
}

function matchesMeasurement(line, product) {
  return validQuantity(line) && measured(line) === weighed(product) &&
    (!measured(line) || line.item_unit === product.unit);
}

function measurementReview(itemId, outcome) {
  return {
    status: false,
    message: 'Selling unit changed. Remove the item and scan it again.',
    data: { ...outcome, code: 'measurement_review', item_id: itemId },
  };
}

module.exports = { weighed, measured, validQuantity, matchesMeasurement, measurementReview };
