'use strict';
const marketplace = require('./extension-marketplace');
const enabled = () =>
  process.env.POSNIC_EXTENSION_ASSIGN_TILLS === '1' &&
  process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1' &&
  !process.env.POSNIC_EXTENSION_KIT_DIR;
function fail(message, status = 409) {
  throw Object.assign(Error(message), { status });
}
const collection = (db) => db.collection('extension_till_choices');
function scopeKey(scope) {
  return { license: String(scope.license), branchId: String(scope.branchId) };
}
async function inventory(db, scope) {
  const { license, branchId } = scopeKey(scope);
  const rows = await db
    .collection('extension_till_inventory')
    .find(
      {
        scopes: license + ':' + branchId,
        seenAt: { $gt: new Date(Date.now() - 30 * 86400000) },
      },
      { projection: { _id: 1, name: 1, seenAt: 1 } }
    )
    .sort({ name: 1, _id: 1 })
    .limit(501)
    .toArray();
  if (rows.length > 500) fail('Too many linked tills to review together.');
  return rows
    .filter((r) => typeof r._id === 'string' && /^[a-f0-9]{64}$/.test(r._id))
    .map((r) => ({ id: r._id, name: r.name, seenAt: r.seenAt }));
}
// Treat persisted diagnostics as untrusted, including legacy values. A
// registration can remain active long after its last assignment report.
const deliveryStates = new Set([
  'installed',
  'queued',
  'needs-approval',
  'unavailable',
  'quarantined',
  'disabled',
  'recommended',
  'optional',
  'conflict',
]);
const connectorStates = new Set([
  'running',
  'restarting',
  'stopped',
  'failed',
  'disabled',
  'setup-required',
  'version-mismatch',
  'unknown',
]);
function validTargets(targets) {
  return (
    Array.isArray(targets) &&
    targets.length > 0 &&
    targets.length <= 100 &&
    new Set(targets).size === targets.length &&
    targets.every((value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  );
}
async function list(db, scope) {
  if (!enabled()) return;
  const rows = await collection(db)
    .find(scopeKey(scope), {
      projection: {
        _id: 0,
        extensionId: 1,
        revision: 1,
        assigned: 1,
        version: 1,
        releaseId: 1,
        targets: 1,
      },
    })
    .limit(501)
    .toArray();
  if (rows.length > 500) fail('Too many assignments to review together.');
  const tills = await inventory(db, scope);
  const { license, branchId } = scopeKey(scope);
  const now = new Date();
  const cutoff = new Date(now.getTime() - 30 * 86400000);
  const linked = new Set(tills.map((t) => t.id));
  const reports = await db
    .collection('extension_till_status')
    .find(
      {
        license,
        branchId,
        till: { $in: [...linked] },
        extensionId: { $in: rows.filter((r) => r.assigned).map((r) => r.extensionId) },
        reportedAt: { $gt: cutoff, $lte: now },
      },
      {
        projection: {
          _id: 0,
          license: 1,
          branchId: 1,
          till: 1,
          extensionId: 1,
          ownerRevision: 1,
          state: 1,
          connector: 1,
          reportedAt: 1,
        },
      }
    )
    .sort({ reportedAt: -1 })
    .limit(1000)
    .toArray();
  return {
    tills,
    branchId: String(scope.branchId),
    branch: scope.branch.branch_name || String(scope.branchId),
    items: rows.map(({ extensionId: id, revision, assigned, version, releaseId, targets }) => {
      if (targets != null && !validTargets(targets)) {
        return {
          id,
          revision,
          assigned,
          version,
          releaseId,
          selectionInvalid: true,
          targets: [],
          selectedCount: 0,
          reports: [],
        };
      }
      return {
        id,
        revision,
        assigned,
        version,
        releaseId,
        targets: targets?.map((key) => tills.find((t) => t.id === key)?.id).filter(Boolean) ?? null,
        selectedCount: targets?.length,
        reports: reports
          .filter(
            (r) =>
              assigned === true &&
              r.license === license &&
              r.branchId === branchId &&
              linked.has(r.till) &&
              r.reportedAt instanceof Date &&
              r.reportedAt > cutoff &&
              r.reportedAt <= now &&
              deliveryStates.has(r.state) &&
              (r.connector == null ||
                (r.state === 'installed' && connectorStates.has(r.connector))) &&
              r.extensionId === id &&
              r.ownerRevision === revision &&
              (!targets || targets.includes(r.till))
          )
          .map(({ till, state, connector, reportedAt }) => ({
            till,
            state,
            connector,
            reportedAt,
          })),
      };
    }),
  };
}
async function choose(db, scope, actor, input) {
  if (!enabled()) fail('Till assignment is unavailable on this host.', 403);
  const { id, revision, assigned, releaseId } = input || {};
  if (
    typeof id !== 'string' ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(id) ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof assigned !== 'boolean' ||
    typeof releaseId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(releaseId) ||
    !/^[a-f0-9]{24}$/i.test(actor) ||
    input.branchId !== String(scope.branchId) ||
    input.mode !== undefined
  )
    fail('Check the branch, release and assignment.', 422);
  const key = scopeKey(scope),
    _id = JSON.stringify([key.license, key.branchId, id]);
  const rows = collection(db),
    prior = await rows.findOne({ _id });
  if (
    (prior?.revision || 0) !== revision ||
    (!assigned && (!prior?.assigned || prior.releaseId !== releaseId))
  )
    fail('Assignment changed. Refresh the marketplace.');
  if (revision >= 256) fail('Archive assignment history before making further changes.');
  let targets = null;
  if (input.targets !== undefined && input.targets !== null) {
    if (!assigned || !validTargets(input.targets))
      fail('Select between one and 100 distinct linked tills.', 422);
    const eligible = new Set((await inventory(db, scope)).map((t) => t.id));
    if (input.targets.some((v) => !eligible.has(v)))
      fail('The linked tills changed. Refresh the marketplace.');
    targets = input.targets.slice().sort();
  }
  let version = prior?.version;
  if (assigned) {
    const installation = await db
      .collection('extension_installations')
      .findOne(require('./extension-access').key(scope, { id }), {
        projection: { extensionId: 1, quarantinedDigests: 1 },
      });
    const history = installation ? [installation] : [];
    const entry = (await marketplace.browse(new Set(), history)).find(
      (item) => item.id === id && item.sha256 === releaseId
    );
    if (entry?.quarantined)
      fail('This release was rolled back in this branch. Choose a different release.');
    if (!entry || entry.blocked || !entry.compatible)
      fail('Refresh and review an available signed release.');
    await marketplace.verifyDelivery(entry, installation);
    version = entry.version;
  }
  const event = {
    actor,
    targets,
    assigned,
    releaseId,
    version,
    revision: revision + 1,
    changedAt: new Date(),
  };
  try {
    const saved = await rows.updateOne(
      { _id, revision: revision || { $exists: false } },
      { $set: { ...key, extensionId: id, ...event }, $push: { history: event } },
      { upsert: !prior }
    );
    if (!saved.matchedCount && !saved.upsertedCount)
      fail('Assignment changed. Refresh the marketplace.');
  } catch (e) {
    if (e.code === 11000) fail('Assignment changed. Refresh the marketplace.');
    throw e;
  }
  return {
    id,
    assigned,
    targets,
    selectedCount: targets?.length,
    releaseId,
    version,
    revision: revision + 1,
  };
}
module.exports = { enabled, list, choose };
