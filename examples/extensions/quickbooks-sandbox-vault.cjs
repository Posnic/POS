'use strict';
// Supervisor only. Keep this key separate from both the database and the
// transport grant key. A realm has one writer across all branches and tills.
const crypto = require('node:crypto');
const unavailable = () => Error('Sandbox grant storage unavailable');

async function openVault({ db, key }, owner, clientId, redirectUri) {
  if (db?.databaseName !== 'quickbooks_sandbox' || !Buffer.isBuffer(key) || key.length !== 32)
    throw unavailable();
  const records = db.collection('sandbox_oauth_grants');
  const _id = crypto.createHash('sha256').update(JSON.stringify([clientId, owner.realmId])).digest('hex');
  const aad = Buffer.from(JSON.stringify(['posnic-qbo-sandbox-v1', clientId, redirectUri, owner]));
  const writeConcern = { w:'majority', j:true };
  let version, initial;
  try {
    const row = await records.findOne({ _id });
    if (row) {
      const nonce = Buffer.from(row.nonce, 'base64');
      const tag = Buffer.from(row.tag, 'base64');
      if (nonce.length !== 12 || tag.length !== 16 || row.payload.length > 32768)
        throw unavailable();
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength:16 });
      cipher.setAAD(aad);
      cipher.setAuthTag(tag);
      initial = JSON.parse(Buffer.concat([cipher.update(row.payload, 'base64'), cipher.final()]));
      version = row.nonce;
    }
  } catch { throw unavailable(); }

  async function current() {
    try {
      const row = await records.findOne({ _id }, { projection:{ nonce:1 } });
      if (version ? row?.nonce !== version : row) throw unavailable();
    } catch { throw unavailable(); }
  }

  async function save(value) {
    try {
      const nonce = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength:16 });
      cipher.setAAD(aad);
      const payload = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
      const next = { _id, nonce:nonce.toString('base64'), tag:cipher.getAuthTag().toString('base64'),
        payload:payload.toString('base64') };
      if (!version) await records.insertOne(next, { writeConcern });
      else {
        const result = await records.replaceOne({ _id, nonce:version }, next, { writeConcern });
        if (result.modifiedCount !== 1) throw unavailable();
      }
      version = next.nonce;
    } catch { throw unavailable(); }
  }

  async function clear() {
    if (!version) return;
    try {
      const result = await records.deleteOne({ _id, nonce:version }, { writeConcern });
      if (result.deletedCount !== 1) throw unavailable();
      version = undefined;
    } catch { throw unavailable(); }
  }
  // A committed write can be visible to another read before MongoDB returns
  // its acknowledgement. Keep reads and writes ordered on this handle only.
  // Separate supervisors must still pass the database version checks.
  let tail = Promise.resolve();
  function ordered(operation) {
    return (...args) => {
      const result = tail.then(() => operation(...args));
      tail = result.catch(() => {});
      return result;
    };
  }
  return { initial, current: ordered(current), save: ordered(save), clear: ordered(clear) };
}

module.exports = { openVault };
