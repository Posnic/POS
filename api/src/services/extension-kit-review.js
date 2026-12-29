'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readExtensionFile } = require('../../../src/extension-file');

function check(ok) {
  if (!ok) throw Error('offline_kit_review_invalid');
}

// Store only the separately signed execution decisions, never the kit's
// policy key, credentials or ZIP. An operator-managed review file wins.
function accept({ root, license, branchId, envelope, bundles, expiresAt }) {
  if (process.env.POSNIC_EXTENSION_REVIEWS_FILE) return;
  const review = require('./extension-release-review');
  const key = review.issuerKey();
  const now = Date.now();
  check(envelope && typeof envelope.payload === 'string' &&
    Buffer.byteLength(JSON.stringify(envelope)) <= 512000 && expiresAt > now);
  const entries = review.verifyReview(envelope, key, now, { root, readOnly: true });
  const record = JSON.parse(envelope.payload);
  check(record.kind === 'posnic-extension-reviews-v2' && !record.historyRecovery &&
    Date.parse(record.expiresAt) >= expiresAt && bundles.size && entries.length === bundles.size);
  const remaining = new Map(bundles);
  for (const entry of entries) {
    const bundle = remaining.get(entry.id);
    check(bundle && entry.version === bundle.version && entry.source === 'archive' &&
      entry.status === 'approved' && entry.execution === 'trusted-node-v1' &&
      entry.sha256 === bundle.sha256 && entry.packageDigest === bundle.packageDigest);
    remaining.delete(entry.id);
  }
  check(root === process.env.POSNIC_EXTENSIONS_ROOT && path.isAbsolute(root));
  fs.mkdirSync(root, { recursive: true });
  check(fs.lstatSync(root).isDirectory());
  const file = path.join(root, '.kit-review.json');
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    const prior = JSON.parse(readExtensionFile(file, 513024));
    if (prior.license === license && prior.branchId === branchId &&
        prior.envelope.payload === envelope.payload && prior.envelope.signature === envelope.signature) {
      review.verifyReview(envelope, key, Date.now(), { root });
      return;
    }
  }
  const temp = file + '.pending';
  let renamed = false;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      // Never replace a global history, a different branch, or a partial set
      // that would silently turn off another already approved package.
      if (fs.lstatSync(file, { throwIfNoEntry: false })) {
        const prior = JSON.parse(readExtensionFile(file, 513024));
        check(prior.license === license && prior.branchId === branchId);
        const previous = JSON.parse(prior.envelope.payload);
        check(previous.releases.every(entry => bundles.has(entry.id)));
        if (prior.envelope.payload === envelope.payload &&
            prior.envelope.signature === envelope.signature) return;
      } else {
        check(!fs.lstatSync(path.join(root, '.review-history'), { throwIfNoEntry: false }));
      }
      review.verifyReview(envelope, key, Date.now(), { root, readOnly: true });
      fs.writeFileSync(fd, JSON.stringify({ license, branchId, envelope }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
    renamed = true;
    review.verifyReview(envelope, key, Date.now(), { root });
  } finally {
    if (!renamed) fs.unlinkSync(temp);
  }
}
module.exports = { accept };
