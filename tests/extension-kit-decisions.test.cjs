'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { publicKey, privateKey, id, version, zip } = require('./helpers/extension-github-fixture.cjs');

test('offline decisions renew identical bytes and withdraw without a replacement ZIP', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-decisions-'));
  const saved = process.env;
  process.env = { ...saved, POSNIC_EXTENSIONS_ROOT: root };
  delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  delete process.env.POSNIC_EXTENSION_POLICY_SYNC;
  t.after(() => {
    process.env = saved;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const storage = require('../src/extension-file');
  const read = storage.readExtensionFile;
  const pinned = path.resolve(__dirname, '../src/extension-signing-key.pub');
  t.mock.method(storage, 'readExtensionFile', (file, limit) =>
    file === pinned ? publicKey.export({ format: 'pem', type: 'spki' }) : read(file, limit));
  const { stageExtensionArchive } = require('../api/src/services/extension-installation');
  const { initializeInstalledExtensions } = require('../api/src/services/extension-package-loader');
  const { preflight } = require('../api/src/services/extension-preflight');
  const { signReviews } = require('../scripts/sign-extension-reviews.cjs');
  const { accept, refresh } = require('../api/src/services/extension-kit-review');
  const config = { root, publicKey };
  const bytes = await zip();
  const { sha256, packageDigest } = await stageExtensionArchive(bytes, config);
  const pointer = path.join(root, id, 'current');
  fs.writeFileSync(pointer, version);
  const time = Date.now();
  let clock = time;
  t.mock.method(Date, 'now', () => clock);
  let expiresAt = new Date(time + 600000).toISOString();
  const issue = (offset, decision) => signReviews({
    now: time + offset, privateKey, publicKey,
    loadArchive: () => {
      assert.equal(decision.status, 'approved');
      return bytes;
    },
    document: { kind: 'posnic-extension-reviews-v2', expiresAt,
      releases: [{ id, version, sha256, packageDigest, source: 'archive', ...decision }] },
  });
  const approval = { status: 'approved', execution: 'trusted-node-v1' };
  const original = await issue(-50, approval);
  const kit = { root, branchId: '1'.repeat(24), license: '2'.repeat(24),
    expiresAt: time + 300000, envelope: original,
    bundles: new Map([[id, { version, sha256, packageDigest }]]) };
  accept(kit);
  const source = path.join(root, 'decisions.json');
  const apply = async envelope => {
    fs.writeFileSync(source, JSON.stringify(envelope));
    return refresh(root, source);
  };
  const renewal = await issue(-40, approval);
  const checkpoint = path.join(root, '.review-history', 'current.json');
  const installed = await initializeInstalledExtensions(config);
  try {
    assert.deepEqual(installed.loaded, [id]);
    await assert.rejects(apply(renewal), /extension_runtime_in_use/);
  } finally {
    await installed.release();
    require('../api/src/services/extension-runtime').clear();
  }
  process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(root, 'managed');
  await assert.rejects(apply(renewal), /offline_kit_review_invalid/);
  delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  await assert.rejects(apply({ ...renewal, signature: 'invalid' }), /signature invalid/);
  const previous = fs.readFileSync(checkpoint);
  assert.deepEqual(await apply(renewal), { approved: 1, blocked: 0, expiresAt });
  // Recreate the durable files left if power failed after the cache rename.
  fs.writeFileSync(checkpoint, previous);
  assert.deepEqual(await apply(renewal), { approved: 1, blocked: 0, expiresAt });
  assert.equal(JSON.parse(fs.readFileSync(checkpoint)).issued, time - 40);
  await assert.rejects(apply(original), /history unavailable/);
  await assert.rejects(apply(await issue(-30, { status: 'blocked', packageDigest: 'a'.repeat(64) })),
    /offline_kit_review_invalid/);
  assert.equal(preflight(config).ready, true);
  clock = time + 600001;
  assert.equal(preflight(config).ready, false);
  const renewed = await signReviews({
    now: clock, privateKey, publicKey, loadArchive: () => bytes,
    document: { kind: 'posnic-extension-reviews-v2', expiresAt: new Date(clock + 60000).toISOString(),
      releases: [{ id, version, sha256, packageDigest, source: 'archive', ...approval }] },
  });
  assert.equal((await apply(renewed)).approved, 1);
  assert.equal(preflight(config).ready, true);
  clock += 100;
  expiresAt = new Date(clock + 60000).toISOString();
  const withdrawal = await issue(600020, { status: 'blocked' });
  assert.deepEqual(await apply(withdrawal), { approved: 0, blocked: 1, expiresAt });
  assert.deepEqual(await apply(withdrawal), { approved: 0, blocked: 1, expiresAt });
  await assert.rejects(apply(await issue(600030, approval)), /offline_kit_review_invalid/);
  assert.throws(() => accept(kit), /offline_kit_review_invalid/);
  const refused = require('node:child_process').spawnSync(process.execPath,
    [path.resolve(__dirname, '../api/scripts/extensions.cjs'), 'refresh-kit-review', source], {
      windowsHide: true, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, POSNIC_ENV_FILE: path.join(root, 'unused') },
    });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Kit review refused/);
  assert.ok(!refused.stderr.includes(root));
  const restart = await initializeInstalledExtensions(config);
  try {
    assert.deepEqual(restart.loaded, []);
    assert.deepEqual(restart.failures, [{ id, code: 'extension_release_withdrawn' }]);
    assert.equal(fs.readFileSync(pointer, 'utf8'), version);
  } finally {
    await restart.release();
  }
});
