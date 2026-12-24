'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const grants = require('../api/src/services/extension-desktop-grants');
function fixture() {
  const records = new Map();
  const db = {
    collection(name) {
      assert.equal(name, 'extension_desktop_grants');
      return {
        replaceOne: async ({ _id }, row) => records.set(_id, structuredClone(row)),
        findOne: async ({ _id }) => structuredClone(records.get(_id)),
      };
    },
  };
  const map = new Map();
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => {
      const value = crypto.randomBytes(32);
      map.set(value.toString('hex'), text);
      return value;
    },
    decryptString: (bytes) => map.get(bytes.toString('hex')),
  };
  const binding = {
    extensionId: 'example.orders',
    license: '1'.repeat(24),
    branchId: '2'.repeat(24),
    packageDigest: 'a'.repeat(64),
  };
  const settings = { deviceSecret: crypto.randomBytes(32).toString('hex') };
  return { records, db, storage, binding, settings, port: 48001 };
}
test('session uses only the encrypted local record, and rotation invalidates prior handles', async () => {
  const f = fixture(),
    first = await grants.enroll(f);
  assert.equal(first.config().settings.deviceSecret, f.settings.deviceSecret);
  assert.ok(!JSON.stringify([...f.records.values()]).includes(f.settings.deviceSecret));
  const resolved = await grants.resolve(f.db, f.binding);
  assert.equal(resolved.endpoint.href, 'http://127.0.0.1:48001/v1/requests');
  assert.equal(resolved.secret.toString('hex'), f.settings.deviceSecret);
  for (const field of Object.keys(f.binding))
    await assert.rejects(grants.resolve(f.db, { ...f.binding, [field]: 'other' }));
  const next = await grants.enroll({ ...f, settings: { deviceSecret: 'f'.repeat(64) } });
  assert.equal(first.config(), null);
  first.revoke();
  assert.equal((await grants.resolve(f.db, f.binding)).secret.toString('hex'), 'f'.repeat(64));
  next.revoke();
  await assert.rejects(grants.resolve(f.db, f.binding));
  assert.equal(next.config(), null);
});
test('missing, corrupted and substituted records fail closed', async () => {
  const f = fixture(),
    session = await grants.enroll(f);
  const row = [...f.records.values()][0];
  const original = { ...row };
  row.payload = 'AAAA';
  await assert.rejects(grants.resolve(f.db, f.binding));
  Object.assign(row, original, { revision: crypto.randomUUID() });
  await assert.rejects(grants.resolve(f.db, f.binding));
  f.records.clear();
  await assert.rejects(grants.resolve(f.db, f.binding));
  session.revoke();
});
test('no plaintext fallback when OS protection is unavailable', async () => {
  const f = fixture();
  await assert.rejects(grants.enroll({ ...f, storage: null }));
  await assert.rejects(
    grants.enroll({ ...f, storage: { ...f.storage, getSelectedStorageBackend: () => 'basic_text' } }),
  );
  assert.equal(f.records.size, 0);
});
