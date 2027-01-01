'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { id, version, zip, publicKey } = require('./helpers/extension-github-fixture.cjs');
const { stageExtensionArchive, withVerifiedStaging } = require('../api/src/services/extension-installation');
const { capabilities } = require('../api/src/services/extension-runtime');
const { readExtensionArchive } = require('../api/src/services/extension-archive');
const { loadVerifiedDirectory, initializeInstalledExtensions } = require('../api/src/services/extension-package-loader');

async function interruptedStage() {
  const fs = require('node:fs');
  const path = require('node:path');
  const { stageExtensionArchive } = require('./api/src/services/extension-installation');
  const { root, pem, bytes, point } = JSON.parse(fs.readFileSync(0, 'utf8'));
  const write = fs.writeFileSync;
  const rename = fs.renameSync;
  function stop() {
    fs.writeSync(1, point);
    process.kill(process.pid, 'SIGKILL');
  }
  fs.writeFileSync = (fd, data, ...args) => {
    if (point === 'partial' && typeof fd === 'number' && Buffer.isBuffer(data) && data.length > 1) {
      write(fd, data.subarray(0, Math.floor(data.length / 2)));
      stop();
    }
    if (point === 'marker' && typeof fd === 'number' && typeof data === 'string' && data.includes('releaseId')) {
      write(fd, data.slice(0, 8));
      stop();
    }
    return write(fd, data, ...args);
  };
  fs.renameSync = (from, to) => {
    if (point === 'publish' && path.basename(from).startsWith('.staging-')) stop();
    return rename(from, to);
  };
  await stageExtensionArchive(Buffer.from(bytes, 'base64'), { root, publicKey: pem });
}

for (const point of ['partial', 'marker', 'publish']) {
  test('retry after process exit during ' + point + ' leaves no staging copy', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-exit-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const bytes = await zip(version);
    const pem = publicKey.export({ type: 'spki', format: 'pem' });
    const child = spawnSync(process.execPath, ['-e', '(' + interruptedStage.toString() + ')()'], {
      cwd: path.join(__dirname, '..'), windowsHide: true, timeout: 15000, encoding: 'utf8',
      input: JSON.stringify({ root, pem, bytes: bytes.toString('base64'), point }),
    });
    assert.ifError(child.error);
    assert.equal(child.stdout, point, child.stderr);
    assert.notEqual(child.status, 0);
    assert.equal(fs.readdirSync(root).filter(name => name.startsWith('.staging-')).length, 1);
    const result = await stageExtensionArchive(bytes, { root, publicKey });
    assert.equal(loadVerifiedDirectory(result.directory, publicKey).packageDigest, result.packageDigest);
    assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
    assert.deepEqual(fs.readdirSync(root), [id]);
    const startup = await initializeInstalledExtensions({ root, publicKey });
    try {
      assert.deepEqual(startup.failures, []);
      assert.deepEqual(startup.loaded, []);
    } finally {
      await startup.release();
    }
  });
}

test('a second installer cannot take over active staging, even after publication', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-owner-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip(version);
  const verified = await readExtensionArchive(bytes, { publicKey, capabilities });
  const compete = () => withVerifiedStaging(root, verified, publicKey, undefined, () => assert.fail('second writer'));
  const destination = path.join(root, 'published');
  await withVerifiedStaging(root, verified, publicKey, undefined, async (staging, publish) => {
    await assert.rejects(compete(), { code: 'extension_runtime_in_use' });
    assert.equal(loadVerifiedDirectory(staging, publicKey).packageDigest, verified.packageDigest);
    publish(destination);
    await assert.rejects(compete(), { code: 'extension_runtime_in_use' });
    assert.equal(fs.existsSync(staging), false);
  });
  assert.equal(loadVerifiedDirectory(destination, publicKey).packageDigest, verified.packageDigest);
  assert.deepEqual(fs.readdirSync(root), ['published']);
});

test('staging recovery preserves unrelated, changed and linked files', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-preserve-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip(version);
  const verified = await readExtensionArchive(bytes, { publicKey, capabilities });
  const legacy = path.join(root, '.staging-' + require('node:crypto').randomUUID());
  fs.mkdirSync(legacy);
  const original = path.join(legacy, 'manifest.json');
  fs.writeFileSync(original, verified.manifestBytes);
  const staging = path.join(root, '.staging-' + verified.packageDigest);
  fs.mkdirSync(staging);
  const manifest = path.join(staging, 'manifest.json');
  const foreign = path.join(staging, 'unrelated.txt');
  const retry = () => stageExtensionArchive(bytes, { root, publicKey });
  const refuse = async () => {
    await assert.rejects(retry(), { code: 'extension_install_cleanup_invalid' });
    assert.equal(fs.existsSync(path.join(root, id)), false);
  };
  fs.writeFileSync(manifest, verified.manifestBytes);
  fs.writeFileSync(foreign, 'preserve');
  await refuse();
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'preserve');
  assert.deepEqual(fs.readFileSync(manifest), verified.manifestBytes);
  fs.unlinkSync(foreign);
  fs.writeFileSync(manifest, 'changed');
  await refuse();
  assert.equal(fs.readFileSync(manifest, 'utf8'), 'changed');
  fs.unlinkSync(manifest);
  fs.linkSync(original, manifest);
  await refuse();
  assert.equal(fs.statSync(original).nlink, 2);
  fs.unlinkSync(manifest);
  await retry();
  assert.deepEqual(fs.readFileSync(original), verified.manifestBytes);
  assert.equal(fs.existsSync(staging), false);
});

test('a retry cannot hide a missing pointer on a pre-existing product', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-existing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const product = path.join(root, id);
  fs.mkdirSync(product);
  await stageExtensionArchive(await zip(version), { root, publicKey });
  assert.equal(fs.existsSync(path.join(product, '.first-stage.json')), false);
  const startup = await initializeInstalledExtensions({ root, publicKey });
  try {
    assert.deepEqual(startup.loaded, []);
    assert.deepEqual(startup.failures.map(row => row.id), [id]);
  } finally {
    await startup.release();
  }
});
