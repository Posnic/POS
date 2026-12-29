'use strict';

const { ObjectId } = require('mongodb');
const { currentTenant } = require('../db/tenant-context');
const { version } = require('./auth-version');
const stores = new WeakMap();
const isId = (id) => typeof id === 'string' && /^[0-9a-f]{24}$/.test(id);

// One row per interactive shop login. No browser cookie, network address,
// bearer credential or full browser signature belongs in the owner directory.
async function open(req, user, branchId) {
  const pilot = process.env.POSNIC_WEB_POS_DIRECTORY_DB;
  if (!pilot || !/^posnic_t_[a-z0-9_-]+$/.test(pilot)) return;
  const tenant = currentTenant();
  if (tenant?.tenantDb !== pilot) return;
  if (
    !req.session ||
    !tenant.db ||
    !isId(String(branchId)) ||
    !isId(String(user.license)) ||
    !isId(String(user._id))
  )
    throw Error('Invalid Web POS registration');
  const rows = tenant.db.collection('web_pos_registrations');
  if (!stores.has(tenant.db)) {
    stores.set(
      tenant.db,
      rows.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch((error) => {
        stores.delete(tenant.db);
        throw error;
      })
    );
  }
  await stores.get(tenant.db);
  const now = new Date();
  const agent = req.headers?.['user-agent'] || '';
  const browser = /Edg\//i.test(agent)
    ? 'Edge'
    : /Firefox|FxiOS/i.test(agent)
      ? 'Firefox'
      : /Chrome|CriOS/i.test(agent)
        ? 'Chrome'
        : /Safari/i.test(agent)
          ? 'Safari'
          : 'Browser';
  const row = {
    _id: new ObjectId(),
    license: String(user.license),
    actor: String(user._id),
    branch: String(branchId),
    version: version(user),
    browser,
    first: now,
    last: now,
    expiresAt: new Date(+now + 31 * 86400000),
  };
  await rows.insertOne(row);
  return String(row._id);
}

// Existing registrations stay enforced if new registration is paused.
async function active(registration, user, branchId, logout = false) {
  if (registration === undefined) return true;
  const db = currentTenant()?.db;
  if (!db || !isId(registration)) return false;
  const now = new Date();
  const match = {
    _id: new ObjectId(registration),
    actor: String(user._id),
    license: String(user.license),
    version: version(user),
    endedAt: { $exists: false },
    expiresAt: { $gt: now },
  };
  const rows = db.collection('web_pos_registrations');
  if (logout)
    return (
      (await rows.updateOne(match, { $set: { endedAt: now, reason: 'logout' } })).matchedCount === 1
    );
  // Omitted for passive login checks, null for a heartbeat, ID for an explicit switch.
  if (branchId === undefined) return Boolean(await rows.findOne(match, { projection: { _id: 1 } }));
  const branch = branchId === null ? null : String(branchId);
  if (branch !== null && !isId(branch)) return false;
  const row = await rows.findOne(match, { projection: { last: 1, branch: 1 } });
  if (!row) return false;
  if ((branch === null || row.branch === branch) && now - row.last < 60000) return true;
  return (
    (
      await rows.updateOne(match, {
        ...(branch === null ? {} : { $set: { branch } }),
        $max: { last: now, expiresAt: new Date(+now + 31 * 86400000) },
      })
    ).matchedCount === 1
  );
}
module.exports = { open, active };
