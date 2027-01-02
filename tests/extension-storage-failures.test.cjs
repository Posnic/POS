'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { id, version, zip, publicKey } = require('./helpers/extension-github-fixture.cjs');
const { stageExtensionArchive } = require('../api/src/services/extension-installation');
const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
const queue = require('../api/src/services/extension-install-queue');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-storage-'));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const config = { root, publicKey };
  const original = await stageExtensionArchive(await zip('1.0.0'), config);
  const current = path.join(root, id, 'current');
  fs.writeFileSync(current, '1.0.0');
  const intact = () => {
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    assert.equal(loadVerifiedDirectory(original.directory, publicKey).packageDigest, original.packageDigest);
    assert.deepEqual(fs.readdirSync(root), [id]);
    assert.equal(queue.read(root), null);
  };
  return { config, intact, bytes: await zip(version) };
}
function fault(code) { throw Object.assign(Error('synthetic file failure'), { code }); }

test('full disk, denied file creation and locked destination leave active package intact', async t => {
  const { config, intact, bytes } = await fixture(t);
  for (const [method, code] of [['fsyncSync','ENOSPC'], ['openSync','EROFS'], ['renameSync','EBUSY']]) {
    const original = fs[method];
    const mock = t.mock.method(fs, method, (...args) => {
      if (method === 'fsyncSync' || String(args[0]).startsWith(path.join(config.root, '.staging-')))
        fault(code);
      return original(...args);
    });
    try { await assert.rejects(stageExtensionArchive(bytes, config), { code }); }
    finally { mock.mock.restore(); }
    intact();
    assert.equal(fs.existsSync(path.join(config.root, id, 'versions', version)), false);
  }
  assert.equal((await stageExtensionArchive(bytes, config)).existing, false);
  intact();
});

test('queue write, journal flush and publish failure retain neither partial request nor shop identifiers', async t => {
  const { config, intact, bytes } = await fixture(t);
  const staged = await stageExtensionArchive(bytes, config);
  const scope = { license:'1'.repeat(24), branchId:'2'.repeat(24) };
  const request = () => queue.queue({ ...config, scope, id, version });
  for (const [method, code] of [['writeFileSync','ENOSPC'], ['fsyncSync','EIO'], ['linkSync','EPERM']]) {
    const mock = t.mock.method(fs, method, () => fault(code));
    try { assert.throws(request, { code }); }
    finally { mock.mock.restore(); }
    intact();
  }
  // Simulate a second shop winning the exclusive publish after the initial read.
  const other = { ...scope, branchId: '3'.repeat(24) };
  const link = fs.linkSync;
  const race = t.mock.method(fs, 'linkSync', (from, to) => {
    race.mock.restore();
    queue.queue({ ...config, scope: other, id, version });
    link(from, to);
  });
  assert.throws(request, { code: 'extension_install_queue_changed', status: 409 });
  assert.equal(queue.read(config.root).branchId, other.branchId);
  queue.cancel({ root: config.root, scope: other });
  intact();
  request();
  assert.equal(queue.read(config.root).packageDigest, staged.packageDigest);
  queue.cancel({ root: config.root, scope });
  intact();
});

test('a locked temporary file after publication leaves one successful, cancellable request', async t => {
  const { config, intact, bytes } = await fixture(t);
  const staged = await stageExtensionArchive(bytes, config);
  const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
  const request = () => queue.queue({ ...config, scope, id, version });
  const unlink = fs.unlinkSync;
  let locked;
  const guard = t.mock.method(fs, 'unlinkSync', name => {
    if (path.dirname(name) === config.root && name.endsWith('.tmp')) {
      locked = name;
      fault('EBUSY');
    }
    return unlink(name);
  });
  try {
    const published = request();
    assert.equal(published.packageDigest, staged.packageDigest);
    assert.deepEqual(queue.read(config.root), published);
    assert.deepEqual(request(), published);
    assert.equal(fs.statSync(locked).nlink, 2);
    queue.cancel({ root: config.root, scope });
    assert.equal(queue.read(config.root), null);
    assert.equal(fs.statSync(locked).nlink, 1);
  } finally {
    guard.mock.restore();
  }
  fs.unlinkSync(locked);
  intact();
});
