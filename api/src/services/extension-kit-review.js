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
  check(
    envelope &&
      typeof envelope.payload === 'string' &&
      Buffer.byteLength(JSON.stringify(envelope)) <= 512000 &&
      expiresAt > now
  );
  const entries = review.verifyReview(envelope, key, now, { root, readOnly: true });
  const record = JSON.parse(envelope.payload);
  check(
    record.kind === 'posnic-extension-reviews-v2' &&
      !record.historyRecovery &&
      Date.parse(record.expiresAt) >= expiresAt &&
      bundles.size &&
      entries.length === bundles.size
  );
  const remaining = new Map(bundles);
  for (const entry of entries) {
    const bundle = remaining.get(entry.id);
    check(
      bundle &&
        entry.version === bundle.version &&
        entry.source === 'archive' &&
        entry.status === 'approved' &&
        entry.execution === 'trusted-node-v1' &&
        entry.sha256 === bundle.sha256 &&
        entry.packageDigest === bundle.packageDigest
    );
    remaining.delete(entry.id);
  }
  check(root === process.env.POSNIC_EXTENSIONS_ROOT && path.isAbsolute(root));
  fs.mkdirSync(root, { recursive: true });
  check(fs.lstatSync(root).isDirectory());
  store({ root, key, license, branchId, envelope, bundles });
  require('./extension-desktop-grants').recheck();
}

function acceptPaired({ root, pairing, envelope, inventory }) {
  const review = require('./extension-release-review');
  const key = review.issuerKey();
  check(
    process.env.POSNIC_EXTENSION_POLICY_SYNC === '1' &&
      !process.env.POSNIC_EXTENSION_REVIEWS_FILE &&
      root === process.env.POSNIC_EXTENSIONS_ROOT &&
      path.isAbsolute(root) &&
      typeof envelope?.payload === 'string' &&
      /^[a-f0-9]{64}$/.test(pairing) &&
      Buffer.byteLength(JSON.stringify(envelope)) <= 512000
  );
  const entries = review.verifyReview(envelope, key, Date.now(), { root, readOnly: true });
  const record = JSON.parse(envelope.payload);
  check(
    record.kind === 'posnic-extension-reviews-v2' &&
      Object.keys(record).length === 4 &&
      Object.keys(envelope).length === 2 &&
      JSON.stringify(record) === envelope.payload &&
      inventory.size &&
      entries.length === inventory.size
  );
  const remaining = new Map(inventory);
  const bundles = new Set();
  for (const entry of entries) {
    const row = remaining.get(entry.sha256);
    check(
      row &&
        entry.id === row.id &&
        entry.source === 'archive' &&
        typeof entry.packageDigest === 'string' &&
        /^[a-f0-9]{64}$/.test(entry.packageDigest) &&
        (entry.status === 'blocked'
          ? Object.keys(entry).length === 6 && entry.execution === undefined
          : entry.status === 'approved' &&
            entry.execution === 'trusted-node-v1' &&
            Object.keys(entry).length === 7 &&
            row.version &&
            row.version === entry.version)
    );
    remaining.delete(entry.sha256);
    bundles.add(entry.id);
  }
  fs.mkdirSync(root, { recursive: true });
  check(fs.lstatSync(root).isDirectory());
  store({ root, key, pairing, envelope, bundles });
  require('./extension-desktop-grants').recheck();
}

