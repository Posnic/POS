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
  const review = reviews.archiveStatus(decisions, entry);
  const blocked = review === 'blocked';
  const approved = review === 'approved';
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
    review,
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
async function browse(installed, history = []) {
  const config = queue.configuration();
  const rows = new Map(history.map((row) => [row.extensionId, row]));
  const source = feed.configuration();
  const { data } = await feed.read(source);
  const decisions = reviews.approvals();
  if (!decisions && process.env.POSNIC_EXTENSION_REVIEWS_FILE)
    fail('Release review unavailable. Refresh the signed approval list.');
  return data.extensions
    .filter((e) => e.marketplace === true)
    .map((e) => {
      const item = listing(e, installed, decisions, Boolean(source.authorization));
      const row = rows.get(e.id);
      if (row?.enabled && semver.valid(row.version)) item.installedVersion = row.version;
      if (reviews.quarantined(config.root, row, e)) {
        item.quarantined = true;
        item.featured = false;
      }
      return item;
    });
}
async function acquire(input, asDownload = false, installation) {
  return acquireSigned(input, asDownload, false, installation);
}
async function acquireRecommendation(input, installation) {
  return acquireSigned(input, false, true, installation);
}
async function verifyDelivery(entry, installation) {
  if (!installation?.quarantinedDigests?.length) return;
  // An unfamiliar ZIP may contain a previously rolled-back signed package.
  // Verify it before changing delivery, without staging or exporting a ZIP.
  await acquireSigned(entry, false, false, installation, true);
}
async function acquireSigned(input, asDownload, recommendation, installation, verifyOnly = false) {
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
  // A branch rollback restricts installation independently of the
  // publisher's distribution rights. Check repacked ZIPs by digest too.
  function checkRollback(packageDigest) {
    if (!asDownload && reviews.quarantined(config.root, installation, { ...entry, packageDigest }))
      fail('This release was rolled back in this branch. Choose a different release.');
  }
  checkRollback();
  const decision = reviews.checkArchive(entry, input.review);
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
  checkRollback(verified.packageDigest);
  reviews.assertAllowed({
    root: config.root,
    id: entry.id,
    packageDigest: verified.packageDigest,
    sha256: entry.sha256,
  });
  reviews.checkArchive(entry, decision.status);
  if (verifyOnly) return;
  if (asDownload) return { zip: bytes.toString('base64') };
  const staged = await stageExtensionArchive(bytes, {
    ...config,
    privateMarketplace: Boolean(source.authorization && !recommendation),
  });
  return {
    id: staged.id,
    version: staged.version,
    packageDigest: staged.packageDigest,
    accessReview: staged.accessReview,
    archiveReview: reviews.checkArchive(entry, decision.status),
  };
}
// Reconstruct only the restrictions needed for this attempt. Never promote
// old consent or rewrite it based on a catalogue fetch.
function pendingSource(row, grant, legacy) {
  if (
    !legacy ||
    grant.assignment ||
    grant.reviewedSource ||
    grant.archiveReview?.privateMarketplace ||
    grant.archiveReview?.privateUpdate
  )
    return grant;
  if (!grant.archiveReview?.sha256)
    throw Object.assign(Error('extension_assignment_changed'), {
      code: 'extension_assignment_changed',
      status: 409,
    });
  return {
    ...grant,
    archiveReview: {
      ...grant.archiveReview,
      ...(row.packageDigest ? { privateUpdate: true } : { privateMarketplace: true }),
    },
  };
}
// A signed listing describes package contents. Shop eligibility can change
// between download and activation. Assigned packages have separate policy
// and offline paths. A private update can be published only to existing users.
async function verifyPending(target, grants, privateUpdate) {
  const receipts = grants.filter((grant) => !grant.assignment).map((grant) => grant.archiveReview);
  const requireListing = receipts.some((receipt) => receipt?.privateMarketplace);
  const releases = new Set(
    receipts
      .filter((receipt) => receipt?.privateMarketplace || receipt?.privateUpdate)
      .map((receipt) => receipt.sha256)
  );
  if (privateUpdate !== undefined) releases.add(privateUpdate);
  if (!releases.size) return;
  let listing;
  try {
    const source = feed.configuration();
    if (!source.authorization) throw Error('unpaired');
    const signal = AbortSignal.timeout(3000);
    const { data } = await feed.read({
      ...source,
      fetcher: (url, options) => fetch(url, { ...options, signal }),
    });
    listing = data.extensions.find(
      (entry) =>
        entry.id === target.id &&
        entry.version === target.version &&
        (!requireListing || entry.marketplace === true) &&
        releases.has(entry.sha256) &&
        entry.url ===
          new URL(
            '/v1/extension-releases/' + target.id + '/' + entry.sha256 + '/bundle',
            source.authorization.url
          ).href
    );
  } catch {
    throw Object.assign(Error('extension_assignment_offline'), {
      code: 'extension_assignment_offline',
      status: 409,
    });
  }
  if (!listing || releases.size !== 1)
    throw Object.assign(Error('extension_assignment_changed'), {
      code: 'extension_assignment_changed',
      status: 409,
    });
}
module.exports = {
  pendingSource,
  verifyPending,
  browse,
  acquire,
  acquireRecommendation,
  verifyDelivery,
};
