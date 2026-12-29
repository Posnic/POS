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
  return { records, db, storage, binding, settings, port: 48001, assertRelease() {}, async checkInstallation() {} };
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
  const next = await grants.enroll({
    ...f,
    settings: { deviceSecret: 'f'.repeat(64) },
  });
  assert.equal(first.config(), null);
  first.revoke();
  assert.equal((await grants.resolve(f.db, f.binding)).secret.toString('hex'), 'f'.repeat(64));
  next.revoke();
  await assert.rejects(grants.resolve(f.db, f.binding));
  assert.equal(next.config(), null);
});
test('a request with another database handle cannot use or retire the active grant', async t => {
  const f = fixture();
  const grant = await grants.enroll(f);
  t.after(() => grant.revoke());
  await assert.rejects(grants.resolve({ ...f.db }, f.binding), /Desktop setup required/);
  assert.ok(await grants.resolve(f.db, f.binding));
});
test('credential lookup itself shares the access deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  const grant = await grants.enroll(f);
  t.after(() => grant.revoke());
  const [row] = f.records.values();
  let finish;
  f.db.collection = () => ({ findOne: () => new Promise(resolve => { finish = resolve; }) });
  const denied = assert.rejects(grants.resolve(f.db, f.binding), /Desktop grant expired/);
  t.mock.timers.tick(5000);
  await denied;
  finish(row);
  assert.equal(grant.config(), null);
});
test('no plaintext fallback when OS protection is unavailable', async () => {
  const f = fixture();
  await assert.rejects(grants.enroll({ ...f, storage: null }));
  await assert.rejects(
    grants.enroll({
      ...f,
      storage: { ...f.storage, getSelectedStorageBackend: () => 'basic_text' },
    }),
  );
  assert.equal(f.records.size, 0);
});

test('upgrade retires only verified legacy credentials and resumes after interruption', async (t) => {
  const fs = require('node:fs'),
    path = require('node:path');
  const { retireLegacy } = require('../src/extension-desktop-connector');
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'migration-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const root = path.join(profile, 'connector-runtime');
  fs.mkdirSync(root);
  const name = 'example',
    config = path.join(root, name + '.config.json'),
    secretFile = path.join(root, name + '.transport-secret'),
    list = path.join(profile, 'extension-connectors.json');
  const f = fixture(),
    { binding, settings, port } = f;
  const input = { ...f, profile, name };
  const records = f.db.collection('extension_desktop_grants');
  records.updateOne = async (query, change) => records.replaceOne(query, change.$setOnInsert);
  f.db.collection = () => records;
  const original = JSON.stringify({
    enabled: true,
    token: 'posnic_' + settings.deviceSecret,
    settings: { ...settings, localPort: port, binding },
  });
  const grant = {
    ...binding,
    enabled: true,
    secretFile,
    endpoint: 'http://127.0.0.1:' + port + '/v1/requests',
  };
  const other = {
    ...grant,
    extensionId: 'example.other',
    secretFile: secretFile + '.other',
  };
  fs.writeFileSync(config, original);
  fs.writeFileSync(secretFile, Buffer.from(settings.deviceSecret, 'hex'));
  fs.writeFileSync(list, JSON.stringify([grant, other]));
  await assert.rejects(retireLegacy({ ...input, binding: { ...binding, license: 'another' } }));
  fs.writeFileSync(list, JSON.stringify([grant, { ...other, secretFile }]));
  await assert.rejects(retireLegacy(input));
  assert.equal(fs.readFileSync(config, 'utf8'), original);
  assert.equal(f.records.size, 0);
  fs.writeFileSync(list, JSON.stringify([grant, other]));
  await assert.rejects(
    retireLegacy({
      ...input,
      storage: {
        ...f.storage,
        decryptString: () => {
          throw Error('locked');
        },
      },
    }),
  );
  assert.equal(fs.readFileSync(secretFile, 'hex'), settings.deviceSecret);
  assert.equal(fs.readFileSync(config, 'utf8'), original);
  assert.ok(!JSON.stringify([...f.records]).includes(settings.deviceSecret));
  await retireLegacy(input);
  assert.deepEqual(JSON.parse(fs.readFileSync(list)), [other]);
  assert.equal(fs.statSync(secretFile).size, 0);
  assert.equal(JSON.parse(fs.readFileSync(config)).managedBy, 'extension');
  fs.writeFileSync(config, original);
  await retireLegacy(input);
  await retireLegacy(input);
  assert.ok(!fs.readFileSync(config, 'utf8').includes(settings.deviceSecret));
});

