'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { publicKey, privateKey, id, version, zip } = require('./helpers/extension-github-fixture.cjs');

test('preflight never advances trust and startup enforces the configured file across rollback', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'review-file-'));
  const saved = process.env;
  process.env = { ...saved, POSNIC_EXTENSIONS_ROOT: root };
  delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  t.after(() => {
    process.env = saved;
    fs.rmSync(root, { recursive: true, force: true });
  });
  // This isolated test process substitutes only the bundled issuer public key.
  const storage = require('../src/extension-file');
  const read = storage.readExtensionFile;
  const pinned = path.resolve(__dirname, '../src/extension-signing-key.pub');
  t.mock.method(storage, 'readExtensionFile', (file, limit) =>
    file === pinned ? publicKey.export({ format: 'pem', type: 'spki' }) : read(file, limit));
  const { stageExtensionArchive } = require('../api/src/services/extension-installation');
  const { initializeInstalledExtensions } = require('../api/src/services/extension-package-loader');
  const { preflight } = require('../api/src/services/extension-preflight');
  const { signReviews } = require('../scripts/sign-extension-reviews.cjs');
  const config = { root, publicKey };
  const bytes = await zip();
  const { sha256, packageDigest } = await stageExtensionArchive(bytes, config);
  fs.writeFileSync(path.join(root, id, 'current'), version);
  const now = Date.now();
  const issue = (time, decision) => signReviews({
    now: time, privateKey, publicKey, loadArchive: () => bytes,
    document: { kind: 'posnic-extension-reviews-v2', expiresAt: new Date(now + 60000).toISOString(),
      releases: [{ id, version, sha256, packageDigest, source: 'archive', ...decision }] },
  });
  const approved = await issue(now - 2, { status: 'approved', execution: 'trusted-node-v1' });
  const blocked = await issue(now - 1, { status: 'blocked' });
  const file = process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(root, 'approvals.json');
  const history = path.join(root, '.review-history');
  const write = envelope => fs.writeFileSync(file, JSON.stringify(envelope));
  write(approved);
  assert.equal(preflight(config).ready, true);
  assert.equal(fs.existsSync(history), false);
  const boot = await initializeInstalledExtensions(config);
  try {
    assert.deepEqual(boot.loaded, [id]);
    const worker = require('../api/src/services/extension-runtime').get(id);
    const current = path.join(history, 'current.json');
    const checkpoint = fs.readFileSync(current, 'utf8');
    write(blocked);
    assert.equal(preflight(config).checks[0].status, 'extension_release_withdrawn');
    assert.equal(fs.readFileSync(current, 'utf8'), checkpoint);
    await assert.rejects(worker.plan({}), { code: 'extension_release_withdrawn' });
    assert.notEqual(fs.readFileSync(current, 'utf8'), checkpoint);
  } finally {
    await boot.release();
  }
  write(approved);
  assert.equal(preflight(config).checks[0].status, 'extension_review_unavailable');
  const restart = await initializeInstalledExtensions(config);
  try {
    assert.deepEqual(restart.loaded, []);
    assert.deepEqual(restart.failures, [{ id, code: 'extension_review_unavailable' }]);
    assert.equal(fs.readFileSync(path.join(root, id, 'current'), 'utf8'), version);
  } finally {
    await restart.release();
  }
});
