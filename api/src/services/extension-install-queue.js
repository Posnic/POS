'use strict';
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const crypto = require('node:crypto');
const { readExtensionFile } = require('../../../src/extension-file');
const { checkPinnedHost, loadVerifiedDirectory } = require('./extension-package-loader');
const { activateStagedVersion, checkoutPending } = require('./extension-activation');
function configuration() {
  const root = process.env.POSNIC_EXTENSIONS_ROOT;
  const publicKey =
    process.env.POSNIC_EXTENSIONS_PUBLIC_KEY ||
    (process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE &&
      fs.readFileSync(process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE, 'utf8'));
  if (!path.isAbsolute(root || '') || !publicKey)
    throw Object.assign(new Error('extension_install_not_configured'), { status: 409 });
  return { root, publicKey };
}
const startupHolds = new Map();
function file(root) {
  return path.join(root, '.activation-request.json');
}
function read(root) {
  const filename = file(root);
  try {
    const request = JSON.parse(readExtensionFile(filename, 4096).toString('utf8'));
    // Only a missing file means an empty queue. Never let JSON null or
    // an incomplete request appear to leave the host open for installation.
    validate(request);
    return request;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function validate(request) {
  if (
    !request ||
    (request.sourceVersion !== undefined && request.sourceVersion !== 1) ||
    (request.tillLockDigest !== undefined &&
      (typeof request.tillLockDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(request.tillLockDigest))) ||
    (request.privateUpdate !== undefined &&
      (typeof request.privateUpdate !== 'string' ||
        !/^[a-f0-9]{64}$/.test(request.privateUpdate))) ||
    ['id', 'version', 'packageDigest', 'license', 'branchId'].some(
      (key) => typeof request[key] !== 'string'
    ) ||
    !/^[a-z][a-z0-9.-]{2,99}$/.test(request.id || '') ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(request.version || '') ||
    !/^[a-f0-9]{64}$/.test(request.packageDigest || '') ||
    !/^[a-f0-9]{24}$/.test(request.license || '') ||
    !/^[a-f0-9]{24}$/.test(request.branchId || '')
  )
    throw Object.assign(new Error('extension_install_queue_invalid'), { status: 422 });
}
function queue({
  root,
  publicKey,
  id,
  version,
  scope,
  beforeQueue,
  privateUpdate,
  archiveHash,
  recovery,
}) {
  const requested = {
    id,
    version,
    license: String(scope.license),
    branchId: String(scope.branchId),
    packageDigest: '0'.repeat(64),
  };
  validate(requested);
  const directory = path.resolve(root, id, 'versions', version);
  if (!directory.startsWith(path.resolve(root) + path.sep))
    throw new Error('extension_install_queue_invalid');
  const verified = loadVerifiedDirectory(directory, publicKey);
  if (verified.descriptor.id !== id || verified.descriptor.version !== version)
    throw new Error('extension_identity_mismatch');
  // Persist the identity read from the verified signed package, rather than
  // echoing HTTP fields into the activation journal.
  const request = {
    sourceVersion: 1,
    id: verified.descriptor.id,
    version: verified.descriptor.version,
    license: String(scope.license),
    branchId: String(scope.branchId),
    packageDigest: verified.packageDigest,
    ...(verified.descriptor.accessPolicy && { requiresConsent: true }),
    ...(privateUpdate !== undefined && { privateUpdate }),
  };
  validate(request);
  require('./extension-release-review').assertAllowed({
    root,
    id,
    packageDigest: verified.packageDigest,
  });
  if (recovery && !beforeQueue) throw Error('extension_recovery_version_changed');
  if (!recovery) {
    const digest = require('./extension-till-lock').inspect(
      root,
      request,
      publicKey,
      archiveHash ?? privateUpdate
    );
    if (digest) request.tillLockDigest = digest;
  }
  if (beforeQueue) {
    const descriptor = { ...verified.descriptor, packageDigest: verified.packageDigest };
    return Promise.resolve(beforeQueue(descriptor)).then((result) => {
      if (result?.waiting) return { id, version, waiting: result.waiting };
      if (result?.sharedPlan) request.sharedPlan = result.sharedPlan;
      if (result?.reviewedSource === true) request.reviewedSource = true;
      if (result?.rollbackFrom) request.rollbackFrom = result.rollbackFrom;
      if (recovery && !request.rollbackFrom) throw Error('extension_recovery_version_changed');
      return persist(root, request);
    });
  }
  return persist(root, request);
}
// A process exit can leave an unpublished write or a second name for
// the published request. Never infer abandonment from age alone.
function recoverQueueWrites(root) {
  let names;
  try {
    if (!fs.lstatSync(root).isDirectory()) return;
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    const match =
      /^\.activation-([1-9]\d{0,9})-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/.exec(
        name
      );
    if (!match) continue;
    const pid = Number(match[1]);
    if (pid === process.pid || pid > 0x7fffffff) continue;
    try {
      process.kill(pid, 0); // Existence check only. No signal is delivered.
      continue;
    } catch (error) {
      if (error.code !== 'ESRCH') continue;
    }
    try {
      const temporary = path.join(root, name);
      const info = fs.lstatSync(temporary, { bigint: true });
      if (!info.isFile() || info.size > 4096n) continue;
      if (info.nlink !== 1n) {
        if (info.nlink !== 2n) continue;
        const published = fs.lstatSync(file(root), { bigint: true });
        if (
          !published.isFile() ||
          !info.ino ||
          info.dev !== published.dev ||
          info.ino !== published.ino
        )
          continue;
      }
      const bytes = readExtensionFile(temporary, 4096);
      const prefix = Buffer.from('{"sourceVersion":1,"id":"');
      if (!bytes.subarray(0, prefix.length).equals(prefix.subarray(0, bytes.length))) continue;
      fs.unlinkSync(temporary);
    } catch {
      // Locked or unavailable files can be retried on the next startup.
    }
  }
}
function persist(root, request) {
  const existing = read(root);
  if (existing) {
    if (JSON.stringify(existing) === JSON.stringify(request)) return existing;
    // Concurrent final approvals can observe the same complete set of grants.
    if (
      request.sharedPlan &&
      existing.sharedPlan === request.sharedPlan &&
      existing.id === request.id &&
      existing.packageDigest === request.packageDigest
    )
      return existing;
    throw Object.assign(new Error('extension_install_already_queued'), { status: 409 });
  }
  const temporary = path.join(root, `.activation-${process.pid}-${crypto.randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(request));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(temporary, file(root));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw Object.assign(new Error('extension_install_queue_changed'), {
        code: 'extension_install_queue_changed',
        status: 409,
      });
    }
    startupHolds.delete(root);
  } catch (error) {
    // A failed flush can leave the entire unpublished request on disk.
    // Never unlink the shared queue or another installer's temporary file.
    try {
      fs.unlinkSync(temporary);
    } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') error.cleanupCode = cleanup.code;
    }
    throw error;
  }
  // The queue link is already committed. A locked temporary name can be
  // reclaimed by recoverQueueWrites after this process exits.
  try {
    fs.unlinkSync(temporary);
  } catch {
    // Never report a failed install for a request that will run on restart.
  }
  return request;
}
function assertCancellable(root, request) {
  if (fs.existsSync(path.join(root, request.id, 'activation.pending.json')))
    throw Object.assign(new Error('extension_activation_recovery_required'), { status: 409 });
}
function cancel({ root, scope }) {
  const request = read(root);
  if (!request) return;
  validate(request);
  if (request.license !== String(scope.license) || request.branchId !== String(scope.branchId))
    throw Object.assign(new Error('extension_install_scope_mismatch'), { status: 403 });
  assertCancellable(root, request);
  fs.unlinkSync(file(root));
  startupHolds.delete(root);
}
async function readSource(db, scope, id, packageDigest, required = false) {
  const filter = require('./extension-access').key(scope, { id });
  const pin = await db.collection('extension_release_pins').findOne({ ...filter, packageDigest });
  if (!pin && !required) return;
  if (!pin?.source) throw Object.assign(new Error('Missing release approval.'), { status: 409 });
  // Older pins stored the verified digest only on the parent record.
  // Always check the signed repository decision against those staged bytes.
  if (pin.source.packageDigest !== undefined && pin.source.packageDigest !== packageDigest)
    throw Object.assign(new Error('Release identity changed. Review the release again.'), {
      status: 409,
    });
  return { ...pin.source, packageDigest };
}
function assertSource(id, source, decisions) {
  const current = require('./extension-release-review').verdict(decisions, source);
  if (current.status !== 'approved' || current.id !== id || current.version !== source.version)
    throw Object.assign(
      new Error('Release approval unavailable or withdrawn. Review the release again.'),
      { status: 409 }
    );
  return true;
}
async function checkSource(db, scope, id, packageDigest, required = false) {
  const source = await readSource(db, scope, id, packageDigest, required);
  if (source) return assertSource(id, source, require('./extension-release-review').approvals());
}
// Report only the outcome to members of this queue. Never return another
// branch's approval, repository or archive identity to the requesting shop.
async function reviewPending(db, root, request) {
  validate(request);
  if (fs.existsSync(path.join(root, request.id, 'activation.pending.json'))) return 'recovering';
  try {
    const review = require('./extension-release-review');
    const { id, packageDigest, sharedPlan } = request;
    checkPinnedHost(root, request);
    require('./extension-till-lock').recheck(root, request);
    review.assertAllowed({ root, id, packageDigest });
    await checkSource(db, request, id, packageDigest, request.reviewedSource);
    if (sharedPlan) {
      const impact = await require('./extension-shared-update').inspect(
        db,
        request,
        request,
        request.rollbackFrom
      );
      if (impact?.plan !== sharedPlan || impact.waiting) return 'review-required';
    }
    const filter = sharedPlan
      ? { extensionId: id, 'pendingAccessConsent.sharedPlan': sharedPlan }
      : require('./extension-access').key(request, request);
    const rows = await db
      .collection('extension_installations')
      .find(
        { ...filter, 'pendingAccessConsent.packageDigest': packageDigest },
        {
          projection: {
            license: 1,
            branch_id: 1,
            accessRevision: 1,
            quarantinedDigests: 1,
            'pendingAccessConsent.revision': 1,
            'pendingAccessConsent.revoked': 1,
            'pendingAccessConsent.reviewedSource': 1,
            'pendingAccessConsent.selectionDigest': 1,
            'pendingAccessConsent.assignment': 1,
            'pendingAccessConsent.archiveReview': 1,
          },
        }
      )
      .toArray();
    if (!rows.length && request.requiresConsent) {
      const current = await db.collection('extension_installations').findOne(
        { ...require('./extension-access').key(request, request), enabled: true, packageDigest },
        {
          projection: {
            quarantinedDigests: 1,
            'accessConsent.packageDigest': 1,
            'accessConsent.revoked': 1,
          },
        }
      );
      if (
        current?.quarantinedDigests?.includes(packageDigest) ||
        current?.accessConsent?.packageDigest !== packageDigest ||
        current.accessConsent.revoked
      )
        return 'review-required';
    }
    for (const row of rows) {
      if (
        row.quarantinedDigests?.includes(packageDigest) ||
        !Number.isSafeInteger(row.accessRevision) ||
        row.accessRevision <= 0 ||
        row.pendingAccessConsent?.revision !== row.accessRevision ||
        row.pendingAccessConsent.revoked
      )
        return 'review-required';
      if (sharedPlan && row.pendingAccessConsent?.reviewedSource)
        await checkSource(
          db,
          { license: row.license, branchId: row.branch_id },
          id,
          packageDigest,
          true
        );
      if (
        row.pendingAccessConsent?.selectionDigest ||
        (!request.rollbackFrom && row.pendingAccessConsent?.archiveReview)
      )
        await require('./extension-github').checkSelection(
          db,
          { license: row.license, branchId: row.branch_id },
          request,
          row.pendingAccessConsent.selectionDigest,
          { root, checkPinnedHost }
        );
      if (row.pendingAccessConsent?.assignment)
        await require('./extension-device-policy').assertAssignment(
          db,
          { license: row.license, branchId: row.branch_id },
          request,
          row.pendingAccessConsent.assignment
        );
      const decision = row.pendingAccessConsent?.archiveReview;
      if (decision) review.checkReceipt(root, request, decision);
    }
    if (request.privateUpdate)
      review.checkReceipt(root, request, { sha256: request.privateUpdate, status: 'approved' });
    review.assertApprovedPackage(root, request);
    const hold = startupHolds.get(root);
    if (hold === 'waiting-checkout' && !(await checkoutPending(db, id))) return;
    return hold;
  } catch (error) {
    if (error.code === 'extension_host_mismatch') return 'incompatible-host';
    if (error.code === 'extension_activation_checkout_pending') return 'waiting-checkout';
    return 'review-required';
  }
}
// Earlier clients persisted the approved archive hash but not the delivery
// channel. On connected tills never infer a ZIP identity from the version.
function connectedLegacy(request, desktopPolicy) {
  if (
    request.sourceVersion === 1 ||
    request.rollbackFrom ||
    request.privateUpdate ||
    (!request.sharedPlan && request.reviewedSource)
  )
    return false;
  if (desktopPolicy === 'paired' || process.env.POSNIC_EXTENSION_POLICY_SYNC === '1') return true;
  const file = process.env.POSNIC_EXTENSION_CLOUD_CONFIG;
  try {
    return Boolean(file && fs.lstatSync(file, { throwIfNoEntry: false }));
  } catch {
    // An unreadable pairing file cannot establish a standalone installation.
    return true;
  }
}
// A manager may check the source before interrupting sales with a restart.
// Never clear the hold or reuse the result as activation authority.
async function checkPausedAssignment(db, root, scope, target) {
  const pending = read(root);
  if (
    !pending ||
    pending.sharedPlan ||
    pending.license !== String(scope.license) ||
    pending.branchId !== String(scope.branchId) ||
    pending.id !== target?.id ||
    pending.version !== target?.version
  )
    return 'changed';
  const hold = await reviewPending(db, root, pending);
  if (hold !== 'waiting-network' && hold !== 'waiting-kit') return 'changed';
  const row = await db.collection('extension_installations').findOne(
    {
      ...require('./extension-access').key(scope, pending),
      'pendingAccessConsent.packageDigest': pending.packageDigest,
    },
    { projection: { license: 1, branch_id: 1, packageDigest: 1, pendingAccessConsent: 1 } }
  );
  try {
    const marketplace = require('./extension-marketplace');
    const grant =
      row?.pendingAccessConsent &&
      marketplace.pendingSource(row, row.pendingAccessConsent, connectedLegacy(pending));
    if (
      !grant?.assignment &&
      !grant?.archiveReview?.privateMarketplace &&
      !grant?.archiveReview?.privateUpdate &&
      !pending.privateUpdate
    )
      return 'changed';
    if (!grant?.assignment)
      await marketplace.verifyPending(pending, grant ? [grant] : [], pending.privateUpdate);
    else
      await require('./extension-device-policy').verifyStartup(
        db,
        pending,
        [{ row, grant }],
        hold === 'waiting-network' ? 'paired' : 'kit'
      );
  } catch (error) {
    if (error.code === 'extension_assignment_offline') return 'offline';
    if (error.code === 'extension_assignment_kit_unavailable') return 'missing-kit';
    return 'changed';
  }
  const latest = read(root);
  if (JSON.stringify(latest) !== JSON.stringify(pending)) return 'changed';
  return 'confirmed';
}
function snapshot(root) {
  const request = read(root);
  if (!request) return null;
  // A cancelled request can be queued again with identical fields.
  const initial = fs.statSync(file(root), { bigint: true });
  function stillQueued() {
    if (!isDeepStrictEqual(read(root), request)) return false;
    const current = fs.statSync(file(root), { bigint: true });
    return (
      current.dev === initial.dev &&
      current.ino === initial.ino &&
      current.birthtimeNs === initial.birthtimeNs
    );
  }
  function assertQueued() {
    if (!stillQueued()) {
      const code = 'extension_install_queue_changed';
      throw Object.assign(new Error(code), { code, status: 409 });
    }
  }
  return { request, stillQueued, assertQueued };
}
async function apply({ root, publicKey, db, desktopPolicy }) {
  recoverQueueWrites(root);
  const queued = snapshot(root);
  if (!queued) return null;
  const { request, stillQueued, assertQueued } = queued;
  const verified = loadVerifiedDirectory(
    path.join(root, request.id, 'versions', request.version),
    publicKey
  );
  if (verified.packageDigest !== request.packageDigest)
    throw new Error('extension_install_digest_changed');
  require('./extension-release-review').assertAllowed({
    root,
    id: request.id,
    packageDigest: verified.packageDigest,
  });
  if (!request.rollbackFrom)
    await require('./extension-device-policy').assertPinned(db, request, request);
  await checkSource(db, request, request.id, request.packageDigest, request.reviewedSource);
  const result = await activateStagedVersion({
    assertQueued() {
      require('./extension-till-lock').recheck(root, request, publicKey);
      assertQueued();
    },
    desktopPolicy,
    root,
    publicKey,
    db,
    id: request.id,
    version: request.version,
    requestedByShop: true,
    privateUpdate: request.privateUpdate,
    legacySource: connectedLegacy(request, desktopPolicy),
    sharedPlan: request.sharedPlan,
    reviewedSource: request.reviewedSource,
    rollbackFrom: request.rollbackFrom,
    enableScopes: [{ license: request.license, branchId: request.branchId }],
  }).catch((error) => {
    const hold = {
      extension_activation_checkout_pending: 'waiting-checkout',
      extension_assignment_changed: 'review-required',
      extension_assignment_offline: 'waiting-network',
      extension_assignment_kit_unavailable: 'waiting-kit',
      extension_assignment_setup_pending: 'waiting-setup',
    }[error.code];
    if (hold) startupHolds.set(root, hold);
    throw error;
  });
  // Releasing the runtime lock is asynchronous. Preserve any later request.
  if (stillQueued()) {
    fs.unlinkSync(file(root));
    startupHolds.delete(root);
  }
  return result;
}
module.exports = {
  configuration,
  snapshot,
  read,
  queue,
  cancel,
  apply,
  checkSource,
  readSource,
  assertSource,
  assertCancellable,
  reviewPending,
  checkPausedAssignment,
};
