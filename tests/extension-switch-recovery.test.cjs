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
    assert.ok(['extension_namespaces', 'extension_installations', 'extension_payments'].includes(name));
    return { find: () => ({ toArray: async () => name === 'extension_namespaces' ? [namespace] : [] }) };
  } };
  const releases = [];
  t.mock.method(review, 'approvals', () => releases);
  for (const version of ['1.0.0', '1.0.1']) {
    const staged = await stageExtensionArchive(await zip(version), { root, publicKey });
    releases.push({ id, version, sha256: staged.sha256, packageDigest: staged.packageDigest, execution: 'trusted-node-v1', status: 'approved' });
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

test('a locked abandoned pointer waits for cleanup without holding up activation', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-locked-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const version = '1.0.0';
  const staged = await stageExtensionArchive(await zip(version), { root, publicKey });
  t.mock.method(review, 'approvals', () => [{ id, version, sha256: staged.sha256,
    packageDigest: staged.packageDigest, execution: 'trusted-node-v1', status: 'approved' }]);
  const directory = path.join(root, id);
  const suffix = '.' + require('node:crypto').randomUUID() + '.tmp';
  const locked = path.join(directory, 'previous' + suffix);
  const linked = path.join(directory, 'current' + suffix);
  const source = path.join(directory, 'keep.txt');
  fs.writeFileSync(locked, 'interrupted');
  fs.writeFileSync(source, 'preserved');
  fs.linkSync(source, linked);
  const db = { collection: () => ({ find: () => ({ toArray: async () => [] }) }) };
  const activate = () => activateStagedVersion({ root, id, publicKey, db, version, enableScopes: [] });
  const unlink = fs.unlinkSync;
  const busy = t.mock.method(fs, 'unlinkSync', file => {
    if (file === locked) throw Object.assign(Error('in use'), { code: 'EBUSY' });
    return unlink(file);
  });
  try {
    await activate();
    assert.equal(pointer(directory, 'current'), version);
    assert.equal(fs.readFileSync(locked, 'utf8'), 'interrupted');
  } finally {
    busy.mock.restore();
  }
  await activate();
  assert.equal(fs.existsSync(locked), false);
  assert.equal(fs.readFileSync(linked, 'utf8'), 'preserved');
  assert.equal(fs.statSync(source).nlink, 2);
});

