'use strict';
const access = require('../utils/branch-access');
const runtime = require('./extension-runtime');

function readableView(req, item) {
  return item.view && access.allowed(req.user, item.permissionModule || 'extensions', 'read');
}

// Check only host support and staff access here. Resolve current branch
// installation and lifecycle on demand, never during an item scan.
function supportsBasketDetails(req, registry = runtime) {
  return (
    !req.isApiKey &&
    registry.list().some((item) => item.basketDetails?.length && readableView(req, item))
  );
}

function supportsSaleGuides(req, registry = runtime) {
  return !req.isApiKey && registry.list().some((item) => item.saleGuide && readableView(req, item));
}

async function saleGuidesFor(req, registry = runtime) {
  const locale = typeof req.query?.locale === 'string' ? req.query.locale : 'en';
  const fallback = typeof req.query?.fallback === 'string' ? req.query.fallback : '';
  const { extensions } = await visibleExtensions(req, registry, true);
  return extensions
    .filter((item) => item.saleGuide)
    .map(({ id, displayName, saleGuide }) => {
      const language = [locale, fallback, locale.split('-')[0], 'en'].find((key) =>
        Object.hasOwn(saleGuide, key)
      );
      return { id, displayName, language, ...saleGuide[language] };
    })
    .sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

async function visibleExtensions(req, registry = runtime, includeGuides = false) {
  if (req.isApiKey) access.fail('Extension staff session required.', 403);
  const scope = await access.context(req);
  const rows = await req.db
    .collection('extension_installations')
    .find({
      license: scope.license,
      branch_id: scope.branchId,
      enabled: true,
    })
    .toArray();
  const enabled = new Map(rows.map((row) => [row.extensionId, row.packageDigest]));
  const canManage = access.allowed(req.user, 'extensions', 'manage');
  const states = await req.db
    .collection('extension_namespaces')
    .find({
      license: scope.license,
      branch_id: scope.branchId,
      'lifecycle.enabled': false,
    })
    .toArray();
  const disabled = new Set(states.map((row) => row.extensionId));
  const removed = new Set(
    states.filter((row) => row.lifecycle?.installed === false).map((row) => row.extensionId)
  );
  const extensions = registry
    .list()
    .filter(
      (item) =>
        enabled.get(item.id) === item.packageDigest &&
        (canManage || !disabled.has(item.id)) &&
        readableView(req, item)
    )
    .map((item) => ({
      id: item.id,
      displayName: item.displayName || item.id,
      version: item.version,
      ...(['sales', 'inventory', 'manage'].includes(item.menu) ? { menu: item.menu } : {}),
      ...(includeGuides &&
        item.saleGuide &&
        !disabled.has(item.id) && { saleGuide: item.saleGuide }),
      salesWorkspace: item.salesWorkspace || null,
      ...(item.basketDetails?.length &&
        !disabled.has(item.id) && { basketDetails: item.basketDetails }),
      printProfiles: disabled.has(item.id) ? [] : item.printProfiles || [],
      ...(item.search?.length &&
        !disabled.has(item.id) && { searchPages: item.search.filter((page) => !page.records) }),
      enabled: !disabled.has(item.id),
      installed: !removed.has(item.id),
    }));
  return { extensions, canManage };
}

async function basketFieldsFor(req, registry = runtime) {
  const { extensions } = await visibleExtensions(req, registry);
  const requested = new Set(extensions.flatMap((item) => item.basketDetails || []));
  return require('./extension-ui-contributions').basketFields.filter((field) =>
    requested.has(field)
  );
}

module.exports = {
  supportsSaleGuides,
  saleGuidesFor,
  visibleExtensions,
  basketFieldsFor,
  supportsBasketDetails,
};
