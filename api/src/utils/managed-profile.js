'use strict';
const fs = require('node:fs/promises');
const { ObjectId } = require('mongodb');
const registerLinkId = require('./register-link');

// Only the desktop shell supplies this binding. It contains no connection secret.
async function assignmentFor(db) {
  try {
    const binding = JSON.parse(await fs.readFile(process.env.POSNIC_MANAGED_PROFILE, 'utf8'));
    const status = await db
      .collection('_posnic_sync')
      .findOne({ _id: '__status' }, { projection: { replicaReady: 1, initialSyncComplete: 1 } });
    const ready = status?.replicaReady;
    const original = binding.devicePolicy;
    let policy = original;
    if (ready?.revision > original?.revision) {
      policy = ready.policy;
      if (
        ready.baseRevision !== original.revision ||
        original.mode !== 'selected' ||
        original.deviceType !== 'connected_desktop' ||
        original.version !== 1 ||
        !Number.isSafeInteger(original.revision) ||
        original.revision < 1 ||
        !original.offline.length ||
        !original.offline.every((id) =>
          require('node:util').isDeepStrictEqual(
            original.registers.find((row) => row.branchId === id),
            policy.registers.find((row) => row.branchId === id)
          )
        ) ||
        policy.offline.length - original.offline.length !== ready.revision - original.revision ||
        !original.offline.every((id) => policy.offline.includes(id)) ||
        !require('node:util').isDeepStrictEqual(ready.branches, policy.offline)
      )
        return false;
    }
    if (
      binding.managed !== true ||
      !binding.deviceId ||
      policy?.version !== 1 ||
      !['connected_desktop', 'branch_server', 'business_server'].includes(policy.deviceType) ||
      (policy.deviceType === 'branch_server' && policy.offline?.length !== 1) ||
      (policy.deviceType !== 'connected_desktop' &&
        (!require('node:util').isDeepStrictEqual(policy.offline, policy.operating) ||
          !require('node:util').isDeepStrictEqual(policy.offline, ready?.branches))) ||
      policy.mode !== 'selected' ||
      !Number.isSafeInteger(policy.revision) ||
      policy.revision < 1 ||
      !Array.isArray(policy.offline) ||
      !Array.isArray(policy.operating)
    )
      return false;
    const assignment =
      status?.initialSyncComplete === true &&
      ready?.deviceId === binding.deviceId &&
      ready.revision === policy.revision &&
      Array.isArray(ready.branches)
        ? {
            deviceId: binding.deviceId,
            tenantDb: binding.tenantDb,
            deviceType: policy.deviceType,
            revision: policy.revision,
            registers: policy.registers,
            branches: ready.branches.filter(
              (id) => policy.operating.includes(id) && policy.offline.includes(id)
            ),
          }
        : false;
    return require('./lan-terminal').restrict(assignment);
  } catch {
    return false;
  }
}

async function permitted(db, branchId, registerId = null) {
  const bound = await assignmentFor(db);
  if (!bound || !bound.branches.includes(String(branchId))) return false;
  return (
    registerId === null ||
    (Array.isArray(bound.registers) &&
      bound.registers.some(
        (r) =>
          r?.branchId === String(branchId) &&
          Array.isArray(r.ids) &&
          r.ids.includes(String(registerId))
      ))
  );
}

// Limit both the visible list and automatic drawer resumption to the same
// prepared register scope used when the sale is committed.
async function assignedRegisters(db, branchId, rows) {
  const bound = await assignmentFor(db);
  if (!bound || !bound.branches.includes(String(branchId)) || !Array.isArray(bound.registers))
    return [];
  const match = bound.registers.find((r) => r?.branchId === String(branchId));
  if (!Array.isArray(match?.ids)) return [];
  const ids = new Set(match.ids);
  return rows.filter((row) => ids.has(String(row.register_id)));
}

// A pulled user or branch can arrive before the last collection is ready.
// Login and the chooser must continue to show the previous ready set.
async function preparedEntries(db, entries) {
  const bound = await assignmentFor(db);
  if (!bound) return [];
  return entries.filter((row) => bound.branches.includes(String(row?.branch_id)));
}

