'use strict';
// Offline inventory only. No database, network, worker, activation or queue processing.
const fs = require('node:fs');
const path = require('node:path');
const { pointer } = require('./extension-activation');
const { loadVerifiedDirectory } = require('./extension-package-loader');
const { assertApprovedPackage } = require('./extension-release-review');

function preflight({ root, publicKey }) {
  if (!path.isAbsolute(root) || !fs.lstatSync(root).isDirectory())
    throw Error('Invalid package root');
  const checks = [];
  const present = (filename) => Boolean(fs.lstatSync(filename, { throwIfNoEntry: false }));
  if (present(path.join(root, '.activation-request.json')))
    checks.push({ status: 'pending-queue' });
  for (const name of fs.readdirSync(root).sort()) {
    if (!/^[a-z][a-z0-9.-]{2,99}$/.test(name)) continue;
    const directory = path.join(root, name);
    const stat = fs.lstatSync(directory);
    if (stat.isSymbolicLink()) {
      checks.push({ id: name, status: 'linked-directory' });
      continue;
    }
    if (!stat.isDirectory()) continue;
    if (present(path.join(directory, 'activation.pending.json')))
      checks.push({ id: name, status: 'unfinished-activation' });
    for (const slot of ['current', 'previous']) {
      const check = { id: name, slot };
      try {
        const version = pointer(directory, slot);
        if (!version) {
          if (slot === 'current') checks.push({ ...check, status: 'no-current-version' });
          continue;
        }
        check.version = version;
        const versions = path.join(directory, 'versions');
        if (!fs.lstatSync(versions).isDirectory()) throw Error('Invalid version directory');
        const { descriptor, packageDigest } = loadVerifiedDirectory(
          path.join(versions, version),
          publicKey
        );
        if (descriptor.id !== name || descriptor.version !== version)
          throw Error('Identity changed');
        assertApprovedPackage(root, { id: name, version, packageDigest }, { readOnly: true });
        checks.push({ ...check, packageDigest, status: 'approved' });
      } catch (error) {
        const status = [
          'extension_review_required',
          'extension_release_withdrawn',
          'extension_execution_review_required',
          'extension_review_unavailable',
        ].includes(error.code)
          ? error.code
          : 'invalid-package';
        checks.push({ ...check, status });
      }
    }
  }
  return { ready: checks.every((check) => check.status === 'approved'), checks };
}
module.exports = { preflight };
