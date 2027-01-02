'use strict';
const crypto = require('node:crypto');
const semver = require('semver');
const { ObjectId } = require('mongodb');
const feed = require('../../../src/extension-update-feed');
const access = require('./extension-access');
const queue = require('./extension-install-queue');
const runtime = require('./extension-runtime');
const { readExtensionArchive, MAX_ARCHIVE_BYTES } = require('./extension-archive');
const installation = require('./extension-installation');

const validId = (value) => typeof value === 'string' && /^[a-z][a-z0-9.-]{2,99}$/.test(value);
const validScope = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const collection = (db) => db.collection('extension_device_assignments');
async function required(db, scope, id) {
  return Boolean(await collection(db).findOne({ ...access.key(scope, { id }), mode: 'required' }));
}
function assertAvailable(row) {
  if (!row) return;
  if (row.state === 'quarantined')
    throw Object.assign(Error('This release is quarantined for this branch.'), {
      code: 'extension_version_quarantined',
      status: 409,
    });
  require('./extension-release-review').assertAllowed({
    root: process.env.POSNIC_EXTENSIONS_ROOT,
    id: row.extensionId,
    packageDigest: row.packageDigest || row.stagingDigest,
    sha256: row.releaseId,
  });
  if (row.kitExpiresAt && row.kitExpiresAt <= Date.now())
    throw Object.assign(Error('Refresh the assignment before installing this release.'), {
      status: 409,
    });
}
async function assertPinned(db, scope, descriptor) {
  const row = await collection(db).findOne({ ...access.key(scope, descriptor), mode: 'required' });
  assertAvailable(row);
  if (row && (!row.packageDigest || row.packageDigest !== descriptor.packageDigest))
    throw Object.assign(Error('Only the version assigned by Posnic may be installed.'), {
      status: 409,
    });
}
async function pending(db, scope) {
  const rows = await collection(db)
    .find({
      license: scope.license,
      branch_id: scope.branchId,
      $or: [{ mode: { $in: ['required', 'recommended'] } }, { ownerAssigned: true }],
    })
    .limit(500)
    .toArray();
  return require('./extension-recommendations').present(db, scope, rows);
}
function assignmentOf(row) {
  return {
    branchId: String(row.branch_id),
    revision: row.revision,
    ownerRevision: row.ownerRevision || 0,
    mode: row.mode,
    releaseId: row.releaseId,
  };
}
function matchesAssignment(row, expected) {
  const actual = assignmentOf(row);
  return (
    (row.mode === 'required' || row.ownerAssigned === true) &&
    Object.keys(actual).every((key) => actual[key] === expected?.[key])
  );
}
async function assertAssignment(db, scope, descriptor, expected) {
  const row = await collection(db).findOne(access.key(scope, descriptor));
  if (
    !row ||
    !matchesAssignment(row, expected) ||
    row.version !== descriptor.version ||
    row.packageDigest !== descriptor.packageDigest ||
    !['needs-approval', 'queued', 'conflict'].includes(row.state)
  )
    throw Object.assign(
      Error('This till assignment changed. Refresh Extensions and review it again.'),
      {
        status: 409,
        code: 'extension_assignment_changed',
      }
    );
  assertAvailable(row);
  return assignmentOf(row);
}
async function review(db, scope, id) {
  if (!validId(id)) throw Error('invalid_assignment');
  const key = access.key(scope, { id });
  const row = await collection(db).findOne({
    ...key,
    $or: [{ mode: 'required' }, { ownerAssigned: true }],
    state: 'needs-approval',
  });
  if (!row?.packageDigest || !row.accessReview) throw Error('assignment_unavailable');
  assertAvailable(row);
  const installed = await db.collection('extension_installations').findOne(key);
  access.assertNotQuarantined(installed, row.packageDigest);
  return {
    id,
    version: row.version,
    packageDigest: row.packageDigest,
    accessReview: row.accessReview,
    assignment: assignmentOf(row),
    assignmentBranch: scope.branch?.branch_name,
    archiveReview: require('./extension-release-review').checkArchive({
      id,
      version: row.version,
      sha256: row.releaseId,
    }),
    accessRevision: installed?.accessRevision || 0,
  };
}
// Central mandates temporarily hide shop choices. Keep only the revision
// and decision needed to reject a stale selection when the mandate ends.
function ownerChoice(row) {
  if (!row?.ownerRevision) return row?.lastOwnerChoice;
  return {
    ownerRevision: row.ownerRevision,
    ownerAssigned: Boolean(row.ownerAssigned),
    ...(row.ownerAssigned && { releaseId: row.releaseId }),
    ...(row.ownerDeferred && { ownerDeferred: true, kitExpiresAt: row.kitExpiresAt }),
  };
}

