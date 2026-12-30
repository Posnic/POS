'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readExtensionArchive } = require('./extension-archive');
const { withVerifiedStaging } = require('./extension-installation');
const { loadVerifiedDirectory } = require('./extension-package-loader');
const { acquireRuntimeLock } = require('./extension-runtime-lock');
const {
  pointer,
  scopesCurrent,
  assertRealDirectory,
  assertStateCompatibility,
} = require('./extension-activation');
const runtime = require('./extension-runtime');
const queue = require('./extension-install-queue');
const access = require('./extension-access');
const policy = require('./extension-device-policy');
const review = require('./extension-release-review');
const exists = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
function requireMatch(ok) {
  if (!ok)
    throw Object.assign(Error('extension_repair_mismatch'), { code: 'extension_repair_mismatch' });
}
const branchKey = (row) => String(row.license) + ':' + String(row.branch_id);
async function checkBranches(db, descriptor, sha256) {
  const { id, version, packageDigest } = descriptor;
  const read = () =>
    db
      .collection('extension_installations')
      .find({ extensionId: id })
      .sort({ _id: 1 })
      .limit(101)
      .toArray();
  const rows = await read();
  requireMatch(rows.length > 0 && rows.length <= 100);
  const scopes = rows.map((row) => ({ license: row.license, branchId: row.branch_id }));
  const keys = new Set(rows.map(branchKey));
  requireMatch(keys.size === rows.length);
  if (process.env.POSNIC_MANAGED_PROFILE)
    await policy.assertDeviceBranches(
      db,
      scopes.map((scope) => scope.branchId)
    );
  const sources = [];
  for (const [index, row] of rows.entries()) {
    requireMatch(
      row.version === version &&
        access.approvedDigest(row) === packageDigest &&
        access.valid(descriptor, row.accessConsent)
    );
    const grant = row.accessConsent;
    requireMatch(!grant.archiveReview?.privateMarketplace && !grant.archiveReview?.privateUpdate);
    const source = await queue.readSource(
      db,
      scopes[index],
      id,
      packageDigest,
      grant.reviewedSource || !grant.archiveReview
    );
    if (source) {
      requireMatch(source.id === id && source.version === version && source.sha256 === sha256);
      sources.push(source);
    }
    if (grant.archiveReview)
      requireMatch(
        grant.archiveReview.status === 'approved' && grant.archiveReview.sha256 === sha256
      );
    await policy.assertPinned(db, scopes[index], descriptor);
  }
  const states = await db
    .collection('extension_namespaces')
    .find(
      { extensionId: id },
      {
        projection: {
          license: 1,
          branch_id: 1,
          'data.version': 1,
          'pending.extensionVersion': 1,
          'pending.packageDigest': 1,
          busy: { $toBool: '$pending' },
        },
      }
    )
    .limit(101)
    .toArray();
  requireMatch(states.length <= 100);
  assertStateCompatibility(states, descriptor);
  for (const state of states) {
    if (state.busy)
      requireMatch(
        keys.has(branchKey(state)) &&
          state.pending?.extensionVersion === version &&
          state.pending.packageDigest === packageDigest
      );
  }
  requireMatch(await scopesCurrent(db, scopes));
  requireMatch(JSON.stringify(rows) === JSON.stringify(await read()));
  return sources;
}

// Offline maintenance only. Never create a grant, a receipt or a new version.
// If interrupted between renames, the same command can fill the missing directory.
async function repairCurrent({ root, publicKey, db, id, packageDigest, bytes }) {
  requireMatch(
    path.isAbsolute(root) &&
      /^[a-z][a-z0-9.-]{2,99}$/.test(id) &&
      /^[a-f0-9]{64}$/.test(packageDigest)
  );
  root = path.resolve(root);
  assertRealDirectory(root);
  const lock = await acquireRuntimeLock(root);
  try {
    const verified = await readExtensionArchive(bytes, {
      publicKey,
      capabilities: runtime.capabilities,
    });
    requireMatch(verified.metadata.id === id && verified.packageDigest === packageDigest);
    const version = verified.metadata.version;
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const directory = path.join(root, id);
    const versions = path.join(directory, 'versions');
    const target = path.join(versions, version);
    const identity = { id, version, packageDigest };
    const check = () => {
      assertRealDirectory(versions);
      assertRealDirectory(path.join(directory, '.archive-receipts', packageDigest));
      requireMatch(
        pointer(directory, 'current') === version &&
          !exists(path.join(directory, 'activation.pending.json')) &&
          !exists(path.join(root, '.activation-request.json'))
      );
      const receipt = review.checkReceipt(root, identity, { status: 'approved', sha256 });
      // Private delivery must renew entitlement through the paired workflow.
      // This offline command cannot turn a prior download into a new entitlement.
      requireMatch(!receipt.privateMarketplace && !receipt.privateUpdate);
      review.assertApprovedPackage(root, identity);
    };
    check();
    return await withVerifiedStaging(
      root,
      verified,
      publicKey,
      runtime.capabilities,
      async (staging, publish) => {
        const loaded = loadVerifiedDirectory(staging, publicKey);
        const sources = await checkBranches(db, { ...loaded.descriptor, packageDigest }, sha256);
        check();
        for (const source of sources) queue.assertSource(id, source, review.approvals());
        requireMatch(loadVerifiedDirectory(staging, publicKey).packageDigest === packageDigest);
        let retained;
        if (exists(target)) {
          assertRealDirectory(target);
          let existing;
          try {
            existing = loadVerifiedDirectory(target, publicKey);
          } catch (error) {
            // Do not treat transient access errors or media failures as corruption.
            if (error.code && error.code !== 'ENOENT' && !error.code.startsWith('extension_'))
              throw error;
          }
          if (existing) {
            requireMatch(existing.packageDigest === packageDigest);
            return { ...identity, repaired: false };
          }
          retained = '.damaged-' + crypto.randomUUID();
          fs.renameSync(target, path.join(versions, retained));
        }
        publish(target);
        requireMatch(loadVerifiedDirectory(target, publicKey).packageDigest === packageDigest);
        return { ...identity, repaired: true, retained };
      }
    );
  } finally {
    await lock.release();
  }
}
module.exports = { repairCurrent };
