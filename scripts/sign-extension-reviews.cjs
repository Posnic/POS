'use strict';
// Offline publisher operation. No network calls, release publication or key generation.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { readExtensionFile } = require('../src/extension-file');
const review = require('../api/src/services/extension-release-review');
const {
  readExtensionArchive,
  MAX_ARCHIVE_BYTES,
} = require('../api/src/services/extension-archive');
const { capabilities } = require('../api/src/services/extension-runtime');
function check(value) {
  if (!value)
    throw Error('Check the review decision, immutable asset identity, archive and expiry.');
}
async function signReviews({ document, loadArchive, privateKey, publicKey, now = Date.now() }) {
  check(
    ['posnic-extension-reviews-v1', 'posnic-extension-reviews-v2'].includes(document.kind) &&
      Array.isArray(document.releases) &&
      document.releases.length > 0 &&
      document.releases.length <= 500 &&
      typeof document.expiresAt === 'string' &&
      Date.parse(document.expiresAt) > now
  );
  check(
    privateKey.asymmetricKeyType === 'ed25519' &&
      crypto.createPublicKey(privateKey).equals(publicKey)
  );
  const { historyRecovery } = document;
  check(historyRecovery === undefined || (document.kind === 'posnic-extension-reviews-v2' &&
    typeof historyRecovery === 'string' && /^[a-f0-9]{64}$/.test(historyRecovery)));
  const executionByDigest = new Map();
  const releases = [],
    seen = new Set(),
    approved = new Set(),
    blocked = new Set();
  for (const item of document.releases) {
    const { repository, tag, asset, assetId, sha256, id, version, status } = item;
    const { execution } = item;
    check(execution === undefined ||
      (document.kind === 'posnic-extension-reviews-v2' && status === 'approved' &&
        execution === 'trusted-node-v1'));
    const archiveOnly = item.source === 'archive';
    if (archiveOnly) {
      check([repository, tag, asset, assetId].every(value => value === undefined));
    } else check(
      item.source === undefined &&
        typeof repository === 'string' &&
        review.repository('https://github.com/' + repository) === repository &&
        typeof tag === 'string' &&
        tag.length <= 100 &&
        /^[a-zA-Z0-9._+/-]+$/.test(tag) &&
        // Preserve withdrawals for historic tags that cannot be locked.
        (status === 'blocked' || review.validReleaseTag(tag)) &&
        typeof asset === 'string' &&
        /^[-a-z0-9_.]{1,140}\.zip$/i.test(asset) &&
        Number.isSafeInteger(assetId) &&
        assetId > 0
    );
    check(
      typeof sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(sha256) &&
        typeof id === 'string' &&
        /^[a-z][a-z0-9.-]{2,99}$/.test(id) &&
        typeof version === 'string' &&
        (/^\d+\.\d+\.\d+$/.test(version) || review.isPilot(version)) &&
        ['approved', 'blocked'].includes(status)
    );
    const key = archiveOnly ? 'archive:' + sha256 : JSON.stringify([repository, tag, asset]);
    check(!seen.has(key));
    seen.add(key);
    let packageDigest = item.packageDigest;
    if (status === 'approved') {
      const bytes = await loadArchive(sha256);
      check(crypto.createHash('sha256').update(bytes).digest('hex') === sha256);
      const verified = await readExtensionArchive(bytes, { publicKey, capabilities });
      check(
        verified.metadata.id === id &&
          verified.metadata.version === version &&
          verified.metadata.accessPolicy
      );
      check(packageDigest === undefined || packageDigest === verified.packageDigest);
      packageDigest = verified.packageDigest;
      check(!executionByDigest.has(packageDigest) || executionByDigest.get(packageDigest) === execution);
      executionByDigest.set(packageDigest, execution);
      approved.add(sha256);
      approved.add(packageDigest);
    } else {
      blocked.add(sha256);
      if (packageDigest !== undefined) {
        check(typeof packageDigest === 'string' && /^[a-f0-9]{64}$/.test(packageDigest));
        blocked.add(packageDigest);
      }
    }
    const source = archiveOnly ? { source: 'archive' } : { repository, tag, asset, assetId };
    releases.push({ ...source, sha256, id, version, status, packageDigest, execution });
  }
  for (const digest of approved) check(!blocked.has(digest));
  const payload = JSON.stringify({
    kind: 'posnic-extension-reviews-v2', issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(document.expiresAt).toISOString(), releases, historyRecovery,
  });
  const envelope = {
    payload,
    signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
  };
  check(Buffer.byteLength(JSON.stringify(envelope)) < 512000);
  review.verifyReview(envelope, publicKey, now);
  return envelope;
}
async function main() {
  const [input, folder, output] = process.argv.slice(2);
  const keyFile = process.env.POSNIC_EXTENSION_REVIEW_SIGNING_KEY_FILE;
  check(input && folder && output && keyFile && path.isAbsolute(keyFile));
  const envelope = await signReviews({
    document: JSON.parse(readExtensionFile(input, 512000)),
    loadArchive: (sha) => readExtensionFile(path.join(folder, sha + '.zip'), MAX_ARCHIVE_BYTES),
    privateKey: crypto.createPrivateKey(readExtensionFile(keyFile, 8192)),
    publicKey: crypto.createPublicKey(
      readExtensionFile(path.resolve(__dirname, '../src/extension-signing-key.pub'), 8192)
    ),
  });
  fs.writeFileSync(output, JSON.stringify(envelope) + '\n', { flag: 'wx', mode: 0o600 });
}
if (require.main === module)
  main().catch(() => {
    console.error(
      'Could not issue reviews. Check the input, publisher key, archives and new output path.'
    );
    process.exitCode = 1;
  });
module.exports = { signReviews };