function store({ root, key, license, branchId, pairing, envelope, bundles, expected }) {
  const review = require('./extension-release-review');
  const file = path.join(root, '.kit-review.json');
  const sameScope = (prior) =>
    prior.pairing === pairing && prior.license === license && prior.branchId === branchId;
  if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    const prior = JSON.parse(readExtensionFile(file, 513024));
    if (expected) check(prior.envelope.payload === expected);
    if (
      sameScope(prior) &&
      prior.envelope.payload === envelope.payload &&
      prior.envelope.signature === envelope.signature
    ) {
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
        check(sameScope(prior));
        if (expected) check(prior.envelope.payload === expected);
        const previous = JSON.parse(prior.envelope.payload);
        check(previous.releases.every((entry) => bundles.has(entry.id)));
        if (
          prior.envelope.payload === envelope.payload &&
          prior.envelope.signature === envelope.signature
        )
          return;
      } else {
        check(
          !expected && !fs.lstatSync(path.join(root, '.review-history'), { throwIfNoEntry: false })
        );
      }
      review.verifyReview(envelope, key, Date.now(), { root, readOnly: true });
      fs.writeFileSync(fd, JSON.stringify({ license, branchId, pairing, envelope }));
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

// An offline decision update can renew or narrow trust for cached bytes only.
// Installation, scope changes and reapproval require normal provisioning.
async function refresh(root, source) {
  check(
    root &&
      root === process.env.POSNIC_EXTENSIONS_ROOT &&
      path.isAbsolute(root) &&
      fs.lstatSync(root).isDirectory() &&
      path.isAbsolute(source) &&
      !process.env.POSNIC_EXTENSION_REVIEWS_FILE &&
      process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1'
  );
  const lock = await require('./extension-runtime-lock').acquireRuntimeLock(root);
  try {
    const review = require('./extension-release-review');
    const key = review.issuerKey();
    const prior = JSON.parse(readExtensionFile(path.join(root, '.kit-review.json'), 513024));
    const { license, branchId } = prior;
    check([license, branchId].every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)));
    const history = path.join(root, '.review-history');
    check(fs.lstatSync(history).isDirectory());
    const saved = require('./extension-review-history').parseCheckpoint(
      readExtensionFile(path.join(history, 'current.json'), 512)
    );
    const envelope = JSON.parse(readExtensionFile(source, 512000));
    const entries = review.verifyReview(envelope, key, Date.now(), { root, readOnly: true });
    // A crash after cache rename can leave a sound but older checkpoint.
    // Only an exact retry of those signed bytes may finish that transition.
    const retry =
      prior.envelope.payload === envelope.payload &&
      prior.envelope.signature === envelope.signature;
    check(
      saved &&
        (retry ||
          saved.digest ===
            require('node:crypto')
              .createHash('sha256')
              .update(prior.envelope.payload)
              .digest('hex'))
    );
    // Authenticate expired inventory at issuance only for comparison. The
    // replacement must independently pass current time and history checks.
    const old = retry ? entries : review.verifyReview(prior.envelope, key, saved.issued);
    const bundles = new Map(old.map((item) => [item.id, item]));
    const record = JSON.parse(envelope.payload);
    check(
      record.kind === 'posnic-extension-reviews-v2' &&
        !record.historyRecovery &&
        entries.length > 0 &&
        entries.length === bundles.size &&
        bundles.size === old.length &&
        Object.keys(envelope).length === 2 &&
        Object.keys(record).length === 4
    );
    const remaining = new Map(bundles);
    let blocked = 0;
    for (const item of entries) {
      const before = remaining.get(item.id);
      check(
        before &&
          item.source === 'archive' &&
          item.version === before.version &&
          item.sha256 === before.sha256 &&
          item.packageDigest === before.packageDigest
      );
      if (item.status === 'blocked') {
        check(Object.keys(item).length === 6 && item.execution === undefined);
        blocked++;
      } else
        check(
          Object.keys(item).length === 7 &&
            before.status === 'approved' &&
            item.status === 'approved' &&
            item.execution === 'trusted-node-v1' &&
            before.execution === item.execution
        );
      remaining.delete(item.id);
    }
    store({ root, key, license, branchId, envelope, bundles, expected: prior.envelope.payload });
    return { approved: entries.length - blocked, blocked, expiresAt: record.expiresAt };
  } finally {
    await lock.release();
  }
}
module.exports = { accept, acceptPaired, refresh };
