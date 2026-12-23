'use strict';

const SEARCH = ['name', 'sku', 'barcode', 'plu', 'supplier', 'category', 'location'];
const DISPLAY = ['sku', 'barcode', 'supplier', 'category', 'price', 'stock', 'image', 'location'];
const DEFAULT_SEARCH = ['name', 'sku', 'barcode', 'plu'];

function validate(key, value) {
  if (value === null) return null;
  if (key === 'sales_customer_fields') {
    const names = ['phone', 'email', 'date_of_birth', 'address', 'city'];
    if (
      !Array.isArray(value) ||
      value.some((item) => !names.some((name) => item === name || item === name + ':required')) ||
      new Set(value.map((item) => item.split(':')[0])).size !== value.length
    ) {
      throw new Error('Invalid or duplicate checkout customer field.');
    }
    return value.slice();
  }
  const allowed = key === 'sales_search_fields' ? SEARCH : DISPLAY;
  if (
    !Array.isArray(value) ||
    value.some((field) => !allowed.includes(field)) ||
    (key === 'sales_search_fields' && !value.length)
  ) {
    throw new Error('Choose valid sales search fields; select at least one field to search.');
  }
  return [...new Set(value)];
}

function conditions(fields, query, regex) {
  const selected = Array.isArray(fields) && fields.length ? fields : DEFAULT_SEARCH;
  const columns = {
    name: ['name', 'translations.name'],
    sku: ['itemid', 'item_code'],
    barcode: ['barcode_id', 'barcodes'],
    supplier: ['supplier_name'],
    category: ['category_name'],
    location: ['stock_locations'],
  };
  return selected.flatMap((field) =>
    field === 'plu'
      ? [
          { short_code: regex },
          ...(/^\d{1,6}$/.test(String(query)) ? [{ plu_code: String(query) }] : []),
        ]
      : (columns[field] || []).map((column) => ({ [column]: regex }))
  );
}

const codeColumns = {
  sku: ['itemid', 'item_code'],
  barcode: ['barcode_id', 'barcodes'],
  plu: ['short_code', 'plu_code'],
};
const pickerCodeFields = Object.freeze([...Object.values(codeColumns).flat(), 'sku']);

function exactCodeValues(query) {
  const values = [String(query)];
  if (String(Number(query)) === query && Number.isSafeInteger(Number(query)))
    values.push(Number(query));
  return values;
}

function exactNumericCodes(query, fields) {
  const selected = Array.isArray(fields) && fields.length ? fields : DEFAULT_SEARCH;
  const values = exactCodeValues(query);
  return selected.flatMap((field) =>
    (codeColumns[field] || []).map((column) => ({ [column]: { $in: values } }))
  );
}
module.exports = {
  pickerCodeFields,
  SEARCH,
  DISPLAY,
  DEFAULT_SEARCH,
  validate,
  conditions,
  exactCodeValues,
  exactNumericCodes,
};
