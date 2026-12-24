'use strict';
const crypto = require('node:crypto');
const sessions = new Map();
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
async function enroll({ db, storage, binding, settings, port }) {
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
  const session = { port, revision, unlock };
  sessions.set(_id, session);
  return {
    config() {
      if (sessions.get(_id) !== session) return null;
      const value = unlock(row);
      return {
        enabled: true,
        token: 'posnic_' + value.deviceSecret,
        settings: { ...value, localPort: port, binding },
      };
    },
    revoke() {
      if (sessions.get(_id) === session) sessions.delete(_id);
    },
  };
}
async function resolve(db, binding) {
  const _id = identity(binding),
    session = sessions.get(_id);
  if (!session) throw Error('Desktop setup required');
  const row = await db.collection('extension_desktop_grants').findOne({ _id });
  if (sessions.get(_id) !== session) throw Error('Desktop grant expired');
  const settings = session.unlock(row);
  return {
    secret: Buffer.from(settings.deviceSecret, 'hex'),
    endpoint: new URL('http://127.0.0.1:' + session.port + '/v1/requests'),
  };
}
module.exports = { enroll, resolve, active: (binding) => sessions.has(identity(binding)) };
