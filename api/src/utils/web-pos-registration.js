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
function registrationScope(registration, user) {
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
  return { rows, match, now };
}

// The login token predates later outlet choices. Recover from this browser's
// active registration, never the account's default or a report's request scope.
async function workingBranch(registration, user) {
  const scope = registrationScope(registration, user);
  if (!scope) return null;
  const { rows, match, now } = scope;
  const row = await rows.findOne(match, { projection: { last: 1, branch: 1 } });
  if (!isId(row?.branch)) return null;
  if (now - row.last >= 60000) {
    const updated = await rows.updateOne(
      { ...match, branch: row.branch },
      { $max: { last: now, expiresAt: new Date(+now + 31 * 86400000) } }
    );
    if (updated.matchedCount !== 1) return null;
  }
  return row.branch;
}

async function active(registration, user, branchId, logout = false) {
  if (registration === undefined) return true;
  const scope = registrationScope(registration, user);
  if (!scope) return false;
  const { rows, match, now } = scope;
  if (logout)
    return (
      (await rows.updateOne(match, { $set: { endedAt: now, reason: 'logout' } })).matchedCount === 1
    );
  if (branchId === undefined) return Boolean(await rows.findOne(match, { projection: { _id: 1 } }));
  const branch = String(branchId);
  if (!isId(branch)) return false;
  const updated = await rows.updateOne(match, {
    $set: { branch },
    $max: { last: now, expiresAt: new Date(+now + 31 * 86400000) },
  });
  return updated.matchedCount === 1;
}
module.exports = { open, active, workingBranch };
