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
async function list(db, scope) {
  if (!enabled()) return;
  const rows = await collection(db).find(scopeKey(scope)).limit(501).toArray();
  if (rows.length > 500) fail('Too many assignments to review together.');
  return {
    branchId: String(scope.branchId),
    branch: scope.branch.branch_name || String(scope.branchId),
    items: rows.map(({ extensionId: id, revision, assigned, version, releaseId }) => ({
      id,
      revision,
      assigned,
      version,
      releaseId,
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
  let version = prior?.version;
  if (assigned) {
    const entry = (await marketplace.browse(new Set())).find(
      (item) => item.id === id && item.sha256 === releaseId
    );
    if (!entry || entry.blocked || !entry.compatible)
      fail('Refresh and review an available signed release.');
    version = entry.version;
  }
  const event = {
    actor,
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
  return { id, assigned, releaseId, version, revision: revision + 1 };
}
module.exports = { enabled, list, choose };
