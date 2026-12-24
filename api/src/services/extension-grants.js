'use strict';
const crypto = require('node:crypto');
const idFor = ({ extensionId, license, branchId }) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify([extensionId, license, branchId]))
    .digest('hex');
function grants(db, key) {
  if (!db || !Buffer.isBuffer(key) || key.length !== 32)
    throw Error('Invalid extension grant configuration');
  const records = db.collection('extension_transport_grants');
  const aad = (scope) =>
    Buffer.from(JSON.stringify(['posnic-grant-v1', idFor(scope), scope.packageDigest]));
  // Called only by trusted provisioning. No grant management route is exposed.
  async function save(scope, secret) {
    if (
      !Buffer.isBuffer(secret) ||
      secret.length < 32 ||
      secret.length > 256 ||
      !scope.packageDigest
    )
      throw Error('Invalid extension grant');
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad(scope));
    const payload = Buffer.concat([cipher.update(secret), cipher.final()]);
    await records.replaceOne(
      { _id: idFor(scope) },
      {
        enabled: true,
        nonce: nonce.toString('base64'),
        payload: payload.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
      },
      { upsert: true }
    );
  }
  async function resolve(scope) {
    const id = idFor(scope),
      record = await records.findOne({ _id: id, enabled: true });
    if (!record) throw Error('Grant unavailable');
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(record.nonce, 'base64'),
      {
        authTagLength: 16,
      }
    );
    decipher.setAAD(aad(scope));
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
    const secret = Buffer.concat([
      decipher.update(Buffer.from(record.payload, 'base64')),
      decipher.final(),
    ]);
    return { secret, endpoint: new URL('http://127.0.0.1:48610/installed/' + id + '/v1/requests') };
  }
  return { save, resolve };
}
module.exports = { grants };
