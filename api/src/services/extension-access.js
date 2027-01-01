'use strict';
const { ObjectId } = require('mongodb');
const policy = require('../../../src/extension-access-policy');
function key(scope, descriptor) {
  if (![scope?.license, scope?.branchId].every((x) => /^[a-f0-9]{24}$/i.test(String(x))))
    policy.fail('extension_access_scope_invalid', 403);
  return {
    license: new ObjectId(String(scope.license)),
    branch_id: new ObjectId(String(scope.branchId)),
    extensionId: descriptor.id,
  };
}
function quarantined(row, digest) {
  return !!digest && !!row?.quarantinedDigests?.includes(digest);
}
function assertNotQuarantined(row, digest) {
  if (quarantined(row, digest)) policy.fail('extension_version_quarantined', 403);
}
// Only a current, approved installation can become a recovery candidate.
function approvedDigest(row) {
  return row.enabled &&
    !quarantined(row, row.packageDigest) &&
    row.accessConsent?.packageDigest === row.packageDigest &&
    !row.accessConsent?.revoked
    ? row.packageDigest || null
    : null;
}
function valid(descriptor, grant) {
  return !!(
    descriptor.accessPolicy &&
    grant &&
    !grant.revoked &&
    grant.packageDigest === descriptor.packageDigest &&
    grant.policyDigest === policy.digest(descriptor.accessPolicy) &&
    Array.isArray(grant.permissions) &&
    grant.permissions.length <= descriptor.accessPolicy.permissions.length &&
    new Set(grant.permissions).size === grant.permissions.length &&
    grant.permissions.every(
      (id) => typeof id === 'string' && descriptor.accessPolicy.permissions.some((p) => p.id === id)
    ) &&
    descriptor.accessPolicy.permissions.every(
      (p) => !p.required || grant.permissions.includes(p.id)
    )
  );
}
// A pending decision belongs to one access revision. A later change to
// current access must not let the older decision restore removed privileges.
function pendingGrant(descriptor, row) {
  const grant = row?.pendingAccessConsent;
  if (
    !grant ||
    quarantined(row, descriptor.packageDigest) ||
    !Number.isSafeInteger(row.accessRevision) ||
    row.accessRevision <= 0 ||
    grant.revision !== row.accessRevision ||
    !valid(descriptor, grant)
  )
    return;
  return grant;
}
function authorize(descriptor, installation, required = []) {
  assertNotQuarantined(installation, descriptor.packageDigest);
  // A signed withdrawal can arrive after startup or while a command is waiting.
  // Keep the management and recovery routes outside this execution check.
  if (descriptor.assertRelease) descriptor.assertRelease();
  else
    require('./extension-release-review').assertAllowed({
      root: process.env.POSNIC_EXTENSIONS_ROOT,
      id: descriptor.id,
      packageDigest: descriptor.packageDigest,
      sha256: installation?.accessConsent?.archiveReview?.sha256,
    });
  if (!descriptor.accessPolicy) {
    if (installation?.accessConsent) policy.fail('extension_access_downgrade_denied', 403);
    return; // Deliberate compatibility for existing provisioned legacy installations only.
  }
  if (!valid(descriptor, installation?.accessConsent))
    policy.fail('extension_access_approval_required', 403);
  if (required.some((id) => !installation.accessConsent.permissions.includes(id)))
    policy.fail('extension_access_not_granted', 403);
}
function authorizeStaff(user, required) {
  const allowed = require('../utils/branch-access').allowed;
  const modules = {
    products: 'items',
    listings: 'items',
    stock: 'items',
    prices: 'items',
    orders: 'sales',
    sales: 'sales',
    customers: 'customers',
    reports: 'reports',
    payments: 'sales',
    documents: 'sales',
    hardware: 'sales',
    state: 'extensions',
    background: 'extensions',
  };
  for (const permission of required) {
    const [resource, action] = permission.split('.');
    if (
      !allowed(
        user,
        modules[resource] || 'extensions',
        ['read'].includes(action) ? 'read' : 'write'
      )
    )
      policy.fail('extension_resource_staff_permission_required', 403);
  }
}
async function assertCurrent(db, scope, descriptor, required) {
  const row = await db
    .collection('extension_installations')
    .findOne({ ...key(scope, descriptor), packageDigest: descriptor.packageDigest, enabled: true });
  if (!row) policy.fail('extension_access_revoked', 403);
  const namespace = await db
    .collection('extension_namespaces')
    .findOne(key(scope, descriptor), { projection: { lifecycle: 1 } });
  if (namespace?.lifecycle?.enabled === false || namespace?.lifecycle?.installed === false)
    policy.fail('extension_access_revoked', 403);
  authorize(descriptor, row, required);
  return row;
}
async function save(
  db,
  scope,
  descriptor,
  actor,
  input,
  {
    pending = false,
    sharedPlan,
    reviewedSource,
    selectionDigest,
    archiveReview,
    assignment,
    beforeWrite,
  } = {}
) {
  if (!descriptor.accessPolicy) policy.fail('extension_access_legacy_migration_required', 409);
  if (!actor?.permissions?.includes('manage') || !/^[a-f0-9]{24}$/i.test(actor.userId || ''))
    policy.fail('extension_access_manager_required', 403);
  if (
    input?.packageDigest !== descriptor.packageDigest ||
    input?.policyDigest !== policy.digest(descriptor.accessPolicy)
  )
    policy.fail('extension_access_review_stale', 409);
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
    policy.fail('extension_access_revision_required');
  if (input.revoke !== undefined && input.revoke !== true)
    policy.fail('extension_access_selection_invalid');
  if (pending && input.revoke) policy.fail('extension_access_selection_invalid');
  const selected = input.revoke ? [] : policy.selection(descriptor.accessPolicy, input.permissions);
  const filter = key(scope, descriptor),
    installations = db.collection('extension_installations');
  const before = await installations.findOne(filter);
  if (!input.revoke) assertNotQuarantined(before, descriptor.packageDigest);
  const revision = before?.accessRevision || 0;
  if (revision !== input.expectedRevision) policy.fail('extension_access_revision_conflict', 409);
  // Never silently truncate consent history. Administrative archival is a separate operation.
  if ((before?.accessHistory?.length || 0) >= 256)
    policy.fail('extension_access_audit_archive_required', 409);
  if (!pending && (!before?.enabled || before.packageDigest !== descriptor.packageDigest))
    policy.fail('extension_access_not_installed', 403);
  const grant = {
    packageDigest: descriptor.packageDigest,
    policyDigest: policy.digest(descriptor.accessPolicy),
    permissions: selected,
    ...(pending && selectionDigest ? { selectionDigest } : {}),
    ...(pending && assignment ? { assignment } : {}),
    ...(pending && archiveReview ? { archiveReview } : {}),
    ...(pending && sharedPlan ? { sharedPlan, reviewedSource: reviewedSource === true } : {}),
    approvedBy: actor.userId,
    approvedAt: new Date(),
    revision: revision + 1,
    revoked: input.revoke === true,
  };
  const change = {
    $set: {
      [pending ? 'pendingAccessConsent' : 'accessConsent']: grant,
      accessRevision: revision + 1,
    },
    $push: {
      accessHistory: {
        ...grant,
        ...(!pending &&
          before?.pendingAccessConsent && {
            supersededPendingApproval: true,
          }),
        event: input.revoke
          ? 'access-revoked'
          : pending
            ? 'installation-approved'
            : 'access-approved',
      },
    },
  };
  if (!pending && (input.revoke || before?.pendingAccessConsent))
    change.$unset = { pendingAccessConsent: '' };
  // Recheck the operator after the last asynchronous installation read.
  if (beforeWrite) await beforeWrite();
  let result;
  if (before)
    result = await installations.updateOne(
      {
        ...filter,
        ...(!input.revoke && { quarantinedDigests: { $ne: descriptor.packageDigest } }),
        accessRevision: before.accessRevision === undefined ? { $exists: false } : revision,
      },
      change
    );
  else {
    const crypto = require('node:crypto');
    const _id = crypto
      .createHash('sha256')
      .update(`${filter.license}:${filter.branch_id}:${descriptor.id}`)
      .digest('hex');
    try {
      await installations.insertOne({
        _id,
        ...filter,
        enabled: false,
        accessRevision: 1,
        pendingAccessConsent: grant,
        accessHistory: [{ ...grant, event: 'installation-approved' }],
      });
      result = { matchedCount: 1 };
    } catch (e) {
      if (e.code !== 11000) throw e;
      policy.fail('extension_access_revision_conflict', 409);
    }
  }
  if (result.matchedCount !== 1) policy.fail('extension_access_revision_conflict', 409);
  if (!pending && !selected.includes('background.run'))
    require('./extension-desktop-grants').revokeForScope(db, scope, descriptor.id);
  return { revision: revision + 1, permissions: selected };
}
async function cancelPending(db, scope, request, actorId, expectedRevision, assertCurrent) {
  const filter = key(scope, { id: request.id }),
    row = await db.collection('extension_installations').findOne(filter);
  assertCurrent?.();
  if (expectedRevision !== undefined && expectedRevision !== row?.accessRevision)
    policy.fail('extension_access_revision_conflict', 409);
  if (
    !row?.pendingAccessConsent ||
    row.pendingAccessConsent.packageDigest !== request.packageDigest
  )
    return;
  if ((row.accessHistory?.length || 0) >= 256)
    policy.fail('extension_access_audit_archive_required', 409);
  const result = await db.collection('extension_installations').updateOne(
    {
      ...filter,
      accessRevision: row.accessRevision,
      'pendingAccessConsent.packageDigest': request.packageDigest,
    },
    {
      $unset: { pendingAccessConsent: '' },
      $inc: { accessRevision: 1 },
      $push: {
        accessHistory: {
          event: 'installation-cancelled',
          packageDigest: request.packageDigest,
          approvedBy: actorId,
          approvedAt: new Date(),
          revision: row.accessRevision + 1,
        },
      },
    }
  );
  if (result.matchedCount !== 1) policy.fail('extension_access_revision_conflict', 409);
}
function routeRequirements(descriptor, req) {
  if (!descriptor.accessPolicy) return [];
  if (req.method === 'POST' && req.path === '/external-sales') return ['sales.import'];
  const route = `${req.method} ${req.path}`;
  const fixed = {
    'GET /capabilities': [],
    'GET /view': [],
    'GET /state': ['state.read'],
    'GET /catalogue': ['products.read'],
    'GET /sales': ['reports.read'],
    'GET /sales-report': ['reports.read'],
    'POST /receipt': ['documents.read'],
    'POST /cash-drawer': ['hardware.drawer'],
    'POST /product-measurements': ['products.metadata.write'],
  };
  if (Object.hasOwn(fixed, route)) return fixed[route];
  if (route === 'POST /entity-context') {
    const slot = require('./extension-entity-contributions').slots[req.body?.slot];
    if (!slot || !descriptor.entityContributions?.some((row) => row.slot === req.body?.slot))
      policy.fail('extension_entity_contribution_undeclared', 403);
    return [slot.permission];
  }
  if (route === 'POST /host-action') {
    const actions = {
      exportReport: ['reports.export'],
      document: ['documents.read', 'documents.print'],
      download: ['documents.read'],
      receipt: ['documents.read', 'documents.print'],
    };
    if (!Object.hasOwn(actions, req.body?.action))
      policy.fail('extension_access_operation_undeclared', 403);
    return actions[req.body.action];
  }
  if (route === 'POST /connector' || route === 'POST /commands') {
    const connector = route === 'POST /connector';
    const required =
      descriptor.accessPolicy[connector ? 'connectorOperations' : 'commands'][
        connector ? req.body?.operation : req.body?.command?.type
      ];
    if (!required) policy.fail('extension_access_operation_undeclared', 403);
    return connector ? required : ['state.write', ...required];
  }
  if (route === 'GET /connector-context') {
    if (req.query.resource === 'authorization' && req.query.operation) {
      const required = descriptor.accessPolicy.connectorOperations[req.query.operation];
      if (!required) policy.fail('extension_access_operation_undeclared', 403);
      return ['background.run', ...required];
    }
    const resources = {
      state: ['state.read'],
      products: ['products.read'],
      'product-identities': ['products.read'],
      parcels: ['products.read'],
      'comparison-products': ['products.read', 'stock.read'],
      'publication-prices': ['products.read', 'prices.read'],
      authorization: [],
    };
    if (!Object.hasOwn(resources, req.query.resource))
      policy.fail('extension_access_operation_undeclared', 403);
    return ['background.run', ...resources[req.query.resource]];
  }
  // Recovery has a separate effect-time gate; it may not bypass current consent.
  if (route === 'POST /recover') return ['state.write'];
  policy.fail('extension_access_operation_undeclared', 403);
}
const effectPermissions = {
  'payment.open': ['payments.collect'],
  'payment.prepare': ['payments.collect'],
  'payment.split': ['payments.collect'],
  'payment.cash': ['payments.collect'],
  'payment.external-card': ['payments.collect'],
  'payment.cancel': ['payments.collect'],
  'stock.debit': ['stock.write'],
  'stock.return': ['stock.write'],
  'stock.clear': ['stock.write'],
};
function guardedExecutor(executor, db, extension) {
  if (!extension.descriptor.accessPolicy) return executor;
  return {
    ...executor,
    authorizeCommand: async (command) => {
      const required = extension.descriptor.accessPolicy.commands[command?.type];
      if (!required) policy.fail('extension_access_operation_undeclared', 403);
      await assertCurrent(db, extension.scope, extension.descriptor, ['state.write', ...required]);
    },
    prepareContext: async (context) => {
      await assertCurrent(
        db,
        extension.scope,
        extension.descriptor,
        context.resources?.length ? ['products.read'] : []
      );
      return executor.prepareContext ? executor.prepareContext(context) : {};
    },
    executeEffect: async (context, effect) => {
      const required = effectPermissions[effect?.kind];
      if (!required) policy.fail('extension_access_effect_undeclared', 403);
      await assertCurrent(db, extension.scope, extension.descriptor, required);
      return executor.executeEffect(context, effect);
    },
  };
}
module.exports = {
  key,
  quarantined,
  assertNotQuarantined,
  approvedDigest,
  valid,
  pendingGrant,
  authorize,
  authorizeStaff,
  assertCurrent,
  save,
  cancelPending,
  routeRequirements,
  guardedExecutor,
};
