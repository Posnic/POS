'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readExtensionFile } = require('../src/extension-file');
const review = require('../api/src/services/extension-release-review');
const { lock } = require('../api/src/services/extension-dependencies');

// Select exactly one reviewed package. A lock grants no repository or shop access.
function pilotLock(envelope, publicKey, id, sha256, now = Date.now()) {
  const entries = review.verifyReview(envelope, publicKey, now);
  const matches = entries.filter((row) => row.id === id && row.sha256 === sha256);
  const entry = matches[0];
  if (
    matches.length !== 1 ||
    !review.isPilot(entry.version) ||
    review.verdict(entries, entry).status !== 'approved' ||
    entries.some((row) => row.status === 'blocked' && row.packageDigest === entry.packageDigest)
  )
    throw Error('No unique approved pilot');
  return lock(entry, entry.packageDigest);
}

if (require.main === module) {
  try {
    const [file, id, sha256, output] = process.argv.slice(2);
    const envelope = JSON.parse(readExtensionFile(file, 512000));
    const publicKey = readExtensionFile(path.resolve(__dirname, '../src/extension-signing-key.pub'), 8192);
    const manifest = pilotLock(envelope, publicKey, id, sha256);
    fs.writeFileSync(output, JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx', mode: 0o600});
  } catch {
    console.error('Check the signed review, pilot ID, ZIP digest and unused private output path.');
    process.exitCode = 1;
  }
}
module.exports = { pilotLock };
