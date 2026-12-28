'use strict';
const crypto = require('node:crypto');
const semver = require('semver');
const { ObjectId } = require('mongodb');
const feed = require('../../../src/extension-update-feed');
const access = require('./extension-access');
const queue = require('./extension-install-queue');
const runtime = require('./extension-runtime');
const { readExtensionArchive, MAX_ARCHIVE_BYTES } = require('./extension-archive');
const { stageExtensionArchive } = require('./extension-installation');

const validId = (value) => typeof value === 'string' && /^[a-z][a-z0-9.-]{2,99}$/.test(value);
const validScope = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const collection = (db) => db.collection('extension_device_assignments');
async function required(db, scope, id) {
  return Boolean(await collection(db).findOne({ ...access.key(scope, { id }), mode: 'required' }));
}
function assertAvailable(row) {
  if (
    row &&
    ((row.kitExpiresAt && row.kitExpiresAt <= Date.now()) ||
      (require('./extension-release-review').approvals() || []).some(
        (r) => r.status === 'blocked' && r.sha256 === row.releaseId
      ))
  )
    throw Object.assign(Error('Refresh the assignment before installing this release.'), {
      status: 409,
    });
}
async function assertPinned(db, scope, descriptor) {
  const row = await collection(db).findOne({ ...access.key(scope, descriptor), mode: 'required' });
  assertAvailable(row);
  if (row && (!row.packageDigest || row.packageDigest !== descriptor.packageDigest))
    throw Object.assign(Error('Only the version assigned by Posnic may be installed.'), {
      status: 409,
    });
}
async function pending(db, scope) {
  const rows = await collection(db)
    .find({
      license: scope.license,
      branch_id: scope.branchId,
      mode: { $in: ['required', 'recommended'] },
    })
    .limit(100)
    .toArray();
  return rows.map(({ extensionId: id, mode, state, version }) => ({ id, mode, state, version }));
}
async function review(db, scope, id) {
  if (!validId(id)) throw Error('invalid_assignment');
  const key = access.key(scope, { id });
  const row = await collection(db).findOne({ ...key, mode: 'required', state: 'needs-approval' });
  if (!row?.packageDigest || !row.accessReview) throw Error('assignment_unavailable');
  assertAvailable(row);
  const installed = await db.collection('extension_installations').findOne(key);
  return {
    id,
    version: row.version,
    packageDigest: row.packageDigest,
    accessReview: row.accessReview,
    accessRevision: installed?.accessRevision || 0,
  };
}
async function reconcile(db, row, source, config) {
  const { extensionId: id, license, branchId, mode, revision, releaseId } = row;
  if (
    !validId(id) ||
    !validScope(license) ||
    !validScope(branchId) ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !['optional', 'required', 'recommended'].includes(mode)
  )
    throw Error('invalid_assignment');
  const scope = { license: new ObjectId(license), branchId: new ObjectId(branchId) };
  if (!(await db.collection('branches').findOne({ _id: scope.branchId, license: scope.license })))
    throw Error('branch_not_linked');
  const key = access.key(scope, { id });
  const _id = JSON.stringify([license, branchId, id]);
  const previous = await collection(db).findOne({ _id });
  if (
    previous &&
    (previous.revision > revision ||
      (previous.revision === revision &&
        (previous.mode !== mode || previous.releaseId !== releaseId)))
  )
    return 'conflict';
  const save = async (state, details = {}) => {
    const value = { _id, ...key, mode, revision, state, releaseId, ...details };
    if (source.kitExpiresAt) value.kitExpiresAt = source.kitExpiresAt;
    const result = await collection(db).replaceOne({ _id, revision: { $lte: revision } }, value, {
      upsert: true,
    });
    if (!result.matchedCount && !result.upsertedCount) throw Error('assignment_changed');
    return state;
  };
  if (mode !== 'required') return save(mode);
  if (!row.catalogue) return save('unavailable');
  const catalogue = feed.verify(row.catalogue, source.publicKey);
  const entry = catalogue.extensions.find((item) => item.id === id && item.sha256 === releaseId);
  if (
    !entry ||
    !semver.satisfies(
      process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
      entry.posnicVersions
    )
  )
    return save('unavailable');
  const { version } = entry;
  if (
    (source.offlineBytes
      ? entry.allowOfflineKit !== true
      : !source.authorization ||
        entry.url !==
          new URL(
            '/v1/extension-releases/' + id + '/' + releaseId + '/bundle',
            source.authorization.url
          ).href) ||
    (require('./extension-release-review').approvals() || []).some(
      (r) => r.status === 'blocked' && r.sha256 === releaseId
    )
  )
    return save('unavailable', { version });
  const installed = await db.collection('extension_installations').findOne(key);
  const namespace = await db
    .collection('extension_namespaces')
    .findOne(key, { projection: { lifecycle: 1 } });
  if (namespace?.lifecycle?.enabled === false || namespace?.lifecycle?.installed === false)
    return save('disabled', { version });
  if (
    installed?.enabled &&
    installed.version === version &&
    runtime.get(id)?.packageDigest === installed.packageDigest &&
    previous?.releaseId === releaseId &&
    previous.packageDigest === installed.packageDigest
  )
    return save('installed', { version, packageDigest: installed.packageDigest });
  if (
    installed?.version &&
    semver.valid(installed.version) &&
    semver.gt(installed.version, version)
  )
    return save('conflict', { version });
  if (
    previous?.releaseId === releaseId &&
    !source.offlineBytes &&
    previous.state === 'needs-approval' &&
    !installed?.pendingAccessConsent &&
    !installed?.enabled
  )
    return save('needs-approval', {
      version,
      packageDigest: previous.packageDigest,
      accessReview: previous.accessReview,
    });
  const bytes =
    source.offlineBytes ||
    (await feed.download(entry.url, MAX_ARCHIVE_BYTES, undefined, source.authorization));
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== releaseId)
    return save('unavailable', { version });
  const verified = await readExtensionArchive(bytes, {
    ...config,
    capabilities: runtime.capabilities,
  });
  if (
    verified.metadata.id !== id ||
    verified.metadata.version !== version ||
    !verified.metadata.accessPolicy
  )
    return save('unavailable', { version });
  const packageDigest = verified.packageDigest;
  if (installed?.quarantinedDigests?.includes(packageDigest))
    return save('quarantined', { version });
  const staged = await stageExtensionArchive(bytes, config);
  if (
    installed?.enabled &&
    runtime.get(id)?.packageDigest === packageDigest &&
    installed.packageDigest === packageDigest
  )
    return save('installed', { version, packageDigest });
  const descriptor = {
    ...require('./extension-package-loader').loadVerifiedDirectory(
      staged.directory,
      config.publicKey
    ).descriptor,
    packageDigest,
  };
  if (
    !access.valid(descriptor, installed?.pendingAccessConsent) &&
    !access.valid(descriptor, installed?.accessConsent)
  )
    return save('needs-approval', { version, packageDigest, accessReview: staged.accessReview });
  const queued = queue.read(config.root);
  if (installed?.pendingAccessConsent?.sharedPlan) {
    if (queued?.sharedPlan === installed.pendingAccessConsent.sharedPlan &&
        queued.packageDigest === packageDigest && queued.id === id)
      return save('queued', { version, packageDigest });
    return save('needs-approval', { version, packageDigest, accessReview: staged.accessReview });
  }
  if (queued)
    return save(
      queued.id === id &&
        queued.packageDigest === packageDigest &&
        queued.license === license &&
        queued.branchId === branchId
        ? 'queued'
        : 'conflict',
      { version, packageDigest }
    );
  await queue.queue({
    ...config,
    id,
    version,
    scope,
    beforeQueue: async (candidate) => {
      if (candidate.packageDigest !== packageDigest) throw Error('assignment_changed');
      return { reviewedSource: await queue.checkSource(db, scope, id, packageDigest) };
    },
  });
  return save('queued', { version, packageDigest });
}
async function sync(db, fetcher = fetch) {
  if (
    process.platform !== 'win32' ||
    process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1' ||
    !process.env.POSNIC_EXTENSION_CLOUD_CONFIG
  )
    return;
  const source = feed.configuration();
  if (!source.authorization) return;
  const config = queue.configuration();
  const base = new URL(source.authorization.url);
  if (
    base.protocol !== 'https:' ||
    base.pathname !== '/v1/extension-releases/catalogue' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw Error('gateway_invalid');
  const headers = {
    authorization: 'Bearer ' + source.authorization.token,
    'content-type': 'application/json',
  };
  const request = (name, options) =>
    fetcher(new URL('/v1/extension-releases/' + name, base), {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      ...options,
    });
  const response = await request('assignments', { method: 'GET' });
  if (!response.ok) throw Error('policy_unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1000000) throw Error('policy_limit');
    chunks.push(Buffer.from(chunk));
  }
  const { assignments } = JSON.parse(Buffer.concat(chunks));
  if (!Array.isArray(assignments) || assignments.length > 500) throw Error('policy_limit');
  for (const row of assignments) {
    try {
      const state = await reconcile(db, row, source, config);
      const report = await request('reports', {
        method: 'POST',
        body: JSON.stringify({
          branchId: row.branchId,
          extensionId: row.extensionId,
          revision: row.revision,
          state,
        }),
      });
      await report.body?.cancel();
      if (!report.ok) throw Error('report_unavailable');
    } catch {
      // eslint-disable-next-line no-console
      console.warn('[Extensions] Assignment pending. Existing installation retained.');
    }
  }
}
module.exports = { required, pending, review, reconcile, sync, assertPinned };
