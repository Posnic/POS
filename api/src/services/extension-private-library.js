'use strict';
// Registry-side service. Use a dedicated registry database, not a shop's POS
// database. actor.id must come from verified Posnic account authentication.
const crypto = require('node:crypto');
const fail = () => {
  throw Object.assign(new Error('extension_library_unavailable'), { status: 404 });
};
const valid = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
async function initializeLibrary(db) {
  await db
    .collection('library_memberships')
    .createIndex({ organizationId: 1, userId: 1 }, { unique: true });
  await db
    .collection('library_entitlements')
    .createIndex({ organizationId: 1, extensionId: 1 }, { unique: true });
  await db
    .collection('library_download_tickets')
    .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
}
async function membership(db, actor, organizationId) {
  if (!valid(actor?.id) || !valid(organizationId)) fail();
  const member = await db.collection('library_memberships').findOne({
    organizationId,
    userId: actor.id,
    status: 'active',
  });
  if (!member) fail();
}
function inAudience(release, organizationId) {
  return (
    release?.visibility === 'public' ||
    (release?.visibility === 'private' &&
      Array.isArray(release.organizations) &&
      release.organizations.includes(organizationId))
  );
}
function granted(entitlement, releaseId) {
  return Array.isArray(entitlement?.releaseIds) && entitlement.releaseIds.includes(releaseId);
}
async function releaseAccess(db, actor, organizationId, releaseId, kind) {
  await membership(db, actor, organizationId);
  if (typeof releaseId !== 'string' || !valid(releaseId) || !['package', 'source'].includes(kind))
    fail();
  const release = await db
    .collection('library_releases')
    .findOne({ _id: String(releaseId), status: 'approved' });
  if (!inAudience(release, organizationId)) fail();
  const entitlement = await db.collection('library_entitlements').findOne({
    organizationId,
    extensionId: release.extensionId,
    status: 'active',
  });
  // Exact release grants avoid interpreting a maintenance expiry as expiry of
  // a version already purchased. New-release eligibility is handled at grant.
  if (!granted(entitlement, releaseId) || (kind === 'source' && entitlement.sourceAccess !== true))
    fail();
  const artifact = release.artifacts?.[kind];
  if (
    !artifact ||
    typeof artifact.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(artifact.sha256 || '') ||
    !Number.isSafeInteger(artifact.bytes) ||
    artifact.bytes < 1 ||
    artifact.bytes > 100 * 1024 * 1024
  )
    fail();
  return { release, artifact };
}
async function listReleases(db, actor, organizationId) {
  await membership(db, actor, organizationId);
  const entitlements = await db
    .collection('library_entitlements')
    .find({ organizationId, status: 'active' })
    .limit(500)
    .toArray();
  const ids = [
    ...new Set(
      entitlements.flatMap((row) => (Array.isArray(row.releaseIds) ? row.releaseIds : []))
    ),
  ]
    .filter(valid)
    .slice(0, 1000);
  const releases = await db
    .collection('library_releases')
    .find({
      _id: { $in: ids },
      status: 'approved',
      $or: [{ visibility: 'public' }, { visibility: 'private', organizations: organizationId }],
    })
    .sort({ _id: 1 })
    .limit(1000)
    .toArray();
  return releases
    .filter(
      (row) =>
        inAudience(row, organizationId) &&
        entitlements.some(
          (grant) => grant.extensionId === row.extensionId && granted(grant, row._id)
        )
    )
    .map((row) => ({
      id: row._id,
      extensionId: row.extensionId,
      version: row.version,
      displayName: row.displayName,
      sourceAvailable:
        !!row.artifacts?.source &&
        entitlements.some(
          (grant) =>
            grant.extensionId === row.extensionId &&
            grant.sourceAccess === true &&
            granted(grant, row._id)
        ),
    }));
}
async function issueDownload(
  db,
  actor,
  organizationId,
  releaseId,
  kind,
  { now = new Date() } = {}
) {
  const { artifact } = await releaseAccess(db, actor, organizationId, releaseId, kind);
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + 5 * 60 * 1000);
  await db.collection('library_download_tickets').insertOne({
    _id: digest(token),
    userId: actor.id,
    organizationId,
    releaseId,
    kind,
    sha256: artifact.sha256,
    bytes: artifact.bytes,
    expiresAt,
    createdAt: now,
  });
  return { token, expiresAt };
}
async function download(db, actor, token, readBlob, { now } = {}) {
  if (!valid(actor?.id) || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) fail();
  const userId = actor.id;
  const tickets = db.collection('library_download_tickets');
  const selector = { _id: digest(token), userId };
  const ticket = await tickets.findOne({ ...selector, expiresAt: { $gt: now ?? new Date() } });
  if (!ticket || !(ticket.expiresAt instanceof Date)) fail();
  const { organizationId, releaseId, kind, sha256, bytes: size, expiresAt } = ticket;
  async function authorize() {
    if (actor.id !== userId) fail();
    const { artifact } = await releaseAccess(db, actor, organizationId, releaseId, kind);
    if (artifact.sha256 !== sha256 || artifact.bytes !== size) fail();
  }
  await authorize();
  const stored = await readBlob(sha256);
  if (!Buffer.isBuffer(stored) || stored.length !== size) fail();
  const bytes = Buffer.from(stored);
  if (digest(bytes) !== sha256) fail();
  // A slow object read can outlive approval, source access or the ticket.
  // Check the original ticket and its exact scope again before returning bytes.
  await authorize();
  const current = await tickets.findOne(
    {
      ...selector,
      organizationId,
      releaseId,
      kind,
      sha256,
      bytes: size,
      expiresAt,
    },
    { projection: { _id: 1 } }
  );
  if (!current || actor.id !== userId || !(expiresAt > (now ?? new Date()))) fail();
  // The HTTP layer must authenticate before resolution and send no-store.
  return {
    bytes,
    sha256,
    contentType: 'application/zip',
    filename: ticket.releaseId + '-' + ticket.kind + '.zip',
    cacheControl: 'private, no-store',
  };
}
module.exports = { initializeLibrary, listReleases, issueDownload, download };
