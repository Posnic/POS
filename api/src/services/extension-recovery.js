'use strict';
const path = require('node:path');
const queue = require('./extension-install-queue');
const { pointer, assertStateCompatibility } = require('./extension-activation');
const { key } = require('./extension-access');
const { loadVerifiedDirectory } = require('./extension-package-loader');
const policy = require('../../../src/extension-access-policy');
const namespace = require('./extension-namespace');
function fail(message) {
  throw Object.assign(new Error(message), { status: 409, code: 'extension_recovery_unavailable' });
}
function read(config, id, which) {
  if (typeof id !== 'string' || !/^[a-z][a-z0-9.-]{2,99}$/.test(id)) fail('Invalid extension.');
  const directory = path.join(config.root, id);
  const version = pointer(directory, which);
  if (!version) fail('No saved version is available.');
  const result = loadVerifiedDirectory(path.join(directory, 'versions', version), config.publicKey);
  if (result.descriptor.id !== id || result.descriptor.version !== version)
    fail('The saved version could not be verified.');
  return { ...result.descriptor, packageDigest: result.packageDigest };
}
function confirmation(scope, actor, row, lifecycle) {
  return require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        scope.license,
        scope.branchId,
        scope.branch.branch_name,
        actor,
        row.extensionId,
        row.version,
        row.packageDigest,
        lifecycle?.generation || 0,
      ])
    )
    .digest('hex');
}
// Project only package identity. The pending plan can contain payment and
// customer data and must never be included in either recovery inventory.
function requiredPackage(state, row) {
  const { requiredVersion: version, requiredDigest: digest, digestType } = state;
  if (
    typeof version !== 'string' ||
    version.length > 100 ||
    !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version)
  )
    return {};
  const legacy = digestType === 'missing';
  if (!legacy && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) return {};
  return {
    requiredPackage: {
      version,
      ...(!legacy && { packageDigest: digest }),
      mismatch: version !== row.version || (!legacy && digest !== row.packageDigest),
    },
  };
}
// A restore disables the installation and removes its consent. The manager
// can compare references with the till journal, but cannot authorize a payout
// or resume a capture from these fields.
async function paymentReview(db, scope, extensionId, after) {
  // Bind each page boundary to the previous record without exposing payment IDs.
  const cursor = (offset, row) =>
    offset +
    '.' +
    require('node:crypto')
      .createHash('sha256')
      .update(JSON.stringify([scope.license, scope.branchId, extensionId, offset, row._id]))
      .digest('hex');
  const offset = after ? Number(after.split('.')[0]) : 0;
  const rows = await db
    .collection('extension_payments')
    .find({
      license: scope.license,
      branch_id: scope.branchId,
      extensionId,
      status: { $nin: ['paid', 'cancelled', 'rejected'] },
    })
    .project({
      _id: 1,
      saleId: 1,
      valueMinor: 1,
      method: 1,
      'currency.currencyCode': 1,
      'currency.currencyDigits': 1,
    })
    .sort({ createdAt: 1, _id: 1 })
    .skip(offset ? offset - 1 : 0)
    .limit(offset ? 12 : 11)
    .toArray();
  if (offset && (!rows.length || cursor(offset, rows.shift()) !== after))
    fail('Payment list changed. Refresh Recovery.');
  if (!rows.length) return;
  const items = [];
  for (const row of rows.slice(0, 10)) {
    const { currencyCode, currencyDigits } = row.currency || {};
    const saleId = typeof row.saleId?.toHexString === 'function' && row.saleId.toHexString();
    if (
      !/^[a-f0-9]{24}$/.test(saleId) ||
      !Number.isSafeInteger(row.valueMinor) ||
      row.valueMinor <= 0 ||
      typeof currencyCode !== 'string' ||
      !/^[A-Z]{3}$/.test(currencyCode) ||
      !Number.isInteger(currencyDigits) ||
      currencyDigits < 0 ||
      currencyDigits > 4
    )
      continue;
    items.push({
      saleId,
      valueMinor: row.valueMinor,
      currencyCode,
      currencyDigits,
      cash: row.method === 'cash',
    });
  }
  return {
    items,
    more: rows.length > items.length,
    ...(rows.length > 10 && { next: cursor(offset + 10, rows[9]) }),
  };
}

