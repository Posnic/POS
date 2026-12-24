'use strict';

const SEARCH = ['name', 'sku', 'barcode', 'plu', 'supplier', 'category', 'location'];
const DISPLAY = ['sku', 'barcode', 'supplier', 'category', 'price', 'stock', 'image', 'location'];
const DEFAULT_SEARCH = ['name', 'sku', 'barcode', 'plu'];

const CUSTOMER_FIELDS = ['phone', 'email', 'date_of_birth', 'address', 'city'];

function validate(key, value) {
  if (value === null) return null;
  if (key === 'sales_customer_fields') {
    if (
      !Array.isArray(value) ||
      value.some(
        (item) => !CUSTOMER_FIELDS.some((name) => item === name || item === name + ':required')
      ) ||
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

// The Modern till has always asked for these three fields on unconfigured branches.
function checkoutCustomerFields(branch) {
  return validate(
    'sales_customer_fields',
    branch.sales_customer_fields ?? ['phone', 'email', 'address']
  );
}

function matchesCheckoutForm(fields, submitted, data) {
  if (!Array.isArray(submitted) || submitted.length !== fields.length) return false;
  if (!fields.every((choice) => submitted.includes(choice))) return false;
  for (const field of CUSTOMER_FIELDS) {
    const required = fields.includes(field + ':required');
    if (required && (typeof data[field] !== 'string' || !data[field].trim())) return false;
    if (!required && !fields.includes(field) && data[field]) return false;
  }
  return true;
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
  checkoutCustomerFields,
  matchesCheckoutForm,
  pickerCodeFields,
  SEARCH,
  DISPLAY,
  DEFAULT_SEARCH,
  validate,
  conditions,
  exactCodeValues,
  exactNumericCodes,
};
