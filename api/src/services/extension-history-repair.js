'use strict';
// Offline maintenance only. The operator supplies no trust key or replacement
// checkpoint. The same pinned key used for normal release review is required.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionFile } = require('../../../src/extension-file');
const { acquireRuntimeLock } = require('./extension-runtime-lock');
const review = require('./extension-release-review');

const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');
function check(value) {
  if (!value) throw Error('History recovery unavailable');
}
function readOptional(file) {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
  return readExtensionFile(file, 512).toString('base64');
}
function checkpoint(encoded) {
  return (
    encoded && require('./extension-review-history').parseCheckpoint(Buffer.from(encoded, 'base64'))
  );
}
function replace(file, contents) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, contents);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* Keep the original storage error. */
    }
    throw error;
  }
}
async function maintainHistory(root, command) {
  check(typeof root === 'string' && path.isAbsolute(root) && fs.lstatSync(root).isDirectory());
  const folder = path.join(root, '.review-history');
  check(fs.lstatSync(folder).isDirectory());
  const lock = await acquireRuntimeLock(root);
  try {
    const current = path.join(folder, 'current.json');
    const pending = path.join(folder, 'pending.json');
    const file = path.join(folder, 'repair-request.json');
    const previous = readOptional(current);
    const interrupted = readOptional(pending);
    // Healthy history must never be reset by this workflow.
    check(interrupted !== null || !checkpoint(previous));
    const now = Date.now();
    if (command === 'request-history-repair') {
      const bytes = JSON.stringify({
        nonce: crypto.randomBytes(32).toString('hex'),
        created: now,
        previous,
        interrupted,
      });
      replace(file, bytes);
      return { historyRecovery: hash(bytes) };
    }
    check(command === 'repair-history');
    const bytes = readExtensionFile(file, 2048);
    const request = JSON.parse(bytes);
    const { envelope, key } = review.configuredReview();
    review.verifyReview(envelope, key, now);
    const record = JSON.parse(envelope.payload);
    const issued = Date.parse(record.issuedAt);
    check(record.kind === 'posnic-extension-reviews-v2' && record.historyRecovery === hash(bytes));
    check(
      Number.isSafeInteger(request.created) &&
        issued >= request.created &&
        now - request.created < 86400000 &&
        request.previous === previous &&
        request.interrupted === interrupted
    );
    for (const state of [checkpoint(previous), checkpoint(interrupted)]) {
      if (state) check(issued > state.issued && now >= state.observed);
    }
    // Keep the original bytes locally. Consume the request before committing.
    // If interrupted here, a fresh request and central decision are required.
    const archive = path.join(folder, 'repair-' + record.historyRecovery);
    fs.mkdirSync(archive, { mode: 0o700 });
    fs.renameSync(file, path.join(archive, 'evidence.json'));
    check(readOptional(current) === previous && readOptional(pending) === interrupted);
    replace(current, JSON.stringify({ issued, observed: now, digest: hash(envelope.payload) }));
    if (interrupted !== null) {
      check(readOptional(pending) === interrupted);
      fs.renameSync(pending, path.join(archive, 'pending.json'));
    }
    const final = review.configuredReview();
    check(final.envelope.payload === envelope.payload);
    review.verifyReview(final.envelope, final.key, Date.now(), { root, readOnly: true });
    return { repaired: true, preflightRequired: true };
  } finally {
    await lock.release();
  }
}
module.exports = { maintainHistory };