// Only the device can ask. The owner must select and approve the actual
// branch and registers separately. This document never enters business sync.
async function branchRequest(db, user, label) {
  if (!process.env.POSNIC_MANAGED_PROFILE || !user?._id || !user.license || !user.branch_id)
    return null;
  const bound = await assignmentFor(db);
  if (
    !bound ||
    bound.deviceType !== 'connected_desktop' ||
    !bound.branches.includes(String(user.branch_id))
  )
    return null;
  const actor = await db.collection('users').findOne(
    {
      _id: new ObjectId(String(user._id)),
      license: new ObjectId(String(user.license)),
      activate: true,
      disabled: { $ne: true },
      isActive: { $ne: false },
      is_active: { $ne: false },
      'branch_access.branch_id': {
        $in: [String(user.branch_id), new ObjectId(String(user.branch_id))],
      },
    },
    { projection: { _id: 1 } }
  );
  if (!actor) return null;
  const { activeAssignment } = require('./tenant-context');
  const license = new ObjectId(String(user.license));
  const current = await db
    .collection('branches')
    .findOne(
      { _id: new ObjectId(String(user.branch_id)), license, ...activeAssignment(license) },
      { projection: { _id: 1 } }
    );
  if (!current) return null;
  const { deviceId, revision, branches } = bound;
  const queue = db.collection('_posnic_sync');
  const now = new Date();
  const key = { _id: '__branch_request', deviceId, revision };
  if (label !== undefined) {
    if (
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 80 ||
      /[\p{Cc}\p{Cf}<>]/u.test(label)
    )
      return null;
    const pending = {
      ...key,
      status: 'queued',
      label: label.trim(),
      actor: actor._id,
      id: require('node:crypto').randomBytes(16).toString('hex'),
      expiresAt: new Date(+now + 86400000),
    };
    try {
      await queue.replaceOne(
        {
          _id: key._id,
          $or: [
            { deviceId: { $ne: deviceId } },
            { revision: { $ne: revision } },
            { expiresAt: { $lte: now } },
          ],
        },
        pending,
        { upsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      return null;
    }
  }
  const row = await queue.findOne(
    { ...key, expiresAt: { $gt: now } },
    { projection: { status: 1 } }
  );
  if (row?.status === 'declined') return { branches, status: 'declined' };
  return { branches, status: row?.status === 'sent' ? 'sent' : row ? 'queued' : 'available' };
}

async function register(model, branchId, registerId, userId, licenseId) {
  if (!registerId || !branchId || !userId || !licenseId) return false;
  const sync = await model.getCollection('_posnic_sync');
  if (!(await permitted({ collection: () => sync }, branchId, registerId))) return false;
  return registeredUser(model, branchId, registerId, userId, licenseId);
}

async function registeredUser(model, branchId, registerId, userId, licenseId) {
  const license = new ObjectId(String(licenseId));
  const branch = new ObjectId(String(branchId));
  const actor = await (
    await model.getCollection('users')
  ).findOne(
    {
      _id: new ObjectId(String(userId)),
      license,
      activate: true,
      disabled: { $ne: true },
      isActive: { $ne: false },
      is_active: { $ne: false },
      'branch_access.branch_id': { $in: [branch, String(branch)] },
    },
    { projection: { registers: 1 } }
  );
  if (
    !actor ||
    (actor.registers != null && !Array.isArray(actor.registers)) ||
    (actor.registers?.length &&
      !actor.registers.some((row) => registerLinkId(row) === String(registerId)))
  )
    return false;
  const outlet = await (
    await model.getCollection('branches')
  ).findOne(
    {
      _id: branch,
      license,
      activate: { $ne: false },
      disabled: { $ne: true },
      isActive: { $ne: false },
      is_active: { $ne: false },
    },
    { projection: { register: 1, cash_register_enable: 1 } }
  );
  return (
    outlet?.cash_register_enable !== false &&
    Array.isArray(outlet?.register) &&
    outlet.register.some(
      (row) => registerLinkId(row?.register_id || row?.id || row?._id) === String(registerId)
    )
  );
}
module.exports = {
  assignmentFor,
  permitted,
  register,
  registeredUser,
  branchRequest,
  preparedEntries,
  assignedRegisters,
};