function validRevision(row, previous, paired = false) {
  const { mode, revision, releaseId, ownerRevision = 0, ownerAssigned = false } = row;
  if (
    (row.ownerDeferred !== undefined &&
      (paired ||
        row.ownerDeferred !== true ||
        row.ownerAssigned !== false ||
        !ownerRevision ||
        !['optional', 'recommended'].includes(mode) ||
        row.catalogue != null ||
        (mode === 'optional' && releaseId !== null))) ||
    !Number.isSafeInteger(ownerRevision) ||
    ownerRevision < 0 ||
    typeof ownerAssigned !== 'boolean' ||
    (ownerAssigned && !ownerRevision) ||
    (ownerRevision && mode === 'required') ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    (!revision && !ownerRevision)
  )
    return false;
  if (!previous) return true;
  const samePolicy = previous.revision === revision;
  if (!Number.isSafeInteger(previous.revision) || previous.revision > revision) return false;
  if (samePolicy && (previous.mode !== mode || (previous.ownerRevision || 0) > ownerRevision))
    return false;

  // The shop and central counters advance independently. A newer central
  // revision cannot restore an old shop selection or change its package.
  const choice = ownerChoice(previous);
  if (choice && ownerRevision) {
    if (ownerRevision < choice.ownerRevision) return false;
    if (ownerRevision === choice.ownerRevision) {
      // Only a live paired response can resolve the till list omitted by a kit.
      if (!paired && choice.ownerDeferred !== row.ownerDeferred) return false;
      if (ownerAssigned !== choice.ownerAssigned) {
        return (
          paired &&
          choice.ownerDeferred === true &&
          ownerAssigned &&
          Number.isSafeInteger(choice.kitExpiresAt) &&
          typeof releaseId === 'string' &&
          /^[a-f0-9]{64}$/.test(releaseId)
        );
      }
      if (ownerAssigned && releaseId !== choice.releaseId) return false;
    }
  }
  return (
    !samePolicy || (previous.ownerRevision || 0) < ownerRevision || previous.releaseId === releaseId
  );
}
// A signed catalogue may be refreshed repeatedly before a till restarts.
// Reuse only the exact ZIP previously staged for this assignment. Recheck
// the verified files and current withdrawal list, never just the version.
function cachedPackage(config, previous, entry) {
  const { id, version, sha256 } = entry;
  const packageDigest = previous?.packageDigest || previous?.stagingDigest;
  if (
    previous?.releaseId !== sha256 ||
    previous.version !== version ||
    !/^[a-f0-9]{64}$/.test(packageDigest || '')
  )
    return;
  const path = require('node:path');
  const base = path.join(config.root, id);
  const directory = path.join(base, 'versions', version);
  try {
    require('../../../src/extension-file').readExtensionFile(
      path.join(base, '.archive-receipts', packageDigest, sha256),
      0
    );
    const loaded = require('./extension-package-loader').loadVerifiedDirectory(
      directory,
      config.publicKey
    );
    if (
      loaded.packageDigest !== packageDigest ||
      loaded.descriptor.id !== id ||
      loaded.descriptor.version !== version ||
      !loaded.descriptor.accessPolicy
    )
      return;
    require('./extension-release-review').assertAllowed({
      root: config.root,
      id,
      packageDigest,
      sha256,
    });
    return { ...loaded.descriptor, packageDigest };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
// Local branch records can outlive the device assignment. Require the current
// replica readiness record even when a signed package is already on disk.
async function assertDeviceBranches(db, branches) {
  if (!process.env.POSNIC_MANAGED_PROFILE) return;
  const device = await require('../utils/managed-profile').assignmentFor(db);
  if (device && branches.every((id) => device.branches.includes(String(id)))) return device;
  const code = device ? 'extension_assignment_changed' : 'extension_assignment_setup_pending';
  throw Object.assign(new Error(code), { code, status: 409 });
}
function assignmentFailure(code) {
  throw Object.assign(new Error(code), { code, status: 409 });
}
function pairingGuard(source) {
  const { url, token } = source.authorization;
  const { publicKey } = source;
  return () => {
    let current;
    try {
      current = feed.configuration();
    } catch {
      assignmentFailure('extension_assignment_offline');
    }
    if (!current?.authorization) assignmentFailure('extension_assignment_offline');
    if (
      current.authorization.url !== url ||
      current.authorization.token !== token ||
      current.publicKey !== publicKey
    )
      assignmentFailure('extension_assignment_changed');
  };
}
function deviceGuard(device, checkPairing) {
  return (live) => {
    if (
      live?.deviceId !== device?.deviceId ||
      live?.tenantDb !== device?.tenantDb ||
      live?.revision !== device?.revision ||
      live?.deviceType !== device?.deviceType
    ) {
      assignmentFailure('extension_assignment_changed');
    }
    checkPairing?.();
  };
}
async function reconcile(db, row, source, config) {
  const { extensionId: id, license, branchId, mode, revision, releaseId } = row;
  if (
    !validId(id) ||
    !validScope(license) ||
    !validScope(branchId) ||
    !validRevision(row) ||
    !['optional', 'required', 'recommended'].includes(mode)
  )
    throw Error('invalid_assignment');
  const scope = { license: new ObjectId(license), branchId: new ObjectId(branchId) };
  if (!(await db.collection('branches').findOne({ _id: scope.branchId, license: scope.license })))
    throw Error('branch_not_linked');
  const device = await assertDeviceBranches(db, [branchId]);
  const checkDevice = source.checkDevice || deviceGuard(device);
  checkDevice(device);
  const checkDelivery = async () => {
    const live = source.assertKitCurrent
      ? await source.assertKitCurrent()
      : await assertDeviceBranches(db, [branchId]);
    checkDevice(live);
  };
  const key = access.key(scope, { id });
  const _id = JSON.stringify([license, branchId, id]);
  let previous = await collection(db).findOne({ _id });
  const paired = Boolean(source.authorization && !source.kitExpiresAt && !source.offlineBytes);
  if (row.ownerDeferred && !source.kitExpiresAt) throw Error('invalid_assignment');
  if (!validRevision(row, previous, paired)) return 'conflict';
  let firstTransfer;
  const checkTransfer = async () => {
    try {
      await checkDelivery();
    } catch (error) {
      // If pairing changed during this first transfer, retire only our
      // provisional row. A newer policy or a successful retry owns its row.
      if (
        firstTransfer &&
        ['extension_assignment_changed', 'extension_assignment_setup_pending'].includes(error.code)
      ) {
        await collection(db).deleteOne({
          _id,
          deliveryRevision: firstTransfer,
          transferPending: true,
        });
      }
      throw error;
    }
  };
  const save = async (state, details = {}) => {
    await checkTransfer();
    const value = { _id, ...key, mode, revision, state, releaseId, ...details };
    const previousChoice = ownerChoice(previous);
    if (row.ownerRevision)
      Object.assign(value, { ownerRevision: row.ownerRevision, ownerAssigned: row.ownerAssigned });
    else if (previousChoice) value.lastOwnerChoice = previousChoice;
    if (source.kitExpiresAt) value.kitExpiresAt = source.kitExpiresAt;
    if (row.ownerDeferred) value.ownerDeferred = true;
    // Downloads can finish out of order without a policy revision change.
    // Fence local transitions too, including a retry that returns to the same
    // approval state after staging. Keep equivalent polls byte-for-byte stable.
    const changed = [
      'state',
      'version',
      'releaseId',
      'packageDigest',
      'stagingDigest',
      'kitExpiresAt',
      'transferPending',
    ].some((field) => previous?.[field] !== value[field]);
    if (changed) value.deliveryRevision = crypto.randomUUID();
    else if (previous?.deliveryRevision) value.deliveryRevision = previous.deliveryRevision;
    const result = await collection(db).replaceOne(
      {
        _id,
        revision: previous?.revision ?? { $exists: false },
        ownerRevision: previous?.ownerRevision ?? { $exists: false },
        ownerDeferred: previous?.ownerDeferred ?? { $exists: false },
        deliveryRevision: previous?.deliveryRevision ?? { $exists: false },
      },
      value,
      {
        upsert: !previous,
      }
    );
    if (!result.matchedCount && !result.upsertedCount) throw Error('assignment_changed');
    previous = value;
    firstTransfer = value.transferPending ? value.deliveryRevision : undefined;
    return state;
  };
  if (mode === 'recommended' && !row.ownerAssigned) {
    let details;
    try {
      details = require('./extension-recommendations').describe(row, source);
    } catch {
      // Withdraw stale review controls even if the incoming catalogue is invalid.
      return save('unavailable');
    }
    return save(mode, details);
  }
  if (mode !== 'required' && !row.ownerAssigned) return save(mode);
  if (!row.catalogue) return save('unavailable');
  const catalogue = feed.verify(row.catalogue, source.publicKey);
  const entry = catalogue.extensions.find((item) => item.id === id && item.sha256 === releaseId);
  if (
    !entry ||
    !semver.satisfies(
      process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
      entry.posnicVersions
    )
  )
    return save('unavailable');
  const { version } = entry;
  if (
    source.offlineBytes
      ? entry.allowOfflineKit !== true
      : !source.authorization ||
        entry.url !==
          new URL(
            '/v1/extension-releases/' + id + '/' + releaseId + '/bundle',
            source.authorization.url
          ).href
  )
    return save('unavailable', { version });
  // A cached delivery may have been withdrawn by signed package identity,
  // including through another ZIP. Keep only a cache hint until verified again.
  const cachedDigest =
    previous?.releaseId === releaseId && previous.version === version
      ? previous.packageDigest || previous.stagingDigest
      : undefined;
  try {
    require('./extension-release-review').assertAllowed({
      root: config.root,
      id,
      packageDigest: cachedDigest,
      sha256: releaseId,
    });
  } catch (error) {
    if (!['extension_release_withdrawn', 'extension_review_unavailable'].includes(error.code))
      throw error;
    return save('unavailable', { version, ...(cachedDigest && { stagingDigest: cachedDigest }) });
  }
  let installed = await db.collection('extension_installations').findOne(key);
  async function disabled() {
    const namespace = await db
      .collection('extension_namespaces')
      .findOne(key, { projection: { lifecycle: 1 } });
    return namespace?.lifecycle?.enabled === false || namespace?.lifecycle?.installed === false;
  }
  // A branch stop takes priority in the delivery report. Keep the digest
  // only as a cache hint so a later refresh still enforces quarantine.
  if (await disabled()) {
    const digest =
      previous?.releaseId === releaseId && (previous.packageDigest || previous.stagingDigest);
    return save('disabled', { version, ...(digest && { stagingDigest: digest }) });
  }
  // The exact quarantined package stays blocked across policy changes,
  // even if it remains loaded for a different branch on this host.
  if (cachedDigest && installed?.quarantinedDigests?.includes(cachedDigest))
    return save('quarantined', { version, packageDigest: cachedDigest });
  if (
    installed?.enabled &&
    installed.version === version &&
    runtime.get(id)?.packageDigest === installed.packageDigest &&
    previous?.releaseId === releaseId &&
    previous.version === version &&
    previous.packageDigest === installed.packageDigest
  )
    return save('installed', { version, packageDigest: installed.packageDigest });
  if (
    installed?.version &&
    semver.valid(installed.version) &&
    semver.gt(installed.version, version)
  )
    return save('conflict', { version });
  // The kit reader verifies every supplied archive before reconciling any
  // assignment. A repeat check can now reuse the same verified files as a paired till.
  let descriptor = cachedPackage(config, previous, entry);
  if (!descriptor) {
    let bytes, verified;
    // A hard exit while reading the first bundle must not erase the known
    // requirement. Never persist a partial ZIP, credentials or an install pin.
    if (paired && mode === 'required' && !previous) {
      await save('unavailable', { version, transferPending: true });
    }
    if (paired) await checkTransfer();
    try {
      bytes =
        source.offlineBytes ||
        (await feed.download(entry.url, MAX_ARCHIVE_BYTES, source.fetcher, source.authorization));
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== releaseId)
        return save('unavailable', { version });
      verified = await readExtensionArchive(bytes, {
        ...config,
        capabilities: runtime.capabilities,
      });
    } catch {
      // Record the failed delivery against this revision, without touching the
      // installed version or exposing transport details in the device report.
      return save('unavailable', { version });
    }
    if (
      verified.metadata.id !== id ||
      verified.metadata.version !== version ||
      !verified.metadata.accessPolicy
    )
      return save('unavailable', { version });
    if (installed?.quarantinedDigests?.includes(verified.packageDigest))
      return save('quarantined', { version, packageDigest: verified.packageDigest });
    // Journal the verified delivery for this branch before committing files.
    // A staging digest is never an installation pin or permission grant.
    if (!source.offlineBytes)
      await save('unavailable', { version, stagingDigest: verified.packageDigest });
    await checkDelivery();
    let staged;
    try {
      staged = await installation.stageExtensionArchive(bytes, config);
    } catch (error) {
      if (!['extension_release_withdrawn', 'extension_review_unavailable'].includes(error.code))
        throw error;
      return save('unavailable', { version, stagingDigest: verified.packageDigest });
    }
    descriptor = {
      ...require('./extension-package-loader').loadVerifiedDirectory(
        staged.directory,
        config.publicKey
      ).descriptor,
      packageDigest: staged.packageDigest,
    };
  }
  const { packageDigest } = descriptor;
  // Recovery may have paused or quarantined this release during the download.
  await checkDelivery();
  if (await disabled()) return save('disabled', { version, stagingDigest: packageDigest });
  installed = await db.collection('extension_installations').findOne(key);
  if (installed?.quarantinedDigests?.includes(packageDigest))
    return save('quarantined', { version, packageDigest });
  if (
    installed?.version &&
    semver.valid(installed.version) &&
    semver.gt(installed.version, version)
  )
    return save('conflict', { version });
  const grant = access.pendingGrant(descriptor, installed);
  const staleAssignment =
    grant?.assignment &&
    !matchesAssignment({ ...row, branch_id: scope.branchId }, grant.assignment);
  if (
    installed?.enabled &&
    runtime.get(id)?.packageDigest === packageDigest &&
    installed.packageDigest === packageDigest
  )
    return save('installed', { version, packageDigest });
  const accessReview = require('../../../src/extension-access-policy').review(
    descriptor.accessPolicy
  );
  if (
    !grant &&
    (installed?.pendingAccessConsent?.packageDigest === packageDigest ||
      !access.valid(descriptor, installed?.accessConsent))
  )
    return save('needs-approval', { version, packageDigest, accessReview });
  if (grant) {
    if (staleAssignment) return save('needs-approval', { version, packageDigest, accessReview });
    if (grant.archiveReview) {
      try {
        require('./extension-release-review').checkReceipt(
          config.root,
          descriptor,
          grant.archiveReview
        );
      } catch (error) {
        if (error.code !== 'extension_review_changed') throw error;
        return save('needs-approval', {
          version,
          packageDigest,
          accessReview,
        });
      }
    }
  }
  const queued = queue.read(config.root);
  if (installed?.pendingAccessConsent?.sharedPlan) {
    if (
      queued?.sharedPlan === installed.pendingAccessConsent.sharedPlan &&
      queued.packageDigest === packageDigest &&
      queued.id === id
    )
      return save('queued', { version, packageDigest });
    return save('needs-approval', { version, packageDigest, accessReview });
  }
  if (queued)
    return save(
      queued.id === id &&
        queued.packageDigest === packageDigest &&
        queued.license === license &&
        queued.branchId === branchId
        ? 'queued'
        : 'conflict',
      { version, packageDigest }
    );
  await queue.queue({
    ...config,
    id,
    version,
    scope,
    archiveHash: releaseId,
    beforeQueue: async (candidate) => {
      if (candidate.packageDigest !== packageDigest) throw Error('assignment_changed');
      const reviewedSource = await queue.checkSource(db, scope, id, packageDigest);
      await checkDelivery();
      require('./extension-release-review').assertApprovedPackage(config.root, candidate);
      return { reviewedSource };
    },
  });
  return save('queued', { version, packageDigest });
}
async function connectorState(db, row, state, observe) {
  if (state !== 'installed') return;
  const descriptor = runtime.get(row.extensionId);
  if (!descriptor?.desktopConnector) return;
  try {
    const { license, branchId, extensionId } = row;
    const binding = { license, branchId, extensionId, packageDigest: descriptor.packageDigest };
    if (!observe) return 'unknown';
    const value = await observe(descriptor.desktopConnector, binding);
    if (value === 'unknown') return value;
    await access.assertCurrent(db, binding, descriptor, ['background.run']);
    if (!require('./extension-desktop-grants').active(binding))
      return value === 'disabled' ? 'disabled' : 'setup-required';
    return [
      'running',
      'restarting',
      'stopped',
      'failed',
      'disabled',
      'setup-required',
      'version-mismatch',
    ].includes(value)
      ? value
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

function gatewayRequest(source, fetcher, timeout) {
  const base = new URL(source.authorization.url);
  if (
    base.protocol !== 'https:' ||
    base.pathname !== '/v1/extension-releases/catalogue' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw Error('gateway_invalid');
  const headers = {
    authorization: 'Bearer ' + source.authorization.token,
    'content-type': 'application/json',
  };
  return (name, options) =>
    fetcher(new URL('/v1/extension-releases/' + name, base), {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      ...options,
    });
}
// Approval is independent of device authentication and shop consent. Only
// a complete, current device inventory can replace the signed local snapshot.
async function receiveReview(db, source, assignments, envelope) {
  if (process.env.POSNIC_EXTENSION_REVIEWS_FILE) return;
  const inventory = new Map(),
    licenses = new Set(),
    seen = new Set(),
    branches = new Set();
  const origin = new URL(source.authorization.url).origin;
  // A withdrawal must still work after its catalogue expires or is removed.
  const review = require('./extension-release-review');
  const decisions = review.verifyReview(envelope, review.issuerKey(), Date.now(), {
    root: process.env.POSNIC_EXTENSIONS_ROOT,
    readOnly: true,
  });
  if (!Array.isArray(decisions) || decisions.length > 500) throw Error('invalid_assignment');
  const blocked = new Set(decisions.filter((d) => d.status === 'blocked').map((d) => d.sha256));
  for (const row of assignments) {
    const { license, branchId, extensionId: id, releaseId, mode } = row;
    const _id = JSON.stringify([license, branchId, id]);
    if (
      !validScope(license) ||
      !validScope(branchId) ||
      !validId(id) ||
      !['required', 'recommended', 'optional'].includes(mode) ||
      seen.has(_id) ||
      !validRevision(row, await collection(db).findOne({ _id }), true)
    )
      throw Error('invalid_assignment');
    seen.add(_id);
    if (mode !== 'required' && !row.ownerAssigned) continue;
    if (
      typeof releaseId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(releaseId) ||
      !(await db
        .collection('branches')
        .findOne({ _id: new ObjectId(branchId), license: new ObjectId(license) }))
    )
      throw Error('branch_not_linked');
    branches.add(branchId);
    licenses.add(license);
    let version;
    if (row.catalogue && !blocked.has(releaseId)) {
      const entry = feed
        .verify(row.catalogue, source.publicKey)
        .extensions.find((item) => item.id === id && item.sha256 === releaseId);
      if (
        !entry ||
        entry.url !== origin + '/v1/extension-releases/' + id + '/' + releaseId + '/bundle'
      )
        throw Error('invalid_assignment');
      version = entry.version;
    }
    const prior = inventory.get(releaseId);
    if (prior && (prior.id !== id || prior.version !== version)) throw Error('invalid_assignment');
    inventory.set(releaseId, { id, version });
  }
  const live = await assertDeviceBranches(db, [...branches]);
  source.checkDevice?.(live);
  const pairing = crypto
    .createHash('sha256')
    .update(JSON.stringify([origin, [...licenses].sort()]))
    .digest('hex');
  require('./extension-kit-review').acceptPaired({
    root: process.env.POSNIC_EXTENSIONS_ROOT,
    pairing,
    envelope,
    inventory,
  });
  if (!blocked.size) return;
  const receipt = crypto.createHash('sha256').update(envelope.payload).digest('hex');
  // An unavailable download alone is never a withdrawal acknowledgement.
  // Recheck persisted trust after reconciliation and before reporting.
  return (row) => {
    if (
      !blocked.has(row.releaseId) ||
      (!row.ownerAssigned && row.mode !== 'required') ||
      process.env.POSNIC_EXTENSION_REVIEWS_FILE
    )
      return;
    const current = review.configuredReview();
    if (current.envelope.payload !== envelope.payload) return;
    review.verifyReview(current.envelope, current.key, Date.now(), {
      root: process.env.POSNIC_EXTENSIONS_ROOT,
      readOnly: true,
    });
    return receipt;
  };
}
async function readAssignments(request, db, source) {
  const response = await request('assignments', { method: 'GET' });
  if (!response.ok) throw Error('policy_unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1000000) throw Error('policy_limit');
    chunks.push(Buffer.from(chunk));
  }
  const { assignments, review } = JSON.parse(Buffer.concat(chunks));
  if (!Array.isArray(assignments) || assignments.length > 500) throw Error('policy_limit');
  const blockReceipt =
    review === undefined ? undefined : await receiveReview(db, source, assignments, review);
  return { assignments, blockReceipt };
}

// A paired till may have been offline when a shop withdrew a queued assignment.
// Refresh signed decisions before switching. Reporting and downloads run after startup.
async function verifyStartup(db, target, grants, mode) {
  if (!grants.length) return;
  const branches = grants.map(({ row }) => row.branch_id);
  const device = await assertDeviceBranches(db, branches);
  const fail = assignmentFailure;
  const checkDevice = deviceGuard(device);
  let assignments, source, recheckSource;
  const paired = mode === 'paired';
  if (paired) {
    try {
      source = feed.configuration();
      if (!source.authorization) throw Error('missing_pairing');
      const checkPairedDevice = deviceGuard(device, pairingGuard(source));
      recheckSource = async () => checkPairedDevice(await assertDeviceBranches(db, branches));
      ({ assignments } = await readAssignments(gatewayRequest(source, fetch, 3000), db, {
        ...source,
        checkDevice: checkPairedDevice,
      }));
    } catch {
      fail('extension_assignment_offline');
    }
  } else if (mode === 'kit') {
    try {
      const first = grants[0].row;
      const policy = await require('./extension-offline-kit').readPolicy(db, {
        license: first.license,
        branchId: first.branch_id,
      });
      assignments = policy.assignments.filter(
        (item) => item.license === policy.license && item.branchId === policy.branchId
      );
      source = policy.config;
      recheckSource = async () => {
        try {
          checkDevice(await policy.assertKitCurrent());
        } catch (error) {
          if (
            error.code === 'extension_assignment_changed' ||
            error.code === 'extension_assignment_setup_pending'
          )
            throw error;
          fail('extension_assignment_kit_unavailable');
        }
      };
    } catch {
      fail('extension_assignment_kit_unavailable');
    }
  } else fail('extension_assignment_setup_pending');
  for (const { row, grant } of grants) {
    const candidates = assignments.filter(
      (item) =>
        item?.license === String(row.license) &&
        item.branchId === String(row.branch_id) &&
        item.extensionId === target.id
    );
    const item = candidates[0];
    if (
      candidates.length !== 1 ||
      !validRevision(item) ||
      !matchesAssignment({ ...item, branch_id: item.branchId }, grant.assignment) ||
      item.releaseId !== grant.archiveReview?.sha256
    )
      fail('extension_assignment_changed');
    let entry;
    try {
      entry = feed
        .verify(item.catalogue, source.publicKey)
        .extensions.find(
          (e) => e.id === target.id && e.version === target.version && e.sha256 === item.releaseId
        );
    } catch {
      fail('extension_assignment_changed');
    }
    if (
      !entry ||
      !semver.satisfies(
        process.env.POSNIC_DESKTOP_VERSION || require('../../package.json').version,
        entry.posnicVersions
      ) ||
      (paired
        ? entry.url !==
          new URL(
            '/v1/extension-releases/' + target.id + '/' + item.releaseId + '/bundle',
            source.authorization.url
          ).href
        : entry.allowOfflineKit !== true)
    )
      fail('extension_assignment_changed');
  }
  await recheckSource();
  return recheckSource;
}
async function sync(db, fetcher = fetch, observe, scope) {
  if (
    process.platform !== 'win32' ||
    process.env.POSNIC_EXTENSION_POLICY_SYNC !== '1' ||
    !process.env.POSNIC_EXTENSION_CLOUD_CONFIG
  )
    return;
  const source = feed.configuration();
  if (!source.authorization) return;
  const paired = { ...source, checkPairing: pairingGuard(source) };
  return syncAssignments(db, paired, queue.configuration(), fetcher, observe, scope);
}
// Startup can revisit individual missing assignments when another outlet
// arrives. Keep the retry list local to this device binding and readiness pass.
class StartupBranches extends Set {
  constructor(arrived, missing) {
    super(arrived);
    this.arrived = new Set(arrived);
    this.missing = missing;
    this.unavailable = new Map();
    for (const branch of missing.values()) this.add(branch);
  }
}
async function syncAssignments(db, source, config, fetcher, observe, scope) {
  // Keep a response bound to the till that requested it, even when its
  // replacement is authorized for exactly the same branch.
  const checkDevice = deviceGuard(await assertDeviceBranches(db, []), source.checkPairing);
  source.checkPairing?.();
  source = { ...source, checkDevice };
  const request = gatewayRequest(source, fetcher, 15000);
  const { assignments, blockReceipt } = await readAssignments(request, db, source);
  // Startup requires exactly one policy per branch and extension. Check the
  // whole response before either copy can replace a pin or stage a package.
  const counts = new Map();
  const assignmentKey = (row) =>
    validScope(row?.license) && validScope(row.branchId) && validId(row.extensionId)
      ? JSON.stringify([row.license, row.branchId, row.extensionId])
      : null;
  for (const row of assignments) {
    const key = assignmentKey(row);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  let checked = 0,
    failed = 0;
  for (const row of assignments) {
    // Startup can discover several newly available outlets together.
    // Manual checks still require the exact shop and branch.
    if (scope instanceof Set) {
      if (!scope.has(row?.branchId)) continue;
      if (
        scope instanceof StartupBranches &&
        !scope.arrived.has(row.branchId) &&
        !scope.missing.has(assignmentKey(row))
      )
        continue;
    } else if (
      scope &&
      (row?.license !== String(scope.license) || row?.branchId !== String(scope.branchId))
    ) {
      continue;
    }
    checked++;
    if (counts.get(assignmentKey(row)) !== 1) {
      failed++;
      continue;
    }
    try {
      const state = await reconcile(db, row, { ...source, fetcher }, config);
      if (scope instanceof StartupBranches && row.mode === 'required' && state === 'unavailable')
        scope.unavailable.set(assignmentKey(row), row.branchId);
      const connector = await connectorState(db, row, state, observe);
      checkDevice(await assertDeviceBranches(db, [row.branchId]));
      const report = await request('reports', {
        method: 'POST',
        body: JSON.stringify({
          license: row.license,
          branchId: row.branchId,
          extensionId: row.extensionId,
          revision: row.revision,
          ownerRevision: row.ownerRevision,
          state,
          connector,
          blockReceipt: state === 'unavailable' ? blockReceipt?.(row) : undefined,
        }),
      });
      await report.body?.cancel();
      if (!report.ok) throw Error('report_unavailable');
      if (['unavailable', 'conflict', 'quarantined'].includes(state)) failed++;
    } catch {
      failed++;
      // eslint-disable-next-line no-console
      console.warn('[Extensions] Assignment pending. Existing installation retained.');
    }
  }
  return { checked, failed };
}
// A manager can request a single branch check only on the paired host running
// the watcher. Use the same database handle, connector observer and busy flag.
const watchers = new WeakMap();
function canRefresh(db) {
  return Boolean(watchers.get(db)?.active());
}
async function refresh(db, scope) {
  if (
    !canRefresh(db) ||
    !validScope(String(scope?.license)) ||
    !validScope(String(scope?.branchId))
  )
    throw Object.assign(Error('Paired assignment checks are unavailable on this till.'), {
      status: 409,
    });
  return watchers.get(db).refresh(scope);
}
// A paired till may boot offline. Retry only when the deployment explicitly
// configures a polling interval. Never overlap reconciliation or trigger a restart.
function watch(
  db,
  {
    run = (database, scope) => sync(database, fetch, undefined, scope),
    manual = false,
    interval = Number(process.env.POSNIC_EXTENSION_SYNC_MINUTES),
    active = () => true,
    schedule = setTimeout,
    clear = clearTimeout,
    warn = () =>
      // eslint-disable-next-line no-console
      console.warn('[Extensions] Central policies unavailable. Keeping the last verified state.'),
  } = {}
) {
  let stopped = false,
    timer;
  let busy;
  async function execute(scope) {
    let release;
    busy = new Promise((resolve) => {
      release = resolve;
    });
    try {
      if (scope && process.env.POSNIC_MANAGED_PROFILE) {
        await assertDeviceBranches(db, scope instanceof Set ? [...scope] : [scope.branchId]);
        if (!handle.active()) throw Error('unavailable');
      }
      return await run(db, scope);
    } finally {
      busy = undefined;
      release();
    }
  }
  const handle = {
    active: () => !stopped && active(),
    async refresh(scope) {
      if (busy)
        throw Object.assign(Error('An assignment check is already running. Try again shortly.'), {
          status: 409,
        });
      try {
        const result = await execute(scope);
        if (!result || !handle.active()) throw Error('unavailable');
        return result;
      } catch {
        throw Object.assign(
          Error(
            'Could not check assignments. Check the till connection and pairing, then try again.'
          ),
          { status: 503 }
        );
      }
    },
  };
  if (manual) watchers.set(db, handle);
  const period =
    Number.isInteger(interval) && interval >= 15 && interval <= 1440 ? interval * 60000 : 0;
  let delay = 5000;
  let waiting;
  async function check() {
    if (!handle.active()) return;
    let partial = false;
    try {
      let scope;
      // A branch-only check cannot replace a scheduled check of every branch.
      do {
        while (busy) await busy;
        if (!handle.active()) return;
        if (!process.env.POSNIC_MANAGED_PROFILE) break;
        partial = true;
        const assignment = await require('../utils/managed-profile').assignmentFor(db);
        if (!handle.active()) return;
        const branches = assignment?.branches || [];
        if (!branches.length) {
          scope = new Set();
          break;
        }
        const rows = await db
          .collection('branches')
          .find(
            {
              _id: { $in: branches.map((id) => new ObjectId(id)) },
              license: { $type: 'objectId' },
            },
            { projection: { _id: 1 } }
          )
          .toArray();
        if (!handle.active()) return;
        if (busy) continue;
        const local = rows.map((row) => String(row._id));
        partial = !local.length || local.length < branches.length;
        // A local readiness timer is not permission to keep polling the
        // gateway. Retain the regular refresh deadline for ready branches.
        const binding = JSON.stringify([assignment?.deviceId, assignment?.revision, branches]);
        if (!waiting || waiting.binding !== binding || Date.now() >= waiting.refreshAt)
          waiting = { binding, seen: new Set(), missing: new Map(), refreshAt: Infinity };
        const arrived = local.filter((id) => !waiting.seen.has(id));
        waiting.seen = new Set(local);
        // A signed review covering several outlets can reject the entire
        // inventory before the last branch arrives. On the next arrival
        // include every outlet whose check could not run.
        const pending = arrived.length && waiting.retryAll ? local : arrived;
        if (partial || pending.length < local.length) {
          if (!pending.length) {
            scope = new Set();
          } else {
            const missing = new Map(
              [...waiting.missing].filter(([, branch]) => waiting.seen.has(branch))
            );
            scope = new StartupBranches(pending, missing);
          }
        }
      } while (busy);
      if (!partial) waiting = undefined;
      if (!scope || scope.size) {
        delay = 5000;
        try {
          await execute(scope);
          if (waiting) {
            waiting.retryAll = false;
            waiting.missing = scope.unavailable;
          }
        } catch (error) {
          if (waiting) waiting.retryAll = true;
          throw error;
        } finally {
          if (waiting && period && waiting.refreshAt === Infinity)
            waiting.refreshAt = Date.now() + period;
        }
      }
    } catch {
      warn();
    }
    if (!handle.active()) return;
    if (partial || period) {
      timer = schedule(check, partial ? delay : period);
      timer.unref?.();
      delay = partial ? Math.min(60000, delay * 2) : 5000;
    }
  }
  const ready = check();
  return {
    ready,
    stop() {
      stopped = true;
      if (watchers.get(db) === handle) watchers.delete(db);
      if (timer) clear(timer);
    },
  };
}
module.exports = {
  watch,
  syncAssignments,
  canRefresh,
  refresh,
  validRevision,
  required,
  pending,
  review,
  reconcile,
  connectorState,
  sync,
  assertPinned,
  assertAssignment,
  assertDeviceBranches,
  deviceGuard,
  verifyStartup,
};
