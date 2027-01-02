'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readExtensionArchive, MAX_ARCHIVE_BYTES } = require('./extension-archive');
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
async function checkDelivery(db, identity, sha256, receipt) {
  const { id, version, packageDigest } = identity;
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
    requireMatch(row.version === version && access.approvedDigest(row) === packageDigest);
    const grant = row.accessConsent;
    if (grant.archiveReview?.privateMarketplace) requireMatch(receipt.privateMarketplace);
    if (grant.archiveReview?.privateUpdate) requireMatch(receipt.privateUpdate);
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
    await policy.assertPinned(db, scopes[index], identity);
  }
  requireMatch(await scopesCurrent(db, scopes));
  requireMatch(JSON.stringify(rows) === JSON.stringify(await read()));
  for (const source of sources) queue.assertSource(id, source, review.approvals());
  return { rows, keys, scopes, read, sources };
}

async function checkBranches(db, descriptor, sha256, receipt) {
  const { id, version, packageDigest } = descriptor;
  const { rows, keys, scopes, read, sources } = await checkDelivery(
    db,
    descriptor,
    sha256,
    receipt
  );
  requireMatch(rows.every((row) => access.valid(descriptor, row.accessConsent)));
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
  return { sources, scopes };
}

// Only the paired gateway can supply a private repair. Never accept a URL,
// bearer token, local ZIP or cached catalogue as evidence of entitlement.
async function pairedArchive(db, identity, publicKey, check, checkDevice) {
  const feed = require('../../../src/extension-update-feed');
  const semver = require('semver');
  const { id, version } = identity;
  const source = feed.configuration();
  requireMatch(source.authorization);
  const pairing = () => {
    const current = feed.configuration();
    requireMatch(
      current.authorization?.url === source.authorization.url &&
        current.authorization.token === source.authorization.token &&
        current.publicKey === source.publicKey
    );
  };
  const listing = async (url = source.url) => {
    await checkDevice();
    pairing();
    const signal = AbortSignal.timeout(5000);
    const { envelope } = await feed.read({
      ...source,
      url,
      publicKey,
      fetcher: (url, options) => fetch(url, { ...options, signal }),
    });
    await checkDevice();
    pairing();
    return envelope;
  };
  const inspect = (envelope, expected) => {
    const entry = feed.verify(envelope, publicKey).extensions.find((item) => item.id === id);
    requireMatch(
      entry &&
        entry.version === version &&
        (!expected || entry.sha256 === expected) &&
        semver.satisfies(
          process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
          entry.posnicVersions
        ) &&
        entry.url ===
          new URL('/v1/extension-releases/' + id + '/' + entry.sha256 + '/bundle', source.url).href
    );
    const receipt = check(entry.sha256);
    requireMatch(!receipt.privateMarketplace || entry.marketplace === true);
    return entry;
  };
  let catalogue = await listing();
  let recoveryUrl, pinned;
  const head = feed.verify(catalogue, publicKey).extensions.find((item) => item.id === id);
  if (head && semver.gt(head.version, version)) {
    // Only a local grant can name the retained ZIP. Never follow an alternate
    // location supplied by a catalogue or substitute a newer package.
    const saved = await db.collection('extension_installations').findOne(
      {
        extensionId: id,
        version,
        packageDigest: identity.packageDigest,
        enabled: true,
        'accessConsent.archiveReview.status': 'approved',
      },
      { projection: { 'accessConsent.archiveReview.sha256': 1 } }
    );
    pinned = saved?.accessConsent?.archiveReview?.sha256;
    requireMatch(
      typeof pinned === 'string' && /^[a-f0-9]{64}$/.test(pinned) && pinned !== head.sha256
    );
    await checkDelivery(db, identity, pinned, check(pinned));
    recoveryUrl = new URL('/v1/extension-releases/' + id + '/' + pinned + '/recovery', source.url)
      .href;
    catalogue = await listing(recoveryUrl);
  }
  const entry = inspect(catalogue, pinned);
  // Compare the selected ZIP with local grants before transferring private bytes.
  // The full permission policy can only be checked after the signed ZIP is read.
  const { scopes } = await checkDelivery(db, identity, entry.sha256, check(entry.sha256));
  await checkDevice(scopes);
  pairing();
  inspect(catalogue, entry.sha256);
  const bytes = await feed.download(entry.url, MAX_ARCHIVE_BYTES, undefined, source.authorization);
  await checkDevice(scopes);
  requireMatch(crypto.createHash('sha256').update(bytes).digest('hex') === entry.sha256);
  return {
    bytes,
    async renew() {
      const envelope = await listing(recoveryUrl);
      const confirm = () => {
        pairing();
        inspect(envelope, entry.sha256);
      };
      confirm();
      return confirm;
    },
  };
}

// Stopped-host maintenance only. Never create a grant, a receipt or a new version.
// If interrupted between renames, the same command can fill the missing directory.
async function repairCurrent({ root, publicKey, db, id, packageDigest, bytes, paired = false }) {
  requireMatch(
    path.isAbsolute(root) &&
      /^[a-z][a-z0-9.-]{2,99}$/.test(id) &&
      /^[a-f0-9]{64}$/.test(packageDigest)
  );
  root = path.resolve(root);
  assertRealDirectory(root);
  // A replacement till may have exactly the same branch list. Keep the
  // original device and policy revision through transfer and local repair.
  const guard = policy.deviceGuard(await policy.assertDeviceBranches(db, []));
  const checkDevice = async (scopes = []) =>
    guard(
      await policy.assertDeviceBranches(
        db,
        scopes.map((scope) => scope.branchId)
      )
    );
  const lock = await acquireRuntimeLock(root);
  try {
    const directory = path.join(root, id);
    const versions = path.join(directory, 'versions');
    const checkLocation = () => {
      assertRealDirectory(versions);
      const receipts = path.join(directory, '.archive-receipts', packageDigest);
      requireMatch(exists(receipts));
      assertRealDirectory(receipts);
      requireMatch(
        !exists(path.join(directory, 'activation.pending.json')) &&
          !exists(path.join(root, '.activation-request.json'))
      );
      return pointer(directory, 'current');
    };
    const version = checkLocation();
    requireMatch(version);
    const target = path.join(versions, version);
    const identity = { id, version, packageDigest };
    const check = (sha256) => {
      requireMatch(checkLocation() === version);
      const receipt = review.checkReceipt(root, identity, { status: 'approved', sha256 });
      requireMatch(Boolean(receipt.privateMarketplace || receipt.privateUpdate) === paired);
      review.assertApprovedPackage(root, identity);
      return receipt;
    };
    requireMatch(paired ? bytes === undefined : Buffer.isBuffer(bytes));
    const delivery = paired
      ? await pairedArchive(db, identity, publicKey, check, checkDevice)
      : null;
    if (delivery) bytes = delivery.bytes;
    const verified = await readExtensionArchive(bytes, {
      publicKey,
      capabilities: runtime.capabilities,
    });
    requireMatch(
      verified.metadata.id === id &&
        verified.metadata.version === version &&
        verified.packageDigest === packageDigest
    );
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    check(sha256);
    return await withVerifiedStaging(
      root,
      verified,
      publicKey,
      runtime.capabilities,
      async (staging, publish) => {
        const loaded = loadVerifiedDirectory(staging, publicKey);
        const confirm = await delivery?.renew();
        const receipt = check(sha256);
        const { sources, scopes } = await checkBranches(
          db,
          { ...loaded.descriptor, packageDigest },
          sha256,
          receipt
        );
        await checkDevice(scopes);
        if (confirm) confirm();
        else check(sha256);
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
