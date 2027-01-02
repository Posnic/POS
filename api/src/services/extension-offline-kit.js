'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { ObjectId } = require('mongodb');
const semver = require('semver');
const { readExtensionFileAsync: read } = require('../../../src/extension-file');
const feed = require('../../../src/extension-update-feed');
const { MAX_ARCHIVE_BYTES, readExtensionArchive } = require('./extension-archive');
const runtime = require('./extension-runtime');
const queue = require('./extension-install-queue');
const policy = require('./extension-device-policy');
const review = require('./extension-release-review');

function check(value) {
  if (!value) throw Error('offline_kit_invalid');
}
async function readPolicy(db, scope) {
  const directory = process.env.POSNIC_EXTENSION_KIT_DIR;
  const keyFile = process.env.POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE;
  check(path.isAbsolute(directory || '') && path.isAbsolute(keyFile || ''));
  const stat = await fs.promises.lstat(directory);
  check(stat.isDirectory() && !stat.isSymbolicLink());
  const config = queue.configuration();
  const policyKey = crypto.createPublicKey(await read(keyFile, 8192));
  const publisherKey = crypto.createPublicKey(config.publicKey);
  check(policyKey.asymmetricKeyType === 'ed25519' && !policyKey.equals(publisherKey));
  const manifest = path.join(directory, 'kit.json');
  const signedBytes = await read(manifest, 1024 * 1024);
  const envelope = JSON.parse(signedBytes);
  check(
    typeof envelope.payload === 'string' &&
      typeof envelope.signature === 'string' &&
      crypto.verify(
        null,
        Buffer.from(envelope.payload),
        policyKey,
        Buffer.from(envelope.signature, 'base64')
      )
  );
  const {
    kind,
    license,
    branchId,
    issuedAt,
    expiresAt,
    assignments,
    review: approval,
  } = JSON.parse(envelope.payload);
  const now = Date.now();
  check(
    kind === 'posnic.extension-kit.v1' &&
      Number.isSafeInteger(issuedAt) &&
      issuedAt <= now &&
      Number.isSafeInteger(expiresAt) &&
      expiresAt > now &&
      expiresAt - issuedAt <= 7 * 86400000
  );
  check([license, branchId].every((v) => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v)));
  if (scope) check(String(scope.license) === license && String(scope.branchId) === branchId);
  const target = { license: new ObjectId(license), branch_id: new ObjectId(branchId) };
  check(
    await db.collection('branches').findOne({ _id: target.branch_id, license: target.license })
  );
  check(Array.isArray(assignments) && assignments.length && assignments.length <= 20);
  // The media, branch or signing configuration can change during a slow
  // archive read. Compare the exact verified bytes before committing effects.
  async function assertKitCurrent() {
    const device = await policy.assertDeviceBranches(db, [branchId]);
    check(
      await db
        .collection('branches')
        .findOne({ _id: target.branch_id, license: target.license }, { projection: { _id: 1 } })
    );
    const current = queue.configuration();
    check(
      current.root === config.root &&
        current.publicKey === config.publicKey &&
        process.env.POSNIC_EXTENSION_KIT_DIR === directory &&
        process.env.POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE === keyFile
    );
    const live = await fs.promises.lstat(directory);
    check(
      live.isDirectory() && !live.isSymbolicLink() && live.dev === stat.dev && live.ino === stat.ino
    );
    check(policyKey.equals(crypto.createPublicKey(await read(keyFile, 8192))));
    check((await read(manifest, 1024 * 1024)).equals(signedBytes));
    const verifiedAt = Date.now();
    check(issuedAt <= verifiedAt && verifiedAt < expiresAt);
    return device;
  }
  return {
    assignments,
    config,
    directory,
    target,
    license,
    branchId,
    expiresAt,
    approval,
    assertKitCurrent,
  };
}
async function provision(db, scope) {
  const {
    assignments,
    config,
    directory,
    target,
    license,
    branchId,
    expiresAt,
    approval,
    assertKitCurrent,
  } = await readPolicy(db, scope);
  const seen = new Set(),
    bundles = new Map();
  let total = 0;
  // Validate the full signed inventory before any write. Reconciliation is resumable per release.
  for (const row of assignments) {
    const { extensionId: id, releaseId, mode } = row;
    check(
      row.license === license &&
        row.branchId === branchId &&
        typeof id === 'string' &&
        /^[a-z][a-z0-9.-]{2,99}$/.test(id) &&
        !seen.has(id)
    );
    seen.add(id);
    check(policy.validRevision(row) && ['required', 'optional', 'recommended'].includes(mode));
    const prior = await db
      .collection('extension_device_assignments')
      .findOne({ ...target, extensionId: id });
    check(policy.validRevision(row, prior));
    if (mode !== 'required' && !row.ownerAssigned) continue;
    check(typeof releaseId === 'string' && /^[a-f0-9]{64}$/.test(releaseId));
    const entry = feed
      .verify(row.catalogue, config.publicKey)
      .extensions.find((e) => e.id === id && e.sha256 === releaseId);
    check(
      entry?.allowOfflineKit === true &&
        semver.satisfies(
          process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
          entry.posnicVersions
        )
    );
    review.assertAllowed({ root: config.root, id, sha256: releaseId });
    const bytes = await read(
      path.join(directory, releaseId + '.zip'),
      Math.min(MAX_ARCHIVE_BYTES, 64 * 1024 * 1024 - total)
    );
    total += bytes.length;
    check(crypto.createHash('sha256').update(bytes).digest('hex') === releaseId);
    const verified = await readExtensionArchive(bytes, {
      ...config,
      capabilities: runtime.capabilities,
    });
    check(
      verified.metadata.id === id &&
        verified.metadata.version === entry.version &&
        verified.metadata.accessPolicy
    );
    bundles.set(id, {
      bytes,
      version: entry.version,
      packageDigest: verified.packageDigest,
      sha256: releaseId,
    });
  }
  // Compression can change the ZIP digest without changing the signed
  // package. Check every verified identity before saving any assignment.
  for (const [id, { packageDigest, sha256 }] of bundles)
    review.assertAllowed({ root: config.root, id, packageDigest, sha256 });
  // Another setup attempt may have advanced a revision during verification.
  const latest = await db
    .collection('extension_device_assignments')
    .find(
      { ...target, extensionId: { $in: [...seen] } },
      {
        projection: {
          extensionId: 1,
          revision: 1,
          mode: 1,
          releaseId: 1,
          ownerRevision: 1,
          ownerAssigned: 1,
          ownerDeferred: 1,
          lastOwnerChoice: 1,
        },
      }
    )
    .limit(assignments.length + 1)
    .toArray();
  const current = new Map(latest.map((row) => [row.extensionId, row]));
  check(
    current.size === latest.length &&
      assignments.every((row) => policy.validRevision(row, current.get(row.extensionId)))
  );
  await assertKitCurrent();
  if (approval !== undefined) {
    require('./extension-kit-review').accept({
      root: config.root,
      license,
      branchId,
      envelope: approval,
      bundles,
      expiresAt,
    });
  }
  const results = [];
  for (const row of assignments) {
    const source = {
      publicKey: config.publicKey,
      offlineBytes: bundles.get(row.extensionId)?.bytes,
      kitExpiresAt: expiresAt,
      assertKitCurrent,
    };
    const state = await policy.reconcile(db, row, source, config);
    results.push({ id: row.extensionId, state });
  }
  return results;
}
module.exports = { provision, readPolicy };
