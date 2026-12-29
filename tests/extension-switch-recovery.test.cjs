'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { id, publicKey, zip } = require('./helpers/extension-github-fixture.cjs');
const { stageExtensionArchive } = require('../api/src/services/extension-installation');
const { activateStagedVersion, pointer } = require('../api/src/services/extension-activation');
const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
const review = require('../api/src/services/extension-release-review');

test('100 interrupted signed version switches recover without rewriting shop state', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, id);
  const journal = 'activation.pending.json';
  const namespace = { data: { records: [{ id: 'fixture', quantity: 7 }] } };
  const original = structuredClone(namespace);
  // Exercise offline version switching only. No customer database or worker is opened.
  const db = { collection(name) {
    assert.ok(['extension_namespaces', 'extension_installations'].includes(name));
    return { find: () => ({ toArray: async () => name === 'extension_namespaces' ? [namespace] : [] }) };
  } };
  const releases = [];
  t.mock.method(review, 'approvals', () => releases);
  for (const version of ['1.0.0', '1.0.1']) {
    const staged = await stageExtensionArchive(await zip(version), { root, publicKey });
    releases.push({ id, version, sha256: staged.sha256, packageDigest: staged.packageDigest, status: 'approved' });
  }
  const activate = version => activateStagedVersion({ root, publicKey, db, id, version, enableScopes: [] });
  await activate(releases[0].version);
  // Fail a temporary write or a pointer rename without filling a real disk.
  for (const [method, code] of [['writeFileSync', 'ENOSPC'], ['renameSync', 'EACCES']]) {
    const originalMethod = fs[method];
    const fault = t.mock.method(fs, method, (...args) => {
      if ((method === 'writeFileSync' && typeof args[0] === 'number') ||
        (method === 'renameSync' && args[1] === path.join(directory, journal)))
        throw Object.assign(Error('simulated storage failure'), { code });
      return originalMethod(...args);
    });
    try {
      await assert.rejects(activate(releases[1].version), { code });
    } finally {
      fault.mock.restore();
    }
    assert.equal(pointer(directory, 'current'), releases[0].version);
    assert.equal(fs.existsSync(path.join(directory, journal)), false);
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.endsWith('.tmp')), []);
    assert.deepEqual(namespace, original);
  }
  const points = [journal, 'previous', 'current', 'afterPointer', 'beforeCleanup'];
  const totals = Object.fromEntries(points.map(name => [name, 0]));
  for (let i = 0; i < 100; i++) {
    const from = releases[i % 2], to = releases[(i + 1) % 2];
    const point = points[i % points.length];
    const interrupt = () => {
      totals[point]++;
      throw Object.assign(Error('simulated interruption'), { code: 'EIO' });
    };
    const rename = fs.renameSync, unlink = fs.unlinkSync;
    const write = t.mock.method(fs, 'renameSync', (source, target) => {
      const result = rename(source, target);
      if (target === path.join(directory, point)) interrupt();
      return result;
    });
    const remove = t.mock.method(fs, 'unlinkSync', filename => {
      if (point === 'beforeCleanup' && filename === path.join(directory, journal)) interrupt();
      return unlink(filename);
    });
    try {
      await assert.rejects(activateStagedVersion({
        root, publicKey, db, id, version: to.version, enableScopes: [],
        afterPointer: point === 'afterPointer' ? interrupt : undefined,
      }), { code: 'EIO' });
    } finally {
      write.mock.restore();
      remove.mock.restore();
    }
    assert.equal(pointer(directory, 'current'), [journal, 'previous'].includes(point) ? from.version : to.version);
    assert.ok(fs.existsSync(path.join(directory, journal)));
    await assert.rejects(activate(from.version), /extension_activation_recovery_required/);
    const result = await activate(to.version);
    assert.equal(result.packageDigest, to.packageDigest);
    assert.equal(pointer(directory, 'current'), to.version);
    assert.equal(pointer(directory, 'previous'), from.version);
    assert.equal(loadVerifiedDirectory(path.join(directory, 'versions', to.version), publicKey).packageDigest,
      to.packageDigest);
    assert.equal(fs.existsSync(path.join(directory, journal)), false);
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.endsWith('.tmp')), []);
    assert.deepEqual(namespace, original);
  }
  for (const count of Object.values(totals)) assert.equal(count, 20);
  t.diagnostic(JSON.stringify(totals));
});
