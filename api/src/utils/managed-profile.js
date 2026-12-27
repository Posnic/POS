'use strict';
const fs = require('node:fs/promises');
const { ObjectId } = require('mongodb');
const registerLinkId = require('./register-link');

// Only the desktop shell supplies this binding. It contains no connection secret.
async function permitted(db, branchId, registerId = null) {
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
    const branch = String(branchId);
    if (
      binding.managed !== true ||
      !binding.deviceId ||
      policy?.version !== 1 ||
      policy.deviceType !== 'connected_desktop' ||
      policy.mode !== 'selected' ||
      !Number.isSafeInteger(policy.revision) ||
      policy.revision < 1 ||
      !Array.isArray(policy.offline) ||
      !policy.offline.includes(branch) ||
      !Array.isArray(policy.operating) ||
      !policy.operating.includes(branch)
    )
      return false;
    if (
      registerId !== null &&
      !policy.registers.some(
        (r) => r.branchId === branch && Array.isArray(r.ids) && r.ids.includes(String(registerId))
      )
    )
      return false;
    return (
      status?.initialSyncComplete === true &&
      ready?.deviceId === binding.deviceId &&
      ready.revision === policy.revision &&
      Array.isArray(ready.branches) &&
      ready.branches.includes(branch)
    );
  } catch {
    return false;
  }
}

async function register(model, branchId, registerId, userId, licenseId) {
  if (!registerId || !branchId || !userId || !licenseId) return false;
  const sync = await model.getCollection('_posnic_sync');
  if (!(await permitted({ collection: () => sync }, branchId, registerId))) return false;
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
module.exports = { permitted, register };
