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
function fingerprint(rows, target, from) {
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
  return createHash('sha256')
    .update(JSON.stringify([target.id, target.packageDigest, from, identities]))
    .digest('hex');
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
async function inspect(db, scope, target) {
  const rows = affected(
    await db.collection('extension_installations').find({ extensionId: target.id }).toArray()
  );
  const own = rows.find(
    (r) =>
      String(r.license) === String(scope.license) && String(r.branch_id) === String(scope.branchId)
  );
  if (!rows.some((r) => r !== own && r.packageDigest !== target.packageDigest)) return;
  // New branches can join after the installed branches agree on a common version.
  if (!own || rows.some((r) => r.packageDigest !== own.packageDigest)) conflict();
  const plan = fingerprint(rows, target, own.packageDigest);
  return {
    plan,
    branch: scope.branch?.branch_name || String(scope.branchId),
    count: rows.length,
    waiting: rows.filter((row) => !approved(row, plan, target)).length,
    approved: approved(own, plan, target),
  };
}
async function attach(req, result) {
  if (result.accessReview) {
    const shared = await inspect(req.db, req.installScope, result);
    if (shared) result.shared = shared;
  }
  return result;
}
// Invoked under the activation lock. A journal may already have promoted some
// grants. Only the exact same cohort and release may finish that transition.
async function verify(db, installations, target, plan, scope, journal) {
  const rows = affected(installations);
  const from = journal?.previousDigest || rows[0]?.packageDigest;
  if (
    !target.accessPolicy ||
    !rows.some(
      (r) => String(r.license) === scope.license && String(r.branch_id) === scope.branchId
    ) ||
    fingerprint(rows, target, from) !== plan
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
    await require('./extension-device-policy').assertPinned(db, branch, target);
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