test('idle expiry stops only the affected grant and a renewed file cannot revive it', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const first = fixture(), second = fixture();
  second.binding.branchId = '3'.repeat(24);
  let valid = true, stopped = 0, checks = 0;
  first.assertRelease = () => {
    checks++;
    if (!valid) throw Error('expired');
  };
  const grant = await grants.enroll(first);
  const sibling = await grants.enroll(second);
  t.after(() => { grant.revoke(); sibling.revoke(); });
  grant.onRevoke(() => stopped++);
  valid = false;
  t.mock.timers.tick(14999);
  assert.equal(stopped, 0);
  t.mock.timers.tick(1);
  assert.equal(stopped, 1);
  assert.ok(sibling.config());
  valid = true;
  const prior = checks;
  t.mock.timers.tick(30000);
  assert.equal(checks, prior);
  assert.equal(grant.config(), null);
  assert.equal(stopped, 1);
});

test('release approval is required before persistence and after a pending credential read', async t => {
  const f = fixture();
  await assert.rejects(grants.enroll({ ...f, assertRelease: undefined }), /release review required/);
  let valid = false;
  f.assertRelease = () => { if (!valid) throw Error('withdrawn'); };
  await assert.rejects(grants.enroll(f), /withdrawn/);
  assert.equal(f.records.size, 0);
  valid = true;
  const grant = await grants.enroll(f);
  t.after(() => grant.revoke());
  let stops = 0;
  grant.onRevoke(() => stops++);
  const read = grants.resolve(f.db, f.binding);
  valid = false;
  await assert.rejects(read, /Desktop grant expired/);
  assert.equal(stops, 1);
  assert.equal(grant.config(), null);
});

test('a stalled installation check retires only its own session and late success cannot restore it', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const f = fixture();
  await assert.rejects(grants.enroll({ ...f, checkInstallation: null }), /installation check required/);
  assert.equal(f.records.size, 0);
  let finish, stopped = 0;
  f.checkInstallation = () => new Promise(resolve => { finish = resolve; });
  const grant = await grants.enroll(f);
  t.after(() => grant.revoke());
  grant.onRevoke(() => stopped++);
  t.mock.timers.tick(15000);
  assert.equal(typeof finish, 'function');
  t.mock.timers.tick(4999);
  assert.equal(stopped, 0);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, 1);
  assert.equal(grant.config(), null);
  const replacement = await grants.enroll(fixture());
  t.after(() => replacement.revoke());
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(replacement.config());
  assert.equal(grant.config(), null);
});

test('a changed installation blocks credential delivery between scheduled checks', async t => {
  const f = fixture();
  let allowed = true;
  f.checkInstallation = async () => { if (!allowed) throw Error('installation changed'); };
  const grant = await grants.enroll(f);
  t.after(() => grant.revoke());
  allowed = false;
  await assert.rejects(grants.resolve(f.db, f.binding), /Desktop grant expired/);
  assert.equal(grant.config(), null);
});

for (const change of ['removed', 'replaced', 'damaged']) {
  for (const mode of ['idle', 'lookup']) {
    test(change + ' local grant retires the session during ' + mode, async t => {
      t.mock.timers.enable({ apis: ['setInterval'] });
      const f = fixture();
      const grant = await grants.enroll(f);
      t.after(() => grant.revoke());
      let stops = 0;
      grant.onRevoke(() => stops++);
      const [row] = f.records.values();
      if (change === 'removed') f.records.clear();
      if (change === 'replaced') row.revision = crypto.randomUUID();
      if (change === 'damaged') row.payload = 'AAAA';
      if (mode === 'idle') {
        t.mock.timers.tick(15000);
        await new Promise(resolve => setImmediate(resolve));
      } else {
        await assert.rejects(grants.resolve(f.db, f.binding), /Desktop grant expired/);
      }
      assert.equal(stops, 1);
      assert.equal(grant.config(), null);
    });
  }
}
