'use strict';

// Presentation only. Signed contributions never grant data access or register
// arbitrary host routes, URLs, selectors or executable handlers.
function uiContributions(contributes = {}, hasView = false) {
  const menu = ['sales', 'inventory', 'manage'].includes(contributes?.menu)
    ? contributes.menu
    : null;
  const page = contributes?.page;
  if (page !== undefined) {
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      Object.keys(page).some((key) => key !== 'header') ||
      !['host', 'extension'].includes(page.header) ||
      !hasView
    )
      throw new Error('extension_page_contribution_invalid');
  }
  return {
    ...(contributes?.printProfiles !== undefined
      ? { printProfiles: printProfiles(contributes.printProfiles, hasView) }
      : {}),
    ...(contributes?.basketDetails !== undefined
      ? { basketDetails: basketDetails(contributes.basketDetails, hasView) }
      : {}),
    menu: hasView ? menu : null,
    page: Object.freeze({ header: page?.header || 'host' }),
  };
}

// A field request only arranges values already rendered by the host. It
// cannot declare a property path, receive a cart, or change the sale.
const basketFields = Object.freeze(['barcode', 'unit-price', 'line-total']);
function basketDetails(value, hasView) {
  if (
    !hasView ||
    !value ||
    value.version !== 1 ||
    Object.keys(value).some((key) => !['version', 'fields'].includes(key)) ||
    !Array.isArray(value.fields) ||
    !value.fields.length ||
    value.fields.length > basketFields.length ||
    new Set(value.fields).size !== value.fields.length ||
    value.fields.some((field) => !basketFields.includes(field))
  ) throw new Error('extension_basket_details_invalid');
  return Object.freeze(basketFields.filter((field) => value.fields.includes(field)));
}

function printProfiles(value, hasView) {
  if (value === undefined) return [];
  if (!hasView || !Array.isArray(value) || value.length > 12)
    throw new Error('extension_print_profiles_invalid');
  const seen = new Set();
  return value.map((v) => {
    if (
      !v ||
      !/^[a-z0-9][a-z0-9-]{0,60}$/.test(v.id) ||
      seen.has(v.id) ||
      typeof v.label !== 'string' ||
      !v.label.trim() ||
      v.label.length > 80 ||
      !['a4', 'a5', 'letter', '100x150', '102x152', '80mm', '58mm'].includes(v.paperSize) ||
      !Array.isArray(v.methods) ||
      !v.methods.length ||
      v.methods.some((m) => !['html', 'pdf', 'save-pdf', 'exact'].includes(m))
    )
      throw new Error('extension_print_profiles_invalid');
    seen.add(v.id);
    return Object.freeze({
      id: v.id,
      label: v.label,
      paperSize: v.paperSize,
      methods: [...new Set(v.methods)],
    });
  });
}

module.exports = { uiContributions, basketFields };
