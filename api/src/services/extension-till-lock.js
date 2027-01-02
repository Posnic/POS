'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionFile } = require('../../../src/extension-file');
const { parse } = require('./extension-dependencies');
const { checkPinnedHost, loadVerifiedDirectory } = require('./extension-package-loader');
const review = require('./extension-release-review');

function changed() {
  throw Object.assign(
    Error(
      'Check the till version lock and stage every listed approved ZIP before applying this release.'
    ),
    { code: 'extension_till_lock_changed', status: 409 }
  );
}

// A local lock constrains the selected releases. It never supplies an approval,
// authenticates a repository, downloads an asset or grants branch permissions.
function inspect(root, target, publicKey, archiveHash) {
  const file = process.env.POSNIC_EXTENSION_LOCK_FILE;
  if (!file) return;
  try {
    if (!path.isAbsolute(file)) changed();
    const bytes = readExtensionFile(file, 128 * 1024);
    const entries = parse(JSON.parse(bytes.toString('utf8')));
    if (entries.some((item) => !item.packageDigest)) changed();
    const selected = entries.find((item) => item.id === target.id);
    if (!selected) return;
    if (
      selected.version !== target.version ||
      selected.packageDigest !== target.packageDigest ||
      (archiveHash !== undefined && selected.sha256 !== archiveHash)
    )
      changed();
    for (const item of entries) {
      checkPinnedHost(root, item);
      review.checkReceipt(root, item, { status: 'approved', sha256: item.sha256 });
      review.assertApprovedPackage(root, item);
      // The queue verifies the target separately. At commit also verify the
      // other workers, even if they have not received their own consent yet.
      if (publicKey && item.id !== target.id) {
        const directory = path.join(root, item.id);
        if (fs.existsSync(path.join(directory, 'activation.pending.json'))) changed();
        const verified = loadVerifiedDirectory(
          path.join(directory, 'versions', item.version),
          publicKey
        );
        if (verified.packageDigest !== item.packageDigest) changed();
      }
    }
    return crypto.createHash('sha256').update(bytes).digest('hex');
  } catch (error) {
    if (error.code === 'extension_release_withdrawn' || error.code === 'extension_host_mismatch')
      throw error;
    changed();
  }
}

function recheck(root, request, publicKey) {
  if (request.rollbackFrom) return;
  if (inspect(root, request, publicKey, request.privateUpdate) !== request.tillLockDigest)
    changed();
}

module.exports = { inspect, recheck };
