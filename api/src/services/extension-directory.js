'use strict';
const access = require('../utils/branch-access');
const extensionAccess = require('./extension-access');
const runtime = require('./extension-runtime');

async function visibleExtensions(req, registry = runtime, { includeBackground = false } = {}) {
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
    .find(
      {
        license: scope.license,
        branch_id: scope.branchId,
        $or: [{ 'lifecycle.enabled': false }, { 'lifecycle.installed': false }],
      },
      { projection: { extensionId: 1, lifecycle: 1 } }
    )
    .toArray();
  const disabled = new Set(states.map((row) => row.extensionId));
  // Keep recovery available to managers without exposing inactive pages,
  // workspace actions or print profiles to other POS surfaces.
  const installations = new Map(rows.map((row) => [row.extensionId, row]));
  const descriptors = registry.list();
  for (const descriptor of descriptors) {
    if (enabled.get(descriptor.id) !== descriptor.packageDigest) continue;
    try {
      const row = installations.get(descriptor.id);
      // Background inventory reports the actual emergency stop separately
      // from connector health. It has no page or search results to expose.
      if (descriptor.view) extensionAccess.authorize(descriptor, row);
      else extensionAccess.assertNotQuarantined(row, descriptor.packageDigest);
    } catch {
      disabled.add(descriptor.id);
    }
  }
  const removed = new Set(
    states.filter((row) => row.lifecycle?.installed === false).map((row) => row.extensionId)
  );
  const extensions = descriptors
    .filter(
      (item) =>
        (item.view || (includeBackground && canManage)) &&
        enabled.get(item.id) === item.packageDigest &&
        (canManage || !disabled.has(item.id)) &&
        access.allowed(req.user, item.permissionModule || 'extensions', 'read')
    )
    .map((item) => ({
      id: item.id,
      displayName: item.displayName || item.id,
      version: item.version,
      ...(!item.view && { backgroundOnly: true }),
      ...(!disabled.has(item.id) && ['sales', 'inventory', 'manage'].includes(item.menu)
        ? { menu: item.menu }
        : {}),
      salesWorkspace: disabled.has(item.id) ? null : item.salesWorkspace || null,
      printProfiles: disabled.has(item.id) ? [] : item.printProfiles || [],
      ...(item.search?.length &&
        !disabled.has(item.id) && { searchPages: item.search.filter((page) => !page.records) }),
      enabled: !disabled.has(item.id),
      installed: !removed.has(item.id),
    }));
  if (canManage && extensions.length) {
    // Only expose policy for tools already visible in this branch. Keep
    // package hashes, grant details and assignments for other tills private.
    const warning = require('./extension-release-review').installedWarnings();
    for (const item of extensions) {
      const reason = warning(item.id, enabled.get(item.id));
      if (reason) item.releaseWarning = reason;
      // Execution can be blocked while the branch switch is still on.
      // Recovery must let the manager persist a stop before approval returns.
      if (reason === 'withdrawn' && !states.some((state) => state.extensionId === item.id)) {
        item.needsRecoveryStop = true;
        item.enabled = false;
      }
    }
    const observe = includeBackground && registry === runtime && runtime.desktopObserver(req.db);
    if (observe) {
      // Keep local diagnostics out of menus, hosted shops and staff responses.
      for (const item of extensions) {
        if (
          (!item.enabled && !item.needsRecoveryStop) ||
          !item.installed ||
          !runtime.get(item.id)?.desktopConnector
        )
          continue;
        item.connectorState = await require('./extension-device-policy').connectorState(
          req.db,
          {
            license: String(scope.license),
            branchId: String(scope.branchId),
            extensionId: item.id,
          },
          'installed',
          observe
        );
      }
    }
    let assignments;
    try {
      assignments = await req.db
        .collection('extension_device_assignments')
        .find(
          {
            license: scope.license,
            branch_id: scope.branchId,
            extensionId: { $in: extensions.map((item) => item.id) },
            $or: [{ mode: 'required' }, { ownerAssigned: true }],
          },
          {
            projection: {
              extensionId: 1,
              mode: 1,
              version: 1,
              state: 1,
              packageDigest: 1,
              kitExpiresAt: 1,
            },
          }
        )
        .toArray();
    } catch {
      // A status lookup must never prevent a manager reaching Recovery.
      // Change endpoints independently check the current policy.
      for (const item of extensions) item.assignment = { policy: 'unknown', state: 'refresh' };
      return { extensions, canManage };
    }
    const byId = new Map(assignments.map((row) => [row.extensionId, row]));
    for (const item of extensions) {
      const row = byId.get(item.id);
      if (!row) continue;
      const matches = row.packageDigest === enabled.get(item.id) && row.version === item.version;
      let state = ['queued', 'needs-approval', 'unavailable', 'quarantined', 'conflict'].includes(
        row.state
      )
        ? row.state
        : 'refresh';
      if (matches && extensionAccess.quarantined(installations.get(item.id), row.packageDigest))
        state = 'quarantined';
      else if (!item.installed || !item.enabled) state = 'disabled';
      else if (matches && ['installed', 'queued'].includes(row.state)) state = 'current';
      else if (row.kitExpiresAt && row.kitExpiresAt <= Date.now()) state = 'expired';
      item.assignment = {
        policy: row.mode === 'required' ? 'required' : 'assigned',
        state,
        ...(typeof row.version === 'string' && { version: row.version }),
      };
    }
  }
  return { extensions, canManage };
}

module.exports = { visibleExtensions };
