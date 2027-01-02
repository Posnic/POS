'use strict';
const { createHash } = require('node:crypto');
const access = require('./extension-access');
const lifetime = 24 * 60 * 60 * 1000;

function conflict() {
  throw Object.assign(
    new Error(
      'Shared installations changed or approval is incomplete. Review the same release at each installed branch.'
    ),
    { status: 409, code: 'extension_shared_review_required' }
  );
}
function affected(rows) {
  return rows.filter((row) => row.enabled || row.packageDigest);
}
function fingerprint(rows, target, from, rollbackFrom) {
  const identities = rows.map((row) => String(row.license) + ':' + String(row.branch_id)).sort();
  if (
    rows.length < 2 ||
    rows.length > 100 ||
    new Set(identities).size !== rows.length ||
    !/^[a-f0-9]{64}$/.test(from) ||
    from === target.packageDigest ||
    rows.some((row) => !row.enabled || !row.packageDigest)
  )
    conflict();
  const binding = [target.id, target.packageDigest, from, identities];
  if (rollbackFrom) {
    if (rollbackFrom !== from) conflict();
    binding.push('restore');
  }
  return createHash('sha256').update(JSON.stringify(binding)).digest('hex');
}
function approved(row, plan, target) {
  const grant = row.pendingAccessConsent;
  return (
    grant?.sharedPlan === plan &&
    grant.revision === row.accessRevision &&
    !grant.revoked &&
    grant.packageDigest === target.packageDigest &&
    grant.approvedAt instanceof Date &&
    grant.approvedAt.getTime() > Date.now() - lifetime
  );
}
function assertStopped(state) {
  if (state?.lifecycle?.enabled !== false || state.lifecycle.installed === false || state.pending)
    throw Object.assign(
      new Error(
        'Disable the extension in this branch and resolve pending work before approving shared recovery.'
      ),
      { status: 409, code: 'extension_shared_stop_required' }
    );
}
async function installations(db, id) {
  return affected(
    await db.collection('extension_installations').find({ extensionId: id }).toArray()
  );
}
async function inspect(db, scope, target, rollbackFrom) {
  return inspectRows(db, scope, target, rollbackFrom, await installations(db, target.id));
}
async function inspectRows(db, scope, target, rollbackFrom, rows) {
  const own = rows.find(
    (r) =>
      String(r.license) === String(scope.license) && String(r.branch_id) === String(scope.branchId)
  );
  if (!rows.some((r) => r !== own && r.packageDigest !== target.packageDigest)) return;
  // New branches can join after the installed branches agree on a common version.
  if (!own || rows.some((r) => r.packageDigest !== own.packageDigest)) conflict();
  if (!rollbackFrom && rows.some((row) => row.previousApprovedDigest === target.packageDigest))
    throw Object.assign(new Error('Use Recovery to restore a previous shared release.'), {
      status: 409,
      code: 'extension_shared_recovery_required',
    });
  if (rollbackFrom) {
    if (own.previousApprovedDigest !== target.packageDigest)
      throw Object.assign(
        new Error('No verified prior installation for this branch. Install a signed repair.'),
        { status: 409, code: 'extension_previous_installation_required' }
      );
    assertStopped(await db.collection('extension_namespaces').findOne(access.key(scope, target)));
  }
  const plan = fingerprint(rows, target, own.packageDigest, rollbackFrom);
  return {
    plan,
    branch: scope.branch?.branch_name || String(scope.branchId),
    count: rows.length,
    waiting: rows.filter((row) => !approved(row, plan, target)).length,
    approved: approved(own, plan, target),
  };
}
// The baseline comes from the verified runtime and this branch's active grant.
// Pending consent and other branches never describe the manager's current access.
function compareAccess(row, target, registry) {
  if (!row?.enabled || !row.packageDigest || row.packageDigest === target.packageDigest) return;
  const current = registry.get(target.id);
  if (
    !current ||
    current.packageDigest !== row.packageDigest ||
    !access.valid(current, row.accessConsent)
  )
    return { unavailable: true };
  const previous = require('../../../src/extension-access-policy').review(current.accessPolicy);
  const next = target.accessReview;
  const granted = new Set(row.accessConsent.permissions);
  const changes = {
    version: current.version,
    permissions: [],
    destinations: [],
    removed: [],
    removedOrigins: [],
  };
  for (const item of next.permissions) {
    const old = previous.permissions.find((p) => p.id === item.id);
    const reasons = [];
    if (!old) reasons.push('added');
    else {
      if (!granted.has(item.id)) reasons.push('ungranted');
      if (item.required !== old.required) reasons.push(item.required ? 'required' : 'optional');
      if (item.purpose !== old.purpose) reasons.push('purpose');
    }
    if (reasons.length)
      changes.permissions.push({
        id: item.id,
        reasons,
        ...(reasons.includes('purpose') ? { previousPurpose: old.purpose } : {}),
      });
  }
  for (const item of previous.permissions)
    if (granted.has(item.id) && !next.permissions.some((p) => p.id === item.id))
      changes.removed.push(item.label);
  const destinations = next.destinations || [];
  for (const item of destinations) {
    const old = previous.destinations.find((d) => d.origin === item.origin);
    if (!old || old.purpose !== item.purpose)
      changes.destinations.push({
        origin: item.origin,
        reason: old ? 'purpose' : 'added',
        ...(old ? { previousPurpose: old.purpose } : {}),
      });
  }
  for (const item of previous.destinations)
    if (!destinations.some((d) => d.origin === item.origin))
      changes.removedOrigins.push(item.origin);
  return changes;
}
// Display only. Never narrow the cohort used to validate or commit an update.
async function reviewBranches(req, rows, plan, target) {
  const { db, user, tenantContext: context, installScope: scope } = req;
  const { ObjectId } = require('mongodb');
  const actor = user?._id || user?.id;
  if (
    !context?.validated ||
    req.isApiKey ||
    !ObjectId.isValid(actor) ||
    !require('../utils/branch-access').allowed(user, 'extensions', 'manage') ||
    String(context.licenseId) !== String(scope.license) ||
    String(context.branchId) !== String(scope.branchId)
  )
    return;
  const { activeAssignment } = require('../utils/tenant-context');
  const tenant = { license: scope.license, ...activeAssignment(scope.license) };
  const owner = require('../utils/account-authority').installationOwner(user);
  const account = await db.collection('users').findOne(
    {
      ...tenant,
      _id: new ObjectId(String(actor)),
      ...(owner ? { usertype: 'super_admin' } : { 'branch_access.branch_id': scope.branchId }),
    },
    { projection: { branch_access: 1 } }
  );
  if (!account) return;
  const assigned = new Set((account.branch_access || []).map((entry) => String(entry?.branch_id)));
  let device;
  if (process.env.POSNIC_MANAGED_PROFILE) {
    device = await require('../utils/managed-profile').assignmentFor(db);
    if (!device || !device.branches.includes(String(scope.branchId))) return;
  }
  const visible = rows.filter((row) => {
    const id = String(row.branch_id);
    return (
      String(row.license) === String(scope.license) &&
      (owner || assigned.has(id)) &&
      (!device || device.branches.includes(id))
    );
  });
  const branches = await db
    .collection('branches')
    .find(
      { ...tenant, _id: { $in: visible.map((row) => row.branch_id) } },
      { projection: { branch_name: 1 } }
    )
    .toArray();
  return branches
    .map((branch) => ({
      name: String(branch.branch_name || 'Unnamed branch'),
      current: String(branch._id) === String(scope.branchId),
      approved: approved(
        visible.find((row) => String(row.branch_id) === String(branch._id)),
        plan,
        target
      ),
    }))
    .sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
}
async function attach(req, result, registry = require('./extension-runtime')) {
  if (result.archiveReview && !result.recovery && result.packageDigest) {
    const digest = await require('./extension-github').savedSelection(
      req.db,
      req.installScope,
      result
    );
    if (digest) result.selectionDigest = digest;
  }
  if (result.accessReview) {
    const rows = await installations(req.db, result.id);
    const shared = await inspectRows(
      req.db,
      req.installScope,
      result,
      result.recovery ? result.currentDigest : undefined,
      rows
    );
    if (
      !result.recovery &&
      rows.some(
        (row) =>
          row.enabled && row.packageDigest !== result.packageDigest && !access.approvedDigest(row)
      )
    )
      result.rollbackUnavailable = true;
    const own = rows.find(
      (row) =>
        String(row.license) === String(req.installScope.license) &&
        String(row.branch_id) === String(req.installScope.branchId)
    );
    const changes = compareAccess(own, result, registry);
    if (changes) result.accessReview = { ...result.accessReview, changes };
    if (shared) {
      result.shared = shared;
      // An unavailable directory must not block recovery or expose raw installation rows.
      const branches = await reviewBranches(req, rows, shared.plan, result).catch(() => null);
      if (branches?.length) shared.branches = branches;
    }
  }
  return result;
}
// Invoked under the activation lock. A journal may already have promoted some
// grants. Only the exact same cohort and release may finish that transition.
async function verify(db, installations, target, plan, scope, journal, rollbackFrom) {
  const rows = affected(installations);
  const from = journal?.previousDigest || rows[0]?.packageDigest;
  if (
    !target.accessPolicy ||
    !rows.some(
      (r) => String(r.license) === scope.license && String(r.branch_id) === scope.branchId
    ) ||
    fingerprint(rows, target, from, rollbackFrom) !== plan
  )
    conflict();
  for (const row of rows) {
    const promoted = journal && row.packageDigest === target.packageDigest;
    const grant = promoted ? row.accessConsent : row.pendingAccessConsent;
    if (
      (!promoted && row.packageDigest !== from) ||
      !access.valid(target, grant) ||
      grant.sharedPlan !== plan ||
      grant.revision !== row.accessRevision ||
      (!journal && !approved(row, plan, target))
    )
      conflict();
    const branch = { license: row.license, branchId: row.branch_id };
    if (!(await db.collection('branches').findOne({ _id: row.branch_id, license: row.license })))
      conflict();
    if (rollbackFrom) {
      if (
        promoted
          ? !row.quarantinedDigests?.includes(rollbackFrom)
          : row.previousApprovedDigest !== target.packageDigest
      )
        conflict();
      assertStopped(
        await db.collection('extension_namespaces').findOne(access.key(branch, target))
      );
    } else await require('./extension-device-policy').assertPinned(db, branch, target);
    await require('./extension-install-queue').checkSource(
      db,
      branch,
      target.id,
      target.packageDigest,
      grant.reviewedSource
    );
  }
}
module.exports = { inspect, attach, verify, conflict };
