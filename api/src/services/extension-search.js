'use strict';
const access = require('../utils/branch-access');
const extensionAccess = require('./extension-access');
const runtime = require('./extension-runtime');

const safeKey = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) &&
  !['constructor', 'prototype', '__proto__'].includes(value);
const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value);

// A signed package may expose named fields from its own state. Entry IDs are
// passed to its sandbox as navigation data, never interpreted as commands.
function contribution(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 12) throw Error('Invalid extension search contribution');
  const seen = new Set();
  return raw.map((entry) => {
    if (
      !entry ||
      !safeKey(entry.target) ||
      seen.has(entry.target) ||
      typeof entry.label !== 'string' ||
      !entry.label.trim() ||
      entry.label.length > 80
    )
      throw Error('Invalid extension search destination');
    seen.add(entry.target);
    const keywords = entry.keywords || [];
    if (
      !Array.isArray(keywords) ||
      keywords.length > 16 ||
      keywords.some((k) => typeof k !== 'string' || k.length > 64)
    )
      throw Error('Invalid extension search keywords');
    if (entry.records && !['records', 'id', 'title'].every((key) => safeKey(entry[key])))
      throw Error('Invalid extension search record mapping');
    return {
      target: entry.target,
      label: entry.label,
      keywords,
      action: entry.action === 'create' ? 'create' : 'open',
      ...(entry.records && { records: entry.records, id: entry.id, title: entry.title }),
    };
  });
}

async function lookup(req, query) {
  const descriptors = runtime
    .list()
    .filter(
      (d) =>
        d.view &&
        d.search?.length &&
        access.allowed(req.user, d.permissionModule || 'extensions', 'read')
    );
  if (!descriptors.length) return [];
  const ids = descriptors.map((d) => d.id);
  const scope = { license: req.tenantContext.licenseId, branch_id: req.tenantContext.branchId };
  const installations = async () =>
    new Map(
      (
        await req.db
          .collection('extension_installations')
          .find(
            { ...scope, enabled: true, extensionId: { $in: ids } },
            {
              projection: {
                extensionId: 1,
                packageDigest: 1,
                accessConsent: 1,
                quarantinedDigests: 1,
              },
            }
          )
          .maxTimeMS(220)
          .toArray()
      ).map((row) => [row.extensionId, row])
    );
  const installs = await installations();
  // Search can expose saved record titles without opening the extension.
  // Apply the same view and workspace checks as the corresponding routes.
  function permitted(descriptor, row, records) {
    if (
      runtime.get(descriptor.id) !== descriptor ||
      row?.packageDigest !== descriptor.packageDigest
    )
      return false;
    try {
      const required = extensionAccess.routeRequirements(descriptor, {
        method: 'GET',
        path: records ? '/state' : '/view',
      });
      extensionAccess.authorize(descriptor, row, required);
      extensionAccess.authorizeStaff(req.user, required);
      return true;
    } catch {
      return false;
    }
  }
  const found = [];
  for (const descriptor of descriptors) {
    const install = installs.get(descriptor.id);
    if (!permitted(descriptor, install, false)) continue;
    const canRead =
      descriptor.search.some((spec) => spec.records) && permitted(descriptor, install, true);
    const specs = descriptor.search.filter((spec) => !spec.records || canRead);
    if (!specs.length) continue;
    const projection = { lifecycle: 1 };
    for (const spec of specs) if (spec.records) projection['data.' + spec.records] = 1;
    const row = await req.db
      .collection('extension_namespaces')
      .findOne({ ...scope, extensionId: descriptor.id }, { projection, maxTimeMS: 220 });
    if (row?.lifecycle?.enabled === false || row?.lifecycle?.installed === false) continue;
    for (const spec of specs) {
      const base = 'extensions/' + descriptor.id + '/find/' + spec.target + '/';
      function add(id, label, keywords) {
        if (!safeId(id) || typeof label !== 'string' || !label.trim()) return;
        const text = [id, label, ...keywords].join(' ').toLowerCase();
        if (
          !query
            .toLowerCase()
            .split(/\s+/)
            .every((word) => text.includes(word))
        )
          return;
        found.push({
          descriptor,
          records: !!spec.records,
          result: {
            name: label.slice(0, 120),
            hash: base + id,
            kind: descriptor.displayName || descriptor.id,
            group: 'Extensions',
            rank: id.toLowerCase() === query.toLowerCase() ? 5 : 2,
          },
        });
      }
      if (!spec.records) add('page', spec.label, spec.keywords);
      else {
        const data = (row?.data || descriptor.initialState)?.[spec.records];
        if (Array.isArray(data))
          for (const r of data) {
            if (r && found.length < 24) add(String(r[spec.id] ?? ''), r[spec.title], []);
          }
      }
      if (found.length >= 24) break;
    }
    if (found.length >= 24) break;
  }
  if (!found.length) return [];
  // A stop, withdrawal or consent change can race a namespace read.
  const [current, inactive] = await Promise.all([
    installations(),
    req.db
      .collection('extension_namespaces')
      .find(
        {
          ...scope,
          extensionId: { $in: ids },
          $or: [{ 'lifecycle.enabled': false }, { 'lifecycle.installed': false }],
        },
        { projection: { extensionId: 1 } }
      )
      .maxTimeMS(220)
      .toArray(),
  ]);
  const disabled = new Set(inactive.map((row) => row.extensionId));
  const checks = new Map();
  return found
    .filter(({ descriptor, records }) => {
      if (disabled.has(descriptor.id)) return false;
      const key = descriptor.id + ':' + records;
      if (!checks.has(key))
        checks.set(key, permitted(descriptor, current.get(descriptor.id), records));
      return checks.get(key);
    })
    .map(({ result }) => result);
}
module.exports = { contribution, lookup };
