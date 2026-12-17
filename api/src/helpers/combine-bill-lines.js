'use strict';
const Money = require('../utils/currency');

function stable(value) {
  if (value == null) return null;
  if (typeof value.toHexString === 'function') return value.toHexString();
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, stable(value[key])])
    );
  return value;
}

// Presentation only: never rewrite sale lines or their kitchen/return identities.
const fields = [
  'item_unit',
  'unit',
  'variant_id',
  'variation_id',
  'variant',
  'item_variant',
  'sku',
  'barcode',
  'serial_number',
  'options',
  'modifiers',
  'addons',
  'note',
  'item_description',
  'item_note',
  'seat',
  'course',
  'spice_level',
  'allergies',
  'parcel_charge',
  'item_discount_percentage',
  'kitchen_note',
  'allergy_note',
  'hsncode',
  'tax_type',
  'tax_id',
  'tax',
  'tax_rate',
  'tax_components',
  'taxes',
  'discount_type',
  'discount',
  'item_discount',
  'sale_inline_item_price',
  'sale_inline_discount_value',
  'sale_inline_discount_pervalue',
  'item_price',
  'item_base_price',
  'unit_price',
  'guest_id',
  'seat_id',
];
const zeroDefaults = new Set([
  'discount',
  'item_discount',
  'sale_inline_item_price',
  'sale_inline_discount_value',
  'sale_inline_discount_pervalue',
]);
const numericFields = new Set([
  ...zeroDefaults,
  'tax',
  'tax_rate',
  'item_price',
  'item_base_price',
  'unit_price',
]);
function term(field, value) {
  // Initial QR orders omit the default unit. updateOrder fills it in.
  if (field === 'item_unit' || field === 'unit')
    return !value || /^qty$/i.test(value) ? null : value;
  if (
    ['seat', 'spice_level', 'parcel_charge', 'item_discount_percentage', 'hsncode'].includes(
      field
    ) &&
    (value === 0 || value === '0')
  )
    return null;
  // Older writers omit empty metadata; later kitchen additions persist [] or ''.
  // These describe the same unmodified dish, not a different receipt line.
  if (value == null || value === '' || (Array.isArray(value) && value.length === 0))
    return zeroDefaults.has(field) ? 0 : null;
  if (numericFields.has(field) && Number.isFinite(Number(value))) return Number(value);
  return value;
}
module.exports = function combineBillLines(source, displayed, monetary) {
  const groups = new Map();
  const result = [];
  displayed.forEach((line, index) => {
    const original = source[index];
    const identity = original.item_id || original.item;
    const qty = Number(line.qty);
    // Missing catalogue identity and fractional guest descriptions stay separate.
    const key =
      identity && Number.isFinite(qty) && qty > 0
        ? JSON.stringify(
            stable({
              identity,
              name: line.name,
              rate: line.rate,
              hsn: line.hsn,
              translations: line.translations,
              default_language: line.default_language,
              // A later kitchen round explicitly marks an ordinary sale line as Add.
              status: /^add$/i.test(original.item_status) ? null : original.item_status || null,
              returned: original.return || false,
              terms: fields.map((field) => term(field, original[field])),
            })
          )
        : null;
    const existing = key && groups.get(key);
    if (existing) {
      existing.qty = String(Math.round((Number(existing.qty) + qty) * 1e6) / 1e6);
      existing.amount = Money.fromMinor(
        Money.toMinor(existing.amount, monetary) + Money.toMinor(line.amount, monetary),
        monetary
      );
    } else {
      const copy = { ...line };
      result.push(copy);
      if (key) groups.set(key, copy);
    }
  });
  return result;
};
module.exports.source = (item) =>
  Object.fromEntries(
    ['item_id', 'item', 'item_status', 'return', ...fields]
      .filter((field) => item[field] != null)
      .map((field) => [field, item[field]])
  );
