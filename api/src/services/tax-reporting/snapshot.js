'use strict';
const { BSON } = require('mongodb');

// Capture the stored tax basis once, before the first mutation of invoice lines.
// Keep this projection independent of live item, party and branch masters.
function originalTaxSnapshot(row) {
  if (
    !row ||
    row.original_tax_snapshot ||
    row.items_return?.length ||
    !row.items?.length ||
    Number(row.items_return_total) > 0 ||
    ['FullReturn', 'PartialReturn'].includes(row.sale_process || row.receiving_status)
  )
    return null;
  const pick = (record, keys) =>
    Object.fromEntries(keys.filter((k) => record[k] != null).map((k) => [k, record[k]]));
  try {
    const original = {
      ...pick(row, [
        '_id',
        'branch_id',
        'license',
        'date',
        'sales_total',
        'total',
        'items_total',
        'total_amount',
        'tax',
        'sales_round_off',
        'round_off',
        'currencyCode',
        'branch_gstin_number',
        'registrationId',
        'sales_id',
        'receiving_id',
        'customer_gst_number',
        'supplier_gst_number',
        'place_of_supply',
      ]),
      items: row.items.map((item) =>
        pick(item, [
          '_id',
          'item_id',
          'quantity',
          'item_quantity',
          'total_amount',
          'total',
          'tax_amount',
          'tax_percentage',
          'tax_rate',
          'tax',
          'cgst_tax',
          'sgst_tax',
          'igst_tax',
          'cess_tax',
          'discount',
          'item_discount',
          'supply_nature',
          'hsncode',
          'hsn_code',
          'uqc',
          'item_unit',
          'item_name',
          'name',
        ])
      ),
    };
    if (
      BSON.calculateObjectSize(original) > 512 * 1024 ||
      BSON.calculateObjectSize({ ...row, original_tax_snapshot: original }) > 15 * 1024 * 1024
    )
      return null;
    return original;
  } catch {
    return null;
  }
}
// Evidence only. Never derive registration, tax or currency from product names.
function scopeSnapshot(branch) {
  if (!branch) return {};
  const gstin =
    typeof branch.branch_gstin_number === 'string' ? branch.branch_gstin_number.trim() : '';
  const currency = branch.currency_value?.[0]?.currency_text ?? branch.currency_text;
  const code = /^[A-Z]{3}$/.test(currency)
    ? currency
    : require('../../json/currency.json').currency.find((c) => c.value === branch.currency_text)
        ?.text;
  return {
    ...(gstin ? { registrationId: gstin } : {}),
    ...(code ? { tax_currency: code } : {}),
    ...(branch.time_zone ? { tax_timezone: branch.time_zone } : {}),
  };
}
module.exports = { originalTaxSnapshot, scopeSnapshot };
