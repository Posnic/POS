'use strict';
const crypto = require('node:crypto');
const sessions = new Map();
let reviewTimer;
// Desktop connectors can run for hours without a foreground request.
// Check signed decisions on delivery and poll for offline expiry or an
// operator-managed file change. The timer never contacts the Gateway.
function current(session) {
  if (!session || sessions.get(session.id) !== session) return false;
  try {
    session.assertRelease();
    return true;
  } catch {
    session.revoke();
    return false;
  }
}
function recheck() {
  for (const session of [...sessions.values()]) {
    try {
      current(session);
    } catch {
      // Revoke removes the handle before calling the supervisor. A failed
      // stop callback must not prevent the remaining grants being checked.
      console.warn('[Extensions] Check desktop connector shutdown.');
    }
  }
}
// The installation may change outside this process. A signed release alone
// cannot authorize a removed branch or an installation with changed consent.
async function checkLocalAccess(session) {
  let deadline;
  try {
    // A restore can preserve the installation while replacing the encrypted
    // grant. Check both within the same deadline, including foreground reads.
    const [, row] = await Promise.race([
      Promise.all([
        session.checkInstallation(),
        session.db.collection('extension_desktop_grants').findOne({ _id: session.id }),
      ]),
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(Error('Local access check timed out')), 5000);
        deadline.unref();
      }),
    ]);
    if (
      row?._id !== session.id ||
      row.revision !== session.revision ||
      row.payload !== session.payload
    )
      throw Error('Desktop grant changed');
    return current(session) ? row : null;
  } catch {
    try {
      session.revoke();
    } catch {
      console.warn('[Extensions] Check desktop connector shutdown.');
    }
    return false;
  } finally {
    clearTimeout(deadline);
  }
}
function poll() {
  recheck();
  for (const session of sessions.values()) void checkLocalAccess(session);
}
function identity({ extensionId, license, branchId, packageDigest }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([extensionId, license, branchId, packageDigest]))
    .digest('hex');
}
function storageReady(storage) {
  if (!storage?.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text')
    throw Error('Secure storage unavailable');
}
async function enroll({ db, storage, binding, settings, port, assertRelease, checkInstallation }) {
  if (typeof assertRelease !== 'function') throw Error('Desktop release review required');
  if (typeof checkInstallation !== 'function') throw Error('Desktop installation check required');
  assertRelease();
  storageReady(storage);
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^[a-f0-9]{64}$/.test(settings.deviceSecret)
  )
    throw Error('Invalid desktop grant');
  const _id = identity(binding);
  const revision = crypto.randomUUID();
  const payload = storage
    .encryptString(JSON.stringify({ _id, revision, settings }))
    .toString('base64');
  const collection = db.collection('extension_desktop_grants');
  await collection.replaceOne({ _id }, { _id, revision, payload }, { upsert: true });
  function unlock(record) {
    storageReady(storage);
    if (record?.revision !== revision) throw Error('Desktop grant expired');
    const data = JSON.parse(storage.decryptString(Buffer.from(record.payload, 'base64')));
    if (data._id !== _id || data.revision !== revision) throw Error('Desktop grant mismatch');
    return data.settings;
  }
  const row = await collection.findOne({ _id });
  if (unlock(row).deviceSecret !== settings.deviceSecret) throw Error('Desktop grant write failed');
  assertRelease();
  const session = {
    id: _id,
    port,
    revision,
    payload,
    unlock,
    db,
    binding: { ...binding },
    assertRelease,
    checkInstallation,
  };
  function revoke() {
    if (sessions.get(_id) !== session) return;
    sessions.delete(_id);
    if (!sessions.size) {
      clearInterval(reviewTimer);
      reviewTimer = undefined;
    }
    session.onRevoke?.();
  }
  session.revoke = revoke;
  sessions.get(_id)?.revoke();
  sessions.set(_id, session);
  if (!reviewTimer) {
    reviewTimer = setInterval(poll, 15000);
    reviewTimer.unref();
  }
  return {
    onRevoke(stop) {
      if (!current(session)) throw Error('Desktop grant expired');
      session.onRevoke = stop;
    },
    config() {
      if (!current(session)) return null;
      const value = unlock(row);
      return {
        enabled: true,
        token: 'posnic_' + value.deviceSecret,
        settings: { ...value, localPort: port, binding },
      };
    },
    revoke,
  };
}
async function resolve(db, binding) {
  const _id = identity(binding),
    session = sessions.get(_id);
  if (!current(session)) throw Error('Desktop setup required');
  if (session.db !== db) throw Error('Desktop setup required');
  const row = await checkLocalAccess(session);
  if (!row || !current(session)) throw Error('Desktop grant expired');
  const settings = session.unlock(row);
  return {
    secret: Buffer.from(settings.deviceSecret, 'hex'),
    endpoint: new URL('http://127.0.0.1:' + session.port + '/v1/requests'),
  };
}
// Emergency recovery may have no usable package. Match the installation
// identity rather than asking the damaged extension to name its connector.
function revokeForScope(db, scope, extensionId) {
  for (const session of sessions.values()) {
    const { binding } = session;
    if (
      session.db === db &&
      binding.extensionId === extensionId &&
      String(binding.license) === String(scope.license) &&
      String(binding.branchId) === String(scope.branchId)
    )
      session.revoke();
  }
}
module.exports = {
  enroll,
  resolve,
  revokeForScope,
  recheck,
  active: (binding) => current(sessions.get(identity(binding))),
};
