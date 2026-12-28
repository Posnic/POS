'use strict';
const crypto = require('node:crypto');
const semver = require('semver');
const { permissions } = require('../../../src/extension-access-policy');
const feed = require('../../../src/extension-update-feed');
const queue = require('./extension-install-queue');
const runtime = require('./extension-runtime');
const { readExtensionArchive, MAX_ARCHIVE_BYTES } = require('./extension-archive');
const { stageExtensionArchive } = require('./extension-installation');
const reviews = require('./extension-release-review');
function fail(message) {
  throw Object.assign(new Error(message), { status: 409 });
}
function listing(entry, installed, decisions, privateFeed) {
  const matches = (decisions || []).filter((e) => e.sha256 === entry.sha256);
  const blocked = matches.some((e) => e.status === 'blocked');
  const approved = matches.some(
    (e) => e.status === 'approved' && e.id === entry.id && e.version === entry.version
  );
  const label = (key, max) =>
    typeof entry[key] === 'string' ? entry[key].trim().slice(0, max) : '';
  const compatible = semver.satisfies(
    process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
    entry.posnicVersions
  );
  return {
    allowDownload: entry.allowDownload === true,
    id: entry.id,
    version: entry.version,
    sha256: entry.sha256,
    displayName: label('displayName', 80) || entry.id,
    description: label('description', 280),
    category: label('category', 50),
    publisher: label('publisher', 80),
    compatible,
    installed: installed.has(entry.id),
    blocked,
    review: blocked ? 'blocked' : approved ? 'approved' : decisions ? 'unreviewed' : 'unknown',
    source: privateFeed
      ? 'Posnic Gateway'
      : new URL(entry.url).hostname === 'github.com'
        ? 'GitHub'
        : 'Publisher host',
    visibility: privateFeed ? 'Private' : entry.visibility === 'public' ? 'Public' : 'Unspecified',
    featured: entry.featured === true && compatible && !blocked && approved,
    posnicVersions: entry.posnicVersions,
    support: label('support', 180),
    offline: label('offline', 180),
    requirements: label('requirements', 240),
    permissions: Array.isArray(entry.permissionIds)
      ? entry.permissionIds
          .slice(0, 40)
          .map((id) =>
            typeof id === 'string' && Object.hasOwn(permissions, id)
              ? permissions[id]
              : 'Unknown permission'
          )
          .join(', ')
      : '',
  };
}
async function browse(installed) {
  queue.configuration();
  const source = feed.configuration();
  const { data } = await feed.read(source);
  const decisions = reviews.approvals();
  if (!decisions && process.env.POSNIC_EXTENSION_REVIEWS_FILE)
    fail('Release review unavailable. Refresh the signed approval list.');
  return data.extensions
    .filter((e) => e.marketplace === true)
    .map((e) => listing(e, installed, decisions, Boolean(source.authorization)));
}
async function acquire(input, asDownload = false) {
  return acquireSigned(input, asDownload, false);
}
async function acquireRecommendation(input) {
  return acquireSigned(input, false, true);
}
async function acquireSigned(input, asDownload, recommendation) {
  const config = queue.configuration();
  const source = feed.configuration();
  const { data } = await feed.read(source);
  const entry = data.extensions.find(
    (e) =>
      (recommendation
        ? source.authorization &&
          e.url ===
            new URL(
              '/v1/extension-releases/' + e.id + '/' + e.sha256 + '/bundle',
              source.authorization.url
            ).href
        : e.marketplace === true) &&
      e.id === input?.id &&
      e.version === input.version &&
      e.sha256 === input.sha256
  );
  if (!entry) fail('Listing changed. Open the marketplace again.');
  if (
    !semver.satisfies(
      process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
      entry.posnicVersions
    )
  )
    fail('This version requires a different Posnic version.');
  if ((reviews.approvals() || []).some((e) => e.status === 'blocked' && e.sha256 === entry.sha256))
    fail('This release is blocked.');
  reviews.assertAllowed({ sha256: entry.sha256 });
  if (asDownload && entry.allowDownload !== true)
    fail('Offline distribution is not enabled for this release.');
  const bytes = await feed.download(entry.url, MAX_ARCHIVE_BYTES, undefined, source.authorization);
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    fail('The package changed. Installation stopped.');
  const verified = await readExtensionArchive(bytes, {
    ...config,
    capabilities: runtime.capabilities,
  });
  if (
    verified.metadata.id !== entry.id ||
    verified.metadata.version !== entry.version ||
    !verified.metadata.accessPolicy
  )
    fail('The package identity or access declaration is invalid.');
  reviews.assertAllowed({
    root: config.root,
    id: entry.id,
    packageDigest: verified.packageDigest,
    sha256: entry.sha256,
  });
  if (asDownload) return { zip: bytes.toString('base64') };
  const staged = await stageExtensionArchive(bytes, config);
  return {
    id: staged.id,
    version: staged.version,
    packageDigest: staged.packageDigest,
    accessReview: staged.accessReview,
  };
}
module.exports = { browse, acquire, acquireRecommendation };
