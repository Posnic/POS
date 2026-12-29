'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resetSavedData, hash, saveRecovery } = require('../src/setup-recovery');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-setup-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'data'), recoveryRoot = path.join(root, 'recovery');
  fs.mkdirSync(path.join(userData, 'mongodb', 'data'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'mongodb', 'data', 'collection.wt'), 'unsynced sale');
  fs.writeFileSync(path.join(userData, 'preferences.json'), '{"receipt_printer":"counter"}');
  fs.writeFileSync(path.join(userData, 'posnic-cloud.json'), '{"token":"old"}');
  fs.writeFileSync(path.join(userData, '.credential-key.json'), 'key');
  fs.mkdirSync(path.join(userData, 'uploads'));
  fs.writeFileSync(path.join(userData, 'uploads', 'product.jpg'), 'product image');
  fs.mkdirSync(path.join(userData, 'books-pairing', 'shops'), {recursive:true});
  fs.writeFileSync(path.join(userData, 'books-pairing', 'shops', 'original'), 'protected original and consent');
  fs.mkdirSync(path.join(userData, 'books-recoveries'));
  fs.writeFileSync(path.join(userData, 'books-recoveries', 'next-original.json'), 'protected selection');
  return { userData, recoveryRoot };
}
test('fresh setup archives every selected byte before removing the old shop; hardware stays by default', t => {
  const options = fixture(t), archive = resetSavedData(options);
  assert.equal(fs.readFileSync(path.join(archive, 'books-recoveries/next-original.json'), 'utf8'), 'protected selection');
  assert.equal(fs.existsSync(path.join(options.userData, 'books-recoveries')), false);
  assert.equal(fs.readFileSync(path.join(archive, 'mongodb/data/collection.wt'), 'utf8'), 'unsynced sale');
  assert.equal(fs.existsSync(path.join(options.userData, 'mongodb')), false);
  assert.equal(fs.readFileSync(path.join(archive, 'uploads/product.jpg'), 'utf8'), 'product image');
  assert.equal(fs.existsSync(path.join(options.userData, 'uploads')), false);
  assert.equal(fs.existsSync(path.join(options.userData, 'posnic-cloud.json')), false);
  assert.equal(fs.existsSync(path.join(options.userData, 'preferences.json')), true);
  assert.equal(fs.readFileSync(path.join(archive, '.credential-key.json'), 'utf8'), 'key');
  const manifest = JSON.parse(fs.readFileSync(path.join(archive, 'recovery-manifest.json')));
  assert.equal(manifest.autoRestore, false);
  assert.equal(fs.readFileSync(path.join(archive,'books-pairing','shops','original'),'utf8'),'protected original and consent');
  assert.equal(fs.existsSync(path.join(options.userData,'books-pairing')),false);
  for (const file of manifest.files) assert.equal(hash(path.join(archive, file.name)), file.sha256);
});
test('hardware deletion requires explicit false and its previous settings are still recoverable', t => {
  const options = fixture(t), archive = resetSavedData({ ...options, keepHardware: false });
  assert.equal(fs.existsSync(path.join(options.userData, 'preferences.json')), false);
  assert.equal(fs.existsSync(path.join(archive, 'preferences.json')), true);
});
test('unwritable recovery and recovery inside active data abort before deletion', t => {
  const options = fixture(t);
  fs.writeFileSync(options.recoveryRoot, 'not a directory');
  assert.throws(() => resetSavedData(options));
  assert.throws(() => resetSavedData({ ...options, recoveryRoot: path.join(options.userData, 'recovery') }));
  assert.equal(fs.readFileSync(path.join(options.userData, 'mongodb/data/collection.wt'), 'utf8'), 'unsynced sale');
  assert.equal(fs.existsSync(path.join(options.userData, 'posnic-cloud.json')), true);
});
test('recovery refuses paths outside the owned data directory', t => {
  const options = fixture(t);
  assert.throws(() => saveRecovery({ ...options, names: ['../outside'] }), /unexpected/);
});
test('failed restore check retains the original database and cloud binding', async t => {
  const options = fixture(t);
  await assert.rejects(resetSavedData({ ...options, verifyRestore: async () => { throw Error('unreadable database'); } }), /unreadable/);
  assert.equal(fs.readFileSync(path.join(options.userData, 'mongodb/data/collection.wt'), 'utf8'), 'unsynced sale');
  assert.ok(fs.existsSync(path.join(options.userData, 'posnic-cloud.json')));
  assert.equal(fs.readFileSync(path.join(options.userData,'books-pairing','shops','original'),'utf8'),'protected original and consent');
});
