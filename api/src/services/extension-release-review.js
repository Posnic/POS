'use strict';
const crypto = require('node:crypto');
const semver = require('semver');
const path = require('node:path');
const { readExtensionFile } = require('../../../src/extension-file');

function repository(value) {
  const match =
    typeof value === 'string' &&
    /^https:\/\/github\.com\/([a-z0-9-]{1,39})\/([a-z0-9_.-]{1,100})\/?$/i.exec(value);
  if (!match || /^\.+$/.test(match[2]) || /\.git$/i.test(match[2]) || /\s/.test(value))
    throw Error('Invalid repository');
  return (match[1] + '/' + match[2]).toLowerCase();
}
// Keep the tag verbatim for signature comparison and lock replay. The
// transport encodes it as one path parameter, including any namespace.
function validReleaseTag(tag) {
  return (
    typeof tag === 'string' &&
    tag.length <= 100 &&
    tag.split('/').every((part) => part !== '.' && part !== '..' && /^[-a-zA-Z0-9._+]+$/.test(part))
  );
}
function verifyReview(envelope, key, now, history) {
  if (
    typeof envelope?.payload !== 'string' ||
    typeof envelope.signature !== 'string' ||
    !crypto.verify(
      null,
      Buffer.from(envelope.payload),
      key,
      Buffer.from(envelope.signature, 'base64')
    )
  )
    throw Error('Approval signature invalid');
  const record = JSON.parse(envelope.payload);
  if (
    !['posnic-extension-reviews-v1', 'posnic-extension-reviews-v2'].includes(record.kind) ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !Array.isArray(record.releases)
  )
    throw Error('Approval list unavailable');
  const expires = Date.parse(record.expiresAt);
  const legacy = record.kind === 'posnic-extension-reviews-v1';
  const issued = legacy ? undefined : Date.parse(record.issuedAt);
  if (
    !Number.isFinite(expires) ||
    (!legacy &&
      (!Number.isSafeInteger(issued) ||
        issued < 0 ||
        issued > now ||
        new Date(issued).toISOString() !== record.issuedAt ||
        new Date(expires).toISOString() !== record.expiresAt ||
        expires <= issued ||
        expires - issued > 30 * 86400000))
  )
    throw Error('Approval time invalid');
  if (
    record.historyRecovery !== undefined &&
    (legacy ||
      typeof record.historyRecovery !== 'string' ||
      !/^[a-f0-9]{64}$/.test(record.historyRecovery))
  )
    throw Error('Invalid approval recovery');
  if (history)
    require('./extension-review-history').observeReview({
      recovery: record.historyRecovery !== undefined,
      root: history.root,
      readOnly: history.readOnly,
      payload: envelope.payload,
      issued,
      expires,
      now,
    });
  if (expires <= now) throw Error('Approval list unavailable');
  // Legacy decisions retain their distribution and withdrawal meaning only.
  if (record.kind === 'posnic-extension-reviews-v1')
    return record.releases.map(({ execution, ...release }) => release);
  return record.releases;
}
function issuerKey() {
  return readExtensionFile(
    process.resourcesPath && process.versions.electron
      ? path.join(process.resourcesPath, 'extension-signing-key.pub')
      : path.resolve(__dirname, '../../../src/extension-signing-key.pub'),
    8192
  );
}
function configuredReview() {
  const file = process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  const key = issuerKey();
  if (file) {
    if (!path.isAbsolute(file)) throw Error('Approval file unavailable');
    return { envelope: JSON.parse(readExtensionFile(file, 512000)), key };
  }
  const root = process.env.POSNIC_EXTENSIONS_ROOT;
  if (!root || !path.isAbsolute(root)) throw Error('Approval file unavailable');
  const cached = JSON.parse(readExtensionFile(path.join(root, '.kit-review.json'), 513024));
  if ((cached.pairing !== undefined) !== (process.env.POSNIC_EXTENSION_POLICY_SYNC === '1'))
    throw Error('Approval scope changed');
  return { envelope: cached.envelope, key };
}
function approvals({ readOnly = false } = {}) {
  try {
    const { envelope, key } = configuredReview();
    return verifyReview(envelope, key, Date.now(), {
      root: process.env.POSNIC_EXTENSIONS_ROOT,
      readOnly,
    });
  } catch {
    return null;
  }
}
// ZIP bytes and manifest bytes have different digests. Keep their association
// outside the executable version tree, including when a ZIP is imported twice.
function assertAllowed({ root, id, packageDigest, sha256 }) {
  checkWithdrawal(module.exports.approvals(), { root, id, packageDigest, sha256 });
}
function checkWithdrawal(entries, { root, id, packageDigest, sha256 }) {
  if (!entries && process.env.POSNIC_EXTENSION_REVIEWS_FILE)
    throw Object.assign(
      new Error('Release review unavailable. Refresh the signed approval list.'),
      { status: 409, code: 'extension_review_unavailable' }
    );
  if (!entries) return;
  const fs = require('node:fs');
  const blocked = entries.some((entry) => {
    if (entry?.status !== 'blocked') return false;
    if (entry.packageDigest === packageDigest && packageDigest) return true;
    if (!/^[a-f0-9]{64}$/.test(entry.sha256)) return false;
    return (
      entry.sha256 === sha256 ||
      (root &&
        packageDigest &&
        fs.existsSync(path.join(root, id, '.archive-receipts', packageDigest, entry.sha256)))
    );
  });
  if (blocked)
    throw Object.assign(
      new Error('This release was withdrawn. Choose a different approved version.'),
      { status: 409, code: 'extension_release_withdrawn' }
    );
}
// Maintenance, rollback and interrupted switches cannot rely on shop consent
// alone. A receipt can identify a legacy distribution decision for preflight.
// Only the signed manifest digest can authorize the worker.
function hasReceipt(root, id, packageDigest, sha256) {
  if (!/^[a-f0-9]{64}$/.test(sha256) || !/^[a-f0-9]{64}$/.test(packageDigest)) return false;
  try {
    readExtensionFile(path.join(root, id, '.archive-receipts', packageDigest, sha256), 0);
    return true;
  } catch {
    return false;
  }
}
function assertApprovedPackage(root, { id, version, packageDigest }, options) {
  const entries = module.exports.approvals(options);
  checkWithdrawal(entries, { root, id, packageDigest });
  const approved = entries?.filter(
    (entry) =>
      entry?.status === 'approved' &&
      entry.id === id &&
      entry.version === version &&
      (entry.packageDigest === undefined
        ? hasReceipt(root, id, packageDigest, entry.sha256)
        : entry.packageDigest === packageDigest)
  );
  if (!approved?.length)
    throw Object.assign(Error('Refresh the signed approval list for this extension version.'), {
      status: 409,
      code: 'extension_review_required',
    });
  // Native Node workers require a separate central decision for this exact
  // package. Never derive it from the manifest, a branch grant or a source pin.
  if (
    !/^[a-f0-9]{64}$/.test(packageDigest) ||
    !approved.every(
      (entry) => entry.execution === 'trusted-node-v1' && entry.packageDigest === packageDigest
    )
  )
    throw Object.assign(Error('Posnic has not authorized this version to run a Node worker.'), {
      status: 409,
      code: 'extension_execution_review_required',
    });
}
// A directory lookup shares a single signed snapshot. Enabling always reads a fresh one.
function installedWarnings() {
  const entries = module.exports.approvals();
  const root = process.env.POSNIC_EXTENSIONS_ROOT;
  return (id, packageDigest, sha256) => {
    try {
      checkWithdrawal(entries, { root, id, packageDigest, sha256 });
    } catch (error) {
      return error.code === 'extension_release_withdrawn' ? 'withdrawn' : 'unavailable';
    }
  };
}
function archiveStatus(entries, { id, version, sha256, packageDigest }) {
  if (!entries) return 'unknown';
  const matches = entries.filter((entry) => entry.sha256 === sha256);
  if (
    matches.some(
      (entry) =>
        entry.status === 'blocked' ||
        (packageDigest &&
          entry.packageDigest !== undefined &&
          entry.packageDigest !== packageDigest)
    )
  )
    return 'blocked';
  return matches.some(
    (entry) => entry.status === 'approved' && entry.id === id && entry.version === version
  )
    ? 'approved'
    : 'unreviewed';
}
function checkArchive(entry, expected) {
  const entries = module.exports.approvals();
  const status = archiveStatus(entries, entry);
  if (!entries && process.env.POSNIC_EXTENSION_REVIEWS_FILE)
    throw Object.assign(Error('Release review unavailable. Refresh the signed approval list.'), {
      status: 409,
      code: 'extension_review_unavailable',
    });
  if (status === 'blocked' || (expected !== undefined && expected !== status))
    throw Object.assign(
      Error('Posnic approval changed. Reopen Extensions and review the release again.'),
      { status: 409, code: 'extension_review_changed' }
    );
  return { sha256: entry.sha256, status };
}
// A displayed decision can only constrain installation. It never grants trust.
function checkReceipt(root, descriptor, decision) {
  const { id, version, packageDigest } = descriptor;
  const sha256 = decision?.sha256;
  if (
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof decision.status !== 'string' ||
    !hasReceipt(root, id, packageDigest, sha256)
  )
    throw Object.assign(Error('The verified ZIP changed. Review the package again.'), {
      status: 409,
      code: 'extension_review_changed',
    });
  const current = checkArchive({ id, version, sha256, packageDigest }, decision.status);
  if (current.status !== 'approved')
    throw Object.assign(
      Error('Posnic approval is required for this ZIP. Choose an approved release.'),
      {
        status: 409,
        code: 'extension_review_required',
      }
    );
  // Only local staging can add this restriction, never the activation body.
  const marker = path.join(root, id, '.archive-receipts', packageDigest, 'gateway-' + sha256);
  if (require('node:fs').lstatSync(marker, { throwIfNoEntry: false }))
    current.privateMarketplace = true;
  const update = path.join(root, id, '.archive-receipts', packageDigest, 'update-' + sha256);
  if (require('node:fs').lstatSync(update, { throwIfNoEntry: false })) current.privateUpdate = true;
  return current;
}
function verdict(entries, asset) {
  if (!entries) return { status: 'unknown' };
  const same = entries.filter(
    (r) => r.repository === asset.repository && r.tag === asset.tag && r.asset === asset.asset
  );
  if (
    same.some((r) => r.status === 'blocked') ||
    entries.some((r) => r.status === 'blocked' && r.sha256 === asset.sha256)
  )
    return { status: 'blocked' };
  if (!same.length) return { status: 'unreviewed' };
  const entry = same[0];
  if (
    !validReleaseTag(asset.tag) ||
    same.length !== 1 ||
    entry.status !== 'approved' ||
    !asset.sha256 ||
    entry.sha256 !== asset.sha256 ||
    (entry.packageDigest !== undefined &&
      (typeof entry.packageDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(entry.packageDigest) ||
        (asset.packageDigest !== undefined && entry.packageDigest !== asset.packageDigest))) ||
    (entry.assetId !== undefined && entry.assetId !== asset.assetId) ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(entry.id) ||
    !semver.valid(entry.version)
  )
    return { status: 'blocked' };
  return {
    status: 'approved',
    id: entry.id,
    version: entry.version,
    ...(entry.packageDigest && { packageDigest: entry.packageDigest }),
  };
}
function isPilot(version) {
  return (
    typeof version === 'string' &&
    version.length <= 64 &&
    /^\d+\.\d+\.\d+-(?:rc|pilot)\.\d+$/.test(version) &&
    semver.valid(version) === version
  );
}
// Missing flags are not a publication decision. Use the same evidence for
// browsing, locked tag lookups and the final check after download.
function publishedRelease(release) {
  return (
    release?.draft === false &&
    typeof release.prerelease === 'boolean' &&
    validReleaseTag(release.tag_name) &&
    Array.isArray(release.assets)
  );
}
function releases(repo, items, records, { locked = false } = {}) {
  const assets = [];
  for (const release of items) {
    if (!publishedRelease(release) || (release.prerelease && !locked)) continue;
    for (const file of release.assets) {
      if (
        file?.state !== 'uploaded' ||
        !Number.isSafeInteger(file.id) ||
        file.id <= 0 ||
        !Number.isSafeInteger(file.size) ||
        typeof file.name !== 'string' ||
        !/^[-a-z0-9_.]{1,140}\.zip$/i.test(file.name) ||
        !(file.size > 0 && file.size <= 24 * 1024 * 1024)
      )
        continue;
      const sha256 =
        typeof file.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(file.digest)
          ? file.digest.slice(7)
          : null;
      const asset = {
        repository: repo,
        tag: release.tag_name,
        asset: file.name,
        assetId: file.id,
        sha256,
      };
      const decision = verdict(records, asset);
      // Never promote a pilot into stable browsing if the publisher toggles the release flag.
      if (
        decision.status === 'approved' &&
        Boolean(semver.prerelease(decision.version)) !== Boolean(release.prerelease)
      )
        continue;
      assets.push({ ...asset, ...decision });
      if (assets.length === 50) return assets;
    }
  }
  return assets;
}
// A ZIP digest identifies the download. A package digest identifies the
// verified contents. Local staging receipts link them across delivery channels.
function quarantined(root, row, asset) {
  if (!row || row.extensionId !== asset.id || !Array.isArray(row.quarantinedDigests)) return false;
  if (!/^[a-z][a-z0-9.-]{2,99}$/.test(asset.id)) return false;
  return row.quarantinedDigests.some(
    (digest) =>
      /^[a-f0-9]{64}$/.test(digest) &&
      (digest === asset.packageDigest ||
        (root &&
          /^[a-f0-9]{64}$/.test(asset.sha256) &&
          require('node:fs').existsSync(
            path.join(root, asset.id, '.archive-receipts', digest, asset.sha256)
          )))
  );
}
module.exports = {
  issuerKey,
  configuredReview,
  quarantined,
  archiveStatus,
  checkArchive,
  checkReceipt,
  repository,
  verifyReview,
  validReleaseTag,
  isPilot,
  approvals,
  verdict,
  publishedRelease,
  releases,
  assertAllowed,
  assertApprovedPackage,
  installedWarnings,
};
