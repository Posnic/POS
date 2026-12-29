'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionFile } = require('../../../src/extension-file');

const reject = () => {
  throw Error('Approval history unavailable');
};
const stat = (name) => fs.lstatSync(name, { throwIfNoEntry: false });

function parseCheckpoint(bytes) {
  let row;
  try {
    row = JSON.parse(bytes);
  } catch {
    return null;
  }
  if (
    !Number.isSafeInteger(row?.issued) ||
    row.issued < 0 ||
    !Number.isSafeInteger(row.observed) ||
    row.observed < row.issued ||
    typeof row.digest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(row.digest)
  )
    return null;
  return row;
}

// The service-owned installation root is independent of replaceable review files.
// No package data, repository names, credentials or shop identifiers are stored.
function observeReview({ root, payload, issued, expires, now, readOnly, recovery }) {
  if (!root || !path.isAbsolute(root)) reject();
  const folder = path.join(root, '.review-history');
  const current = path.join(folder, 'current.json');
  const pending = path.join(folder, 'pending.json');
  const digest = crypto.createHash('sha256').update(payload).digest('hex');
  const prior = stat(folder);
  if ((prior && !prior.isDirectory()) || (recovery && !prior)) reject();
  // Once the host has accepted v2 it cannot return to undated v1 metadata.
  if (issued === undefined) {
    if (prior) reject();
    return;
  }
  const next = () => {
    if (!prior) return true;
    const saved = parseCheckpoint(readExtensionFile(current, 512));
    if (
      !saved ||
      saved.issued > issued ||
      saved.observed > now ||
      (recovery && saved.digest !== digest) ||
      (issued === saved.issued && saved.digest !== digest)
    )
      reject();
    // Persist expiry immediately, otherwise limit writes to one per minute.
    return (
      issued > saved.issued ||
      Math.min(now, expires) - saved.observed >= 60000 ||
      (now >= expires && saved.observed < expires)
    );
  };
  if (stat(pending)) reject();
  if (!next() || readOnly) return;
  if (!prior) {
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(folder, { mode: 0o700 });
  }
  // Exclusive creation serializes writers. After power loss an unfinished
  // checkpoint deliberately stops extension trust until operator recovery.
  const fd = fs.openSync(pending, 'wx', 0o600);
  let writing = false;
  try {
    try {
      // Recheck after acquiring the writer slot in case a newer list won.
      if (!next()) return;
      writing = true;
      fs.writeFileSync(fd, JSON.stringify({ issued, observed: Math.min(now, expires), digest }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(pending, current);
  } finally {
    if (!writing) fs.unlinkSync(pending);
  }
}
module.exports = { observeReview, parseCheckpoint };
