'use strict';

const access = require('./extension-access');
const feed = require('../../../src/extension-update-feed');
const semver = require('semver');
const digest = /^[a-f0-9]{64}$/;
const isSuggestion = (row) => row.mode === 'recommended' && !row.ownerAssigned;
const identity = (scope, id, release) =>
  JSON.stringify([String(scope.license), String(scope.branchId), id, release]);
const decisions = (db) => db.collection('extension_recommendation_choices');
function changed() {
  throw Object.assign(
    Error('This recommendation changed. Refresh Extensions and review it again.'),
    { status: 409 }
  );
}

// Never request package bytes while processing an unsolicited recommendation.
function describe(row, source) {
  if (!row.catalogue || !source.authorization || source.kitExpiresAt) return {};
  const entry = feed
    .verify(row.catalogue, source.publicKey)
    .extensions.find((item) => item.id === row.extensionId && item.sha256 === row.releaseId);
  if (
    !entry ||
    entry.url !==
      new URL(
        '/v1/extension-releases/' + row.extensionId + '/' + row.releaseId + '/bundle',
        source.authorization.url
      ).href
  )
    return {};
  return {
    version: entry.version,
    compatible: semver.satisfies(
      process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
      entry.posnicVersions
    ),
  };
}
async function present(db, scope, rows) {
  const suggestions = rows.filter(isSuggestion);
  const hidden = new Set();
  if (suggestions.length) {
    const ids = suggestions.map((row) => identity(scope, row.extensionId, row.releaseId));
    const saved = await decisions(db)
      .find({ _id: { $in: ids }, dismissed: true }, { projection: { _id: 1 } })
      .toArray();
    for (const r of saved) hidden.add(r._id);
    const installed = await db
      .collection('extension_installations')
      .find(
        {
          license: scope.license,
          branch_id: scope.branchId,
          enabled: true,
          extensionId: { $in: suggestions.map((r) => r.extensionId) },
        },
        { projection: { version: 1, extensionId: 1 } }
      )
      .toArray();
    const versions = new Map(installed.map((r) => [r.extensionId, r.version]));
    rows = rows.filter(
      (r) =>
        !isSuggestion(r) ||
        !semver.valid(r.version) ||
        !semver.valid(versions.get(r.extensionId)) ||
        semver.gt(r.version, versions.get(r.extensionId))
    );
  }
  const warning = require('./extension-release-review').installedWarnings();
  return rows.map((row) => {
    const { extensionId: id, mode, state, version, ownerAssigned, releaseId, revision } = row;
    const item = { id, mode, state, version, ...(ownerAssigned ? { ownerAssigned } : {}) };
    // Expiry stops pending changes. Preserve the recorded outcome for running,
    // disabled and quarantined packages, and leave the stored policy intact.
    if (
      row.kitExpiresAt &&
      row.kitExpiresAt <= Date.now() &&
      ['needs-approval', 'queued', 'recommended'].includes(state)
    )
      item.state = 'expired';
    if (
      ['needs-approval', 'queued', 'recommended'].includes(item.state) &&
      warning(id, row.packageDigest || row.stagingDigest, releaseId)
    )
      item.state = 'unavailable';
    if (isSuggestion(row) && digest.test(releaseId)) {
      item.suggestion = {
        releaseId,
        revision,
        branchId: String(scope.branchId),
        dismissed: hidden.has(identity(scope, id, releaseId)),
        canReview:
          item.state === 'recommended' && !!version && row.compatible === true && !row.kitExpiresAt,
      };
    }
    return item;
  });
}
async function respond(db, scope, actor, input) {
  const { id, releaseId, revision, branchId, action } = input || {};
  if (
    typeof id !== 'string' ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(id) ||
    typeof releaseId !== 'string' ||
    !digest.test(releaseId) ||
    branchId !== String(scope.branchId) ||
    !Number.isSafeInteger(revision) ||
    !/^[a-f0-9]{24}$/i.test(actor) ||
    !['dismiss', 'restore', 'review'].includes(action)
  )
    changed();
  const key = access.key(scope, { id });
  const filter = { ...key, releaseId, revision, mode: 'recommended', ownerAssigned: { $ne: true } };
  const assignments = db.collection('extension_device_assignments');
  const row = await assignments.findOne(filter);
  if (!row) changed();
  const _id = identity(scope, id, releaseId);
  if (action !== 'review') {
    const dismissed = action === 'dismiss';
    await decisions(db).updateOne(
      { _id },
      { $set: { ...key, releaseId, dismissed, actor, changedAt: new Date() } },
      { upsert: true }
    );
    return { dismissed };
  }
  if (
    row.kitExpiresAt ||
    !row.version ||
    !row.compatible ||
    (await decisions(db).findOne({ _id, dismissed: true }))
  )
    changed();
  const installation = await db.collection('extension_installations').findOne(key);
  const namespace = await db
    .collection('extension_namespaces')
    .findOne(key, { projection: { lifecycle: 1, pending: 1 } });
  if (
    namespace?.pending ||
    namespace?.lifecycle?.enabled === false ||
    namespace?.lifecycle?.installed === false
  )
    throw Object.assign(Error('Resolve pending work or use Recovery for this extension.'), {
      status: 409,
    });
  if (installation?.version && !semver.gt(row.version, installation.version))
    throw Object.assign(Error('This version or a newer version is already installed.'), {
      status: 409,
    });
  const staged = await require('./extension-marketplace').acquireRecommendation(
    { id, version: row.version, sha256: releaseId },
    installation
  );
  if (
    !(await assignments.findOne(filter)) ||
    (await decisions(db).findOne({ _id, dismissed: true })) ||
    installation?.quarantinedDigests?.includes(staged.packageDigest)
  )
    changed();
  return {
    ...staged,
    recommendation: { branchId, releaseId, revision },
    accessRevision: installation?.accessRevision || 0,
  };
}
async function assertCurrent(db, scope, descriptor, review) {
  const { branchId, releaseId, revision } = review || {};
  if (
    branchId !== String(scope.branchId) ||
    typeof releaseId !== 'string' ||
    !digest.test(releaseId) ||
    !Number.isSafeInteger(revision)
  )
    changed();
  const row = await db.collection('extension_device_assignments').findOne({
    ...access.key(scope, descriptor),
    mode: 'recommended',
    ownerAssigned: { $ne: true },
    releaseId,
    revision,
    version: descriptor.version,
    compatible: true,
  });
  if (
    !row ||
    row.kitExpiresAt ||
    (await decisions(db).findOne({
      _id: identity(scope, descriptor.id, releaseId),
      dismissed: true,
    }))
  )
    changed();
}
module.exports = { describe, present, respond, assertCurrent };
