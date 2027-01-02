'use strict';

// Presentation only. Signed contributions never grant data access or register
// arbitrary host routes, URLs, selectors or executable handlers.
function invalidSettings(code) {
  throw Object.assign(new Error(code), { code, status: 422 });
}

function uiContributions(contributes = {}, hasView = false, extensionId) {
  const menu = ['sales', 'inventory', 'manage'].includes(contributes?.menu)
    ? contributes.menu
    : null;
  // Older packages repeated their own short name here. Never forward a
  // string to the router or treat it as a request to hide the host header.
  let page = contributes?.page;
  if (
    hasView &&
    typeof page === 'string' &&
    /^[a-z][a-z0-9-]*$/.test(page) &&
    typeof extensionId === 'string' &&
    extensionId.endsWith('.' + page)
  ) {
    page = undefined;
  }
  if (page !== undefined) {
    if (
      !page ||
      typeof page !== 'object' ||
      Array.isArray(page) ||
      Object.keys(page).some((key) => key !== 'header') ||
      !['host', 'extension'].includes(page.header) ||
      !hasView
    )
      invalidSettings('extension_page_contribution_invalid');
  }
  return {
    ...(contributes?.printProfiles !== undefined
      ? { printProfiles: printProfiles(contributes.printProfiles, hasView) }
      : {}),
    menu: hasView ? menu : null,
    page: Object.freeze({ header: page?.header || 'host' }),
  };
}

function printProfiles(value, hasView) {
  if (value === undefined) return [];
  if (!hasView || !Array.isArray(value) || value.length > 12)
    invalidSettings('extension_print_profiles_invalid');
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
      invalidSettings('extension_print_profiles_invalid');
    seen.add(v.id);
    return Object.freeze({
      id: v.id,
      label: v.label,
      paperSize: v.paperSize,
      methods: [...new Set(v.methods)],
    });
  });
}

module.exports = { uiContributions };
