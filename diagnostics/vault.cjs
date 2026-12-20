// Synthetic persistence adapter. The caller holds an ephemeral test key outside the vault.
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { serialize, deserialize } = require('node:v8');
function seal(vault, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(serialize(vault)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
function restore(bytes, key) {
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return deserialize(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]));
}
module.exports = { seal, restore };