test('maintenance, restart and active worker dispatch require current release evidence', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-review-'));
  const runtime = require('../api/src/services/extension-runtime');
  const loader = require('../api/src/services/extension-package-loader');
  t.after(() => {
    runtime.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const db = { collection: () => ({ find: () => ({ toArray: async () => [] }) }) };
  const version = '1.0.0';
  let entries = [];
  t.mock.method(review, 'approvals', () => entries);
  const staged = await stageExtensionArchive(await zip(version), { root, publicKey });
  const { sha256, packageDigest } = staged;
  const approved = { id, version, execution: 'trusted-node-v1', status: 'approved', sha256, packageDigest };
  const activate = () => activateStagedVersion({ root, publicKey, db, id, version, enableScopes: [] });
  const directory = path.join(root, id);
  for (const decision of [null, [], [{ ...approved, version: '1.0.2' }],
    [{ ...approved, packageDigest: '0'.repeat(64) }], [{ ...approved, id: 'example.other' }]]) {
    entries = decision;
    await assert.rejects(activate(), { code: 'extension_review_required' });
    assert.equal(pointer(directory, 'current'), null);
    assert.equal(fs.existsSync(path.join(directory, 'activation.pending.json')), false);
  }
  const passive = { ...approved, execution: undefined };
  for (const decision of [[passive], [{ ...approved, execution: true }], [approved, passive]]) {
    entries = decision;
    assert.equal(review.archiveStatus(entries, approved), 'approved');
    await assert.rejects(activate(), { code: 'extension_execution_review_required' });
    assert.equal(pointer(directory, 'current'), null);
    assert.equal(fs.existsSync(path.join(directory, 'activation.pending.json')), false);
  }
  entries = [approved];
  await activate();
  entries = [];
  const refused = await loader.initializeInstalledExtensions({ root, publicKey });
  try {
    assert.deepEqual(refused.failures, [{ id, code: 'extension_review_required' }]);
    assert.equal(runtime.get(id), null);
    assert.equal(pointer(directory, 'current'), version);
  } finally {
    await refused.release();
  }
  entries = [passive];
  const held = await loader.initializeInstalledExtensions({ root, publicKey });
  try {
    assert.deepEqual(held.failures, [{ id, code: 'extension_execution_review_required' }]);
    assert.equal(runtime.get(id), null);
  } finally {
    await held.release();
  }
  const legacy = { id, version, sha256, execution: 'trusted-node-v1', status: 'approved' };
  entries = [legacy];
  assert.throws(() => review.assertApprovedPackage(root, approved),
    { code: 'extension_execution_review_required' });
  entries = [approved];
  const started = await loader.initializeInstalledExtensions({ root, publicKey });
  try {
    assert.deepEqual(started.loaded, [id]);
    const worker = runtime.get(id);
    entries = [passive];
    await assert.rejects(worker.plan({}), { code: 'extension_execution_review_required' });
    entries = [];
    await assert.rejects(worker.plan({}), { code: 'extension_review_required' });
    entries = [approved, { packageDigest, status: 'blocked' }];
    await assert.rejects(worker.finalize({}, []), { code: 'extension_release_withdrawn' });
    entries = [legacy];
    const receipt = path.join(directory, '.archive-receipts', packageDigest, sha256);
    fs.writeFileSync(receipt, 'invalid receipt');
    await assert.rejects(worker.plan({}), { code: 'extension_review_required' });
    entries = [approved];
    fs.writeFileSync(path.join(staged.directory, 'worker.js'), 'changed fixture');
    await assert.rejects(worker.plan({}), { code: 'extension_hash_invalid' });
  } finally {
    await started.release();
  }
});

test('preflight checks both saved versions without running code or exposing queue contents', async t => {
  const { preflight } = require('../api/src/services/extension-preflight');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { root, publicKey };
  const releases = [];
  t.mock.method(review, 'approvals', () => releases);
  const directory = path.join(root, id);
  for (const [version, slot] of [['1.0.0', 'previous'], ['1.0.1', 'current']]) {
    const staged = await stageExtensionArchive(await zip(version), config);
    releases.push({ id, version, packageDigest: staged.packageDigest, execution: 'trusted-node-v1', status: 'approved' });
    fs.writeFileSync(path.join(directory, slot), version);
  }
  const scan = () => preflight(config);
  const approved = scan();
  assert.equal(approved.ready, true);
  assert.deepEqual(approved.checks.map(({ slot, packageDigest }) => [slot, packageDigest]), [
    ['current', releases[1].packageDigest], ['previous', releases[0].packageDigest],
  ]);
  delete releases[0].execution;
  assert.equal(scan().ready, false);
  assert.equal(scan().checks[1].status, 'extension_execution_review_required');
  assert.equal('packageDigest' in scan().checks[1], false);
  releases[0].status = 'blocked';
  assert.deepEqual(scan().checks.map(row => row.status), ['approved', 'extension_release_withdrawn']);
  releases.pop();
  assert.equal(scan().checks[0].status, 'extension_review_required');
  const journal = path.join(directory, 'activation.pending.json');
  const queue = path.join(root, '.activation-request.json');
  for (const file of [journal, queue]) fs.writeFileSync(file, 'synthetic-private-marker');
  const before = fs.readdirSync(directory);
  const result = scan();
  assert.equal(result.ready, false);
  assert.deepEqual(result.checks.slice(0, 2), [
    { status: 'pending-queue' }, { id, status: 'unfinished-activation' },
  ]);
  assert.deepEqual(fs.readdirSync(directory), before);
  for (const file of [journal, queue]) assert.equal(fs.readFileSync(file, 'utf8'), 'synthetic-private-marker');
  const { spawnSync } = require('node:child_process');
  const cli = spawnSync(process.execPath, ['api/scripts/extensions.cjs', 'preflight'], {
    windowsHide: true, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, POSNIC_ENV_FILE: path.join(root, 'no-env'),
      POSNIC_EXTENSIONS_ROOT: root, POSNIC_EXTENSION_REVIEWS_FILE: path.join(root, 'absent'),
      POSNIC_EXTENSIONS_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }) },
  });
  assert.equal(cli.status, 2);
  assert.ok(!cli.stdout.includes('synthetic-private-marker'));
  assert.ok(!cli.stdout.includes(root));
  assert.equal(JSON.parse(cli.stdout).checks[2].status, 'extension_review_unavailable');
});
