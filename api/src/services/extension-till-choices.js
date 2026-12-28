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
    .filter((r) => /^[a-f0-9]{64}$/.test(r._id))
    .map((r) => ({ id: r._id, name: r.name, seenAt: r.seenAt }));
}
async function list(db, scope) {
  if (!enabled()) return;
  const rows = await collection(db).find(scopeKey(scope)).limit(501).toArray();
  if (rows.length > 500) fail('Too many assignments to review together.');
  const tills = await inventory(db, scope);
  const reports = await db
    .collection('extension_till_status')
    .find({
      branchId: String(scope.branchId),
      till: { $in: tills.map((t) => t.id) },
      extensionId: { $in: rows.filter((r) => r.assigned).map((r) => r.extensionId) },
    })
    .sort({ reportedAt: -1 })
    .limit(1000)
    .toArray();
  return {
    tills,
    branchId: String(scope.branchId),
    branch: scope.branch.branch_name || String(scope.branchId),
    items: rows.map(({ extensionId: id, revision, assigned, version, releaseId, targets }) => ({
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
            r.extensionId === id &&
            r.ownerRevision === revision &&
            (!targets || targets.includes(r.till))
        )
        .map(({ till, state, connector, reportedAt }) => ({ till, state, connector, reportedAt })),
    })),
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
    if (
      !assigned ||
      !Array.isArray(input.targets) ||
      !input.targets.length ||
      input.targets.length > 100 ||
      new Set(input.targets).size !== input.targets.length ||
      input.targets.some((v) => typeof v !== 'string' || !/^[a-f0-9]{64}$/.test(v))
    )
      fail('Select between one and 100 distinct linked tills.', 422);
    const eligible = new Set((await inventory(db, scope)).map((t) => t.id));
    if (input.targets.some((v) => !eligible.has(v)))
      fail('The linked tills changed. Refresh the marketplace.');
    targets = input.targets.slice().sort();
  }
  let version = prior?.version;
  if (assigned) {
    const installation = await db.collection('extension_installations').findOne(
      require('./extension-access').key(scope, { id }),
      { projection: { extensionId: 1, quarantinedDigests: 1 } }
    );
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