async function list(db, scope, actor, paymentGuard, { review, after } = {}) {
  if (
    review !== undefined &&
    (typeof review !== 'string' || !/^[a-z][a-z0-9.-]{2,99}$/.test(review))
  )
    fail('Invalid extension.');
  if (
    after !== undefined &&
    (!review || typeof after !== 'string' || !/^[1-9][0-9]{0,7}0[.][a-f0-9]{64}$/.test(after))
  )
    fail('Invalid payment page.');
  const rows = await db
    .collection('extension_installations')
    .find(
      {
        license: scope.license,
        branch_id: scope.branchId,
        ...(review && { extensionId: review }),
        enabled: { $in: [true, false] },
      },
      { projection: { extensionId: 1, version: 1, packageDigest: 1, enabled: 1 } }
    )
    .toArray();
  const states = await db
    .collection('extension_namespaces')
    .find({ license: scope.license, branch_id: scope.branchId })
    .project({
      extensionId: 1,
      lifecycle: 1,
      busy: { $toBool: '$pending' },
      requiredVersion: '$pending.extensionVersion',
      requiredDigest: '$pending.packageDigest',
      digestType: { $type: '$pending.packageDigest' },
    })
    .toArray();
  const byId = new Map(states.map((state) => [state.extensionId, state]));
  const reviews = new Map();
  if (paymentGuard) {
    const candidates = rows.filter((row) => {
      const state = byId.get(row.extensionId);
      return (
        typeof row.extensionId === 'string' &&
        /^[a-z][a-z0-9.-]{2,99}$/.test(row.extensionId) &&
        state?.lifecycle?.installed !== false &&
        (!row.enabled || state?.busy)
      );
    });
    if (candidates.length) {
      await paymentGuard();
      // An offline restore can contain many inactive installations. Avoid
      // scanning the branch payment history once for every idle extension.
      const active =
        candidates.length === 1
          ? [candidates[0].extensionId]
          : await db.collection('extension_payments').distinct('extensionId', {
              license: scope.license,
              branch_id: scope.branchId,
              extensionId: { $in: candidates.map((row) => row.extensionId) },
              status: { $nin: ['paid', 'cancelled', 'rejected'] },
            });
      for (const row of candidates) {
        if (!active.includes(row.extensionId)) continue;
        const review = await paymentReview(db, scope, row.extensionId, after);
        if (review) reviews.set(row.extensionId, review);
      }
      if (reviews.size) await paymentGuard();
    }
  }
  return rows.flatMap((row) => {
    const state = byId.get(row.extensionId) || {};
    const { lifecycle } = state;
    const review = reviews.get(row.extensionId);
    const busy = state.busy || !!review;
    // Restore strips grants and disables installations. Keep unfinished
    // work visible as read-only evidence without offering a recovery action.
    if (lifecycle?.installed === false || (!row.enabled && !busy)) return [];
    return [
      {
        id: row.extensionId,
        version: row.version,
        enabled: row.enabled === true && lifecycle?.enabled !== false,
        ...(busy ? { busy: true, ...requiredPackage(state, row) } : {}),
        ...(review && { paymentReview: review }),
        ...(actor && !busy ? { confirmation: confirmation(scope, actor, row, lifecycle) } : {}),
      },
    ];
  });
}
async function recover(db, scope, userId, input, emergency = false, beforeWrite) {
  const id = input?.id;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9.-]{2,99}$/.test(id)) fail('Invalid extension.');
  const filter = key(scope, { id });
  const row = await db.collection('extension_installations').findOne({ ...filter, enabled: true });
  if (!row) fail('This extension is unavailable for this shop.');
  const state = await db
    .collection('extension_namespaces')
    .findOne(filter, { projection: { lifecycle: 1, pending: 1 } });
  if (state?.lifecycle?.installed === false || state?.pending)
    fail('Resolve pending work or restore the removed extension first.');
  if (
    emergency &&
    (input.action !== 'disable' ||
      input.confirmation !== confirmation(scope, userId, row, state?.lifecycle))
  )
    fail('The branch or installation changed. Reload Recovery.');
  if (emergency) {
    // The confirmation above binds this actor to the exact branch installation.
    // A damaged or disconnected package volume must not delay an emergency stop.
    // Leave first-use data initialization to a verified re-enable.
    if (!row.version || !/^[a-f0-9]{64}$/.test(row.packageDigest))
      fail('Invalid installation record.');
    return namespace.setEnabled(
      db,
      scope,
      { id, version: row.version, packageDigest: row.packageDigest },
      {
        userId,
        permissions: ['manage'],
        beforeWrite,
        expectedGeneration: state?.lifecycle?.generation || 0,
      },
      false
    );
  }
  if (input.action === 'disable') {
    let current;
    try {
      current = read(queue.configuration(), id, 'current');
    } catch {
      // A damaged worker cannot supply trusted initial state. An emergency
      // stop only needs the existing branch installation and its audit identity.
      if (!row.version || !/^[a-f0-9]{64}$/.test(row.packageDigest))
        fail('Invalid installation record.');
      current = { id, version: row.version, packageDigest: row.packageDigest };
    }
    if (current.packageDigest !== row.packageDigest)
      fail('The installation changed. Reopen Recovery.');
    return namespace.setEnabled(
      db,
      scope,
      current,
      { userId, permissions: ['manage'], beforeWrite },
      false
    );
  }
  if (input.action !== 'previous') fail('Unknown recovery action.');
  const config = queue.configuration();
  const previous = read(config, id, 'previous');
  if (
    previous.packageDigest === row.packageDigest ||
    row.quarantinedDigests?.includes(previous.packageDigest) ||
    !previous.accessPolicy ||
    !row.accessHistory?.some(
      (grant) => grant.packageDigest === previous.packageDigest && !grant.revoked
    )
  )
    fail('No previously approved version with a signed access policy is available for this shop.');
  // Direct ZIP installs may have no repository pin. Check the signed decisions
  // against the saved package and its archive receipts before offering consent.
  require('./extension-release-review').assertApprovedPackage(config.root, previous);
  await queue.checkSource(db, scope, id, previous.packageDigest);
  // Check before asking for consent, without returning other shops' details.
  // Activation repeats the check under the runtime lock after restart.
  const formats = await db
    .collection('extension_namespaces')
    .find({ extensionId: id }, { projection: { _id: 0, 'data.version': 1 } })
    .toArray();
  assertStateCompatibility(formats, previous);
  return {
    id,
    version: previous.version,
    recovery: true,
    currentDigest: row.packageDigest,
    packageDigest: previous.packageDigest,
    accessReview: policy.review(previous.accessPolicy),
    accessRevision: row.accessRevision || 0,
  };
}
module.exports = { list, recover };
