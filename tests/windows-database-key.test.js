const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const windows = require('../src/windows-database-key');
const store = require('../src/credentials-store');
const lc = require('../src/local-crypto');
const native = { skip: process.platform !== 'win32' };
function fixture() { return fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-password-change-')); }

test('real Windows DPAPI: key survives process restart without per-user safeStorage', native, () => {
  const base = fixture(), key = lc.newKey();
  windows.create(base, key);
  assert.equal(windows.read(base), key);
  const file = path.join(base, windows.FILE);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(key));
  const child = spawnSync(process.execPath, ['-e',
    'process.stdout.write(require(process.argv[1]).read(process.argv[2]))', require.resolve('../src/windows-database-key'), base], { encoding: 'utf8' });
  assert.equal(child.status, 0); assert.equal(child.stdout, key);
  assert.throws(() => windows.create(base, lc.newKey()), /unavailable/);
  assert.equal(windows.read(base), key);
});

test('database credential stays unchanged when old OS wrapper is unreadable or missing', native, () => {
  const base = fixture(), key = lc.newKey();
  windows.create(base, key);
  const file = path.join(base, store.CREDENTIALS_FILE);
  fs.writeFileSync(file, JSON.stringify({ username: 'fixture', password: lc.encrypt('FixtureOnly123', key), enc: 1 }));
  fs.writeFileSync(path.join(base, store.KEY_FILE), JSON.stringify({ scheme: 'safeStorage', value: 'old-unavailable-windows-key' }));
  const bytes = fs.readFileSync(file);
  assert.equal(store.read([file], base).password, 'FixtureOnly123');
  fs.renameSync(path.join(base, store.KEY_FILE), path.join(base, store.KEY_FILE + '.fixture-old'));
  assert.equal(store.read([file], base).password, 'FixtureOnly123');
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(fs.existsSync(path.join(base, store.KEY_FILE)), false);
});

test('readable legacy key migrates without changing the credential', native, () => {
  const base = fixture(), key = lc.newKey();
  const file = path.join(base, store.CREDENTIALS_FILE);
  fs.writeFileSync(path.join(base, store.KEY_FILE), JSON.stringify({ v: 1, scheme: 'plain', value: key }));
  fs.writeFileSync(file, JSON.stringify({ username: 'fixture', password: lc.encrypt('FixtureOnly123', key), enc: 1 }));
  const before = fs.readFileSync(file);
  assert.equal(store.read([file], base).password, 'FixtureOnly123');
  assert.equal(windows.read(base), key);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('wrong owner and modified ciphertext are rejected without replacing anything', native, () => {
  const base = fixture(), key = lc.newKey(); windows.create(base, key);
  const file = path.join(base, windows.FILE), raw = JSON.parse(fs.readFileSync(file));
  fs.writeFileSync(file, JSON.stringify({ ...raw, ownerSid: 'S-1-5-18' }));
  assert.throws(() => windows.read(base), /unavailable/);
  fs.writeFileSync(file, JSON.stringify({ ...raw, value: crypto.randomBytes(64).toString('base64') }));
  const before = fs.readFileSync(file);
  assert.throws(() => windows.read(base), /unavailable/);
  assert.deepEqual(fs.readFileSync(file), before);
});

test('inherited permissions on a copied blob are refused', native, () => {
  const base = fixture(), copy = fixture(); windows.create(base, lc.newKey());
  fs.copyFileSync(path.join(base, windows.FILE), path.join(copy, windows.FILE));
  assert.throws(() => windows.read(copy), /unavailable/);
});

test('Windows account/data paths with non-ASCII characters work', native, () => {
  const base = path.join(fixture(), '店铺 café'); fs.mkdirSync(base);
  const key = lc.newKey(); windows.create(base, key);
  assert.equal(windows.read(base), key);
});
