'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const queue = require('../api/src/services/extension-install-queue');
const loader = require('../api/src/services/extension-package-loader');
const runtime = require('../api/src/services/extension-runtime');
const { signed, publicKey, id } = require('./helpers/signed-inventory.cjs');
const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
test('access comparisons use the verified branch grant and ignore pending or sibling approvals', async () => {
  const shared = require('../api/src/services/extension-shared-update');
  const policy = require('../src/extension-access-policy');
  const old = 'a'.repeat(64);
  const read = { id: 'state.read', required: false, purpose: 'Open records' };
  const write = { id: 'state.write', required: true, purpose: 'Save records' };
  const previous = policy.normalize(
    {
      version: 1,
      permissions: [read, write, { id: 'reports.read', required: true, purpose: 'Reports' }],
      destinations: [
        { origin: 'https://old.example', purpose: 'Records' },
        { origin: 'https://stay.example', purpose: 'Records' },
      ],
    },
    {}
  );
  const next = policy.normalize(
    {
      version: 1,
      permissions: [
        { ...read, required: true, purpose: 'View deliveries' },
        { ...write, required: false },
        { id: 'orders.read', required: false, purpose: 'View orders' },
      ],
      destinations: [
        { origin: 'https://new.example', purpose: 'Reports' },
        { origin: 'https://stay.example', purpose: 'Deliveries' },
      ],
    },
    {}
  );
  const current = { id, version: '1.0.0', packageDigest: old, accessPolicy: previous };
  const grant = {
    packageDigest: old,
    policyDigest: policy.digest(previous),
    permissions: ['state.write', 'reports.read'],
  };
  const own = {
    license: scope.license,
    branch_id: scope.branchId,
    enabled: true,
    packageDigest: old,
    accessConsent: grant,
  };
  const sibling = {
    ...own,
    branch_id: '3'.repeat(24),
    accessConsent: { ...grant, permissions: [...grant.permissions, 'state.read'] },
  };
  const rows = [sibling, own];
  const db = { collection: () => ({ find: () => ({ toArray: async () => rows }) }) };
  const review = async () => {
    const result = await shared.attach(
      { db, installScope: scope },
      { id, version: '1.1.0', packageDigest: 'b'.repeat(64), accessReview: policy.review(next) },
      { get: () => current }
    );
    assert.equal(result.accessReview.digest, policy.digest(next));
    return result.accessReview.changes;
  };
  assert.deepEqual(await review(), {
    version: '1.0.0',
    permissions: [
      { id: 'orders.read', reasons: ['added'] },
      {
        id: 'state.read',
        reasons: ['ungranted', 'required', 'purpose'],
        previousPurpose: 'Open records',
      },
      { id: 'state.write', reasons: ['optional'] },
    ],
    destinations: [
      { origin: 'https://new.example', reason: 'added' },
      { origin: 'https://stay.example', reason: 'purpose', previousPurpose: 'Records' },
    ],
    removed: [policy.permissions['reports.read']],
    removedOrigins: ['https://old.example'],
  });
  rows.shift();
  own.pendingAccessConsent = sibling.accessConsent;
  own.accessConsent = { ...grant, revoked: true };
  assert.deepEqual(await review(), { unavailable: true });
  own.accessConsent = grant;
  current.packageDigest = 'c'.repeat(64);
  assert.deepEqual(await review(), { unavailable: true });
  rows.pop();
  assert.equal(await review(), undefined);
});
test('single-shop recovery warning distinguishes legacy upgrades from new installs and restores', async () => {
  const shared = require('../api/src/services/extension-shared-update');
  const rows = [];
  const db = { collection: () => ({ find: () => ({ toArray: async () => rows }) }) };
  const review = (extra = {}) =>
    shared.attach(
      { db, installScope: scope },
      { id, packageDigest: 'b'.repeat(64), accessReview: {}, ...extra }
    );
  assert.equal((await review()).rollbackUnavailable, undefined);
  const old = 'a'.repeat(64);
  const row = {
    license: scope.license,
    branch_id: scope.branchId,
    enabled: true,
    packageDigest: old,
  };
  rows.push(row);
  assert.equal((await review()).rollbackUnavailable, true);
  assert.equal((await review({ packageDigest: old })).rollbackUnavailable, undefined);
  assert.equal(
    (await review({ recovery: true, currentDigest: old })).rollbackUnavailable,
    undefined
  );
  row.accessConsent = { packageDigest: 'c'.repeat(64) };
  assert.equal((await review()).rollbackUnavailable, true);
  row.accessConsent = { packageDigest: old };
  assert.equal((await review()).rollbackUnavailable, undefined);
});
test('safe mode, shutdown and failed starts invalidate retained workers even after restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-stop-'));
  t.after(() => {
    runtime.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const version = '1.0.0';
  const packageDigest = signed(root, version);
  fs.writeFileSync(path.join(root, id, 'current'), version);
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals',
    () => [{ id, version, packageDigest, execution: 'trusted-node-v1', status: 'approved' }]);
  const stopped = { code: 'extension_runtime_stopped' };
  for (const mode of ['safe', 'shutdown', 'missing-key']) {
    const boot = await loader.initializeInstalledExtensions({ root, publicKey });
    const cached = runtime.get(id);
    try {
      cached.assertRelease();
      if (mode === 'safe') await loader.initializeInstalledExtensions({ safeMode: true });
      if (mode === 'shutdown') await boot.release();
      if (mode === 'missing-key') {
        const refused = await loader.initializeInstalledExtensions({ root, publicKey: null });
        assert.equal(refused.failures[0].code, 'extension_trust_key_missing');
      }
      assert.equal(runtime.get(id), null);
      assert.throws(cached.assertRelease, stopped);
      await assert.rejects(cached.plan({}), stopped);
    } finally {
      await boot.release();
    }
    const restart = await loader.initializeInstalledExtensions({ root, publicKey });
    try {
      await boot.release();
      runtime.get(id).assertRelease();
      await assert.rejects(cached.finalize({}, []), stopped);
    } finally {
      await restart.release();
    }
  }
});

test('in-flight replies lose authority when stopped, withdrawn or changed on disk', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-reply-'));
  t.after(() => {
    runtime.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const version = '1.0.0';
  const packageDigest = signed(root, version);
  fs.writeFileSync(path.join(root, id, 'current'), version);
  let status = 'approved';
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals',
    () => [{ id, version, packageDigest, execution: 'trusted-node-v1', status }]);
  let finish;
  t.mock.method(require('../src/extension-worker'), 'callWorker',
    () => new Promise(resolve => { finish = resolve; }));
  const boot = await loader.initializeInstalledExtensions({ root, publicKey });
  try {
    const worker = runtime.get(id);
    const plan = worker.plan({});
    status = 'blocked';
    finish({ state: {} });
    await assert.rejects(plan, { code: 'extension_release_withdrawn' });
    status = 'approved';
    const file = path.join(root, id, 'versions', version, 'manifest.json');
    const bytes = fs.readFileSync(file);
    const changed = { code: 'extension_install_digest_changed' };
    const interrupted = worker.finalize({}, []);
    fs.writeFileSync(file, bytes.subarray(0, 10));
    finish({ state: { revision: 99 } });
    await assert.rejects(interrupted, changed);
    fs.writeFileSync(file, bytes);
    const replaced = worker.plan({});
    assert.notEqual(signed(root, version, false, { revision: 2 }), packageDigest);
    finish({ state: {} });
    await assert.rejects(replaced, changed);
    await assert.rejects(worker.plan({}), changed);
    assert.equal(signed(root, version), packageDigest);
    const pointer = path.join(root, id, 'current');
    const moved = worker.plan({});
    fs.writeFileSync(pointer, '2.0.0');
    finish({ state: {} });
    await assert.rejects(moved, changed);
    assert.throws(worker.assertRelease, changed);
    fs.writeFileSync(pointer, version);
    const journal = path.join(root, id, 'activation.pending.json');
    const pending = worker.plan({});
    fs.writeFileSync(journal, '{}');
    finish({ state: {} });
    await assert.rejects(pending, { code: 'extension_activation_recovery_required' });
    await assert.rejects(worker.plan({}), { code: 'extension_activation_recovery_required' });
    fs.unlinkSync(journal);
    const recovered = worker.plan({});
    finish({ state: { revision: 1 } });
    assert.deepEqual(await recovered, { state: { revision: 1 } });
    t.diagnostic('Incomplete files, a different signed package at the same version, a moved pointer and an unfinished activation each stopped a pending reply. Restored files allowed a fresh call.');
    const result = worker.finalize({}, []);
    await loader.initializeInstalledExtensions({ safeMode: true });
    finish({});
    await assert.rejects(result, { code: 'extension_runtime_stopped' });
  } finally {
    await boot.release();
  }
});

test('safe mode supersedes a pending database lookup and releases the startup lock', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-pending-'));
  t.after(() => {
    runtime.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, id));
  t.mock.method(queue, 'apply', async () => {});
  let queried = false;
  const db = { collection: () => ({ findOne: async () => {
    queried = true;
    await loader.initializeInstalledExtensions({ safeMode: true });
    return null;
  } }) };
  await assert.rejects(loader.initializeInstalledExtensions({ root, publicKey, db }),
    { code: 'extension_runtime_stopped' });
  assert.ok(queried);
  assert.deepEqual(runtime.list(), []);
  const restarted = await loader.initializeInstalledExtensions({ root, publicKey });
  await restarted.release();
});

test('safe launch skips the queue and shared activation cannot switch a second branch', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-branches-'));
  t.after(() => {
    runtime.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const current = path.join(root, id, 'current');
  const old = signed(root, '1.0.0');
  const next = signed(root, '1.1.0');
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals',
    () => [
      { id, version: '1.0.0', packageDigest: old, execution: 'trusted-node-v1', status: 'approved' },
      { id, version: '1.1.0', packageDigest: next, execution: 'trusted-node-v1', status: 'approved' },
    ]);
  fs.writeFileSync(current, '1.0.0');
  const other = {
    extensionId: id,
    license: scope.license,
    branch_id: '3'.repeat(24),
    packageDigest: old,
    enabled: true,
  };
  const branches = [other];
  let writes = 0;
  const db = {
    collection(name) {
      return {
        findOne: async () =>
          ['extension_device_assignments', 'extension_release_pins'].includes(name) ? null : {},
        find: () => ({ toArray: async () => (name === 'extension_installations' ? branches : []) }),
        updateMany: async () => writes++,
        updateOne: async () => writes++,
      };
    },
  };
  const options = { root, db, publicKey };
  queue.queue({ ...options, id, version: '1.1.0', scope });
  // Safe mode must clear a previously loaded worker even when the key file is unavailable.
  const prior = await loader.initializeInstalledExtensions({ root, publicKey });
  try {
    assert.equal(runtime.get(id).version, '1.0.0');
  } finally {
    await prior.release();
  }
  const env = process.env;
  const savedKey = env.POSNIC_EXTENSIONS_PUBLIC_KEY;
  const savedFile = env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE;
  try {
    delete env.POSNIC_EXTENSIONS_PUBLIC_KEY;
    env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE = path.join(root, 'missing.pub');
    const safe = await loader.initializeInstalledExtensions({ root, db, safeMode: true });
    assert.equal(safe.safeMode, true);
    await assert.rejects(loader.initializeInstalledExtensions({ root, db }), { code: 'ENOENT' });
  } finally {
    if (savedKey !== undefined) env.POSNIC_EXTENSIONS_PUBLIC_KEY = savedKey;
    if (savedFile === undefined) delete env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE;
    else env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE = savedFile;
  }
  assert.deepEqual(runtime.list(), []);
  assert.equal(queue.read(root).version, '1.1.0');
  for (const enabled of [true, false]) {
    other.enabled = enabled;
    await assert.rejects(queue.apply(options), /multi_branch_upgrade_required/);
    assert.equal(writes, 0);
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
  }
  const startup = await loader.initializeInstalledExtensions(options);
  try {
    assert.equal(runtime.get(id).version, '1.0.0');
  } finally {
    await startup.release();
  }
  branches.length = 0;
  await queue.apply(options);
  assert.equal(queue.read(root), null);
  assert.equal(fs.readFileSync(current, 'utf8').trim(), '1.1.0');
  assert.equal(fs.readFileSync(path.join(root, id, 'previous'), 'utf8').trim(), '1.0.0');
});

for (const damage of [
  'none', 'before-first-use', 'with-data',
  'schema-compatible', 'schema-changed', 'schema-sibling', 'schema-after-consent',
])
  test(
    'restoring a previous signed version keeps the branch disabled and blocks the replaced digest / ' +
      damage,
    { skip: !process.env.MONGOMS_SYSTEM_BINARY },
    async (t) => {
      const { MongoMemoryServer } = require('mongodb-memory-server');
      const { MongoClient, ObjectId } = require('mongodb');
      const recovery = require('../api/src/services/extension-recovery');
      const access = require('../api/src/services/extension-access');
      const policy = require('../src/extension-access-policy');
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-recovery-'));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const mongo = await MongoMemoryServer.create({
        binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
      });
      const client = new MongoClient(mongo.getUri());
      t.after(async () => {
        await client.close();
        await mongo.stop();
      });
      const db = client.db('synthetic');
      const config = { db, root, publicKey };
      t.mock.method(queue, 'configuration', () => config);
      const shop = { license: new ObjectId(scope.license), branchId: new ObjectId(scope.branchId) };
      const actor = { userId: '3'.repeat(24), permissions: ['manage'] };
      await db.collection('branches').insertOne({ _id: shop.branchId, license: shop.license });
      const schemaCase = damage.startsWith('schema-');
      const initial = schemaCase ? { version: 1, records: [] } : {};
      const original = signed(root, '1.0.0', true, initial),
        bad = signed(root, '1.1.0', true, initial);
      const approved = [
        { id, version: '1.0.0', packageDigest: original, execution: 'trusted-node-v1', status: 'approved' },
        { id, version: '1.1.0', packageDigest: bad, execution: 'trusted-node-v1', status: 'approved' },
      ];
      let releases = approved;
      t.mock.method(require('../api/src/services/extension-release-review'), 'approvals', () => releases);
      let revision = 0;
      async function apply(version, rollbackFrom, afterQueue) {
        await queue.queue({
          ...config,
          id,
          version,
          scope: shop,
          beforeQueue: async (descriptor) => {
            await access.save(
              db,
              shop,
              descriptor,
              actor,
              {
                packageDigest: descriptor.packageDigest,
                policyDigest: policy.digest(descriptor.accessPolicy),
                expectedRevision: revision++,
                permissions: ['orders.read'],
              },
              { pending: true }
            );
            return { rollbackFrom };
          },
        });
        if (afterQueue) await afterQueue();
        return queue.apply(config);
      }
      await apply('1.0.0');
      await apply('1.1.0');
      const namespace = require('../api/src/services/extension-namespace');
      const verified = loader.loadVerifiedDirectory(
        path.join(root, id, 'versions', '1.0.0'),
        publicKey
      ).descriptor;
      if (damage === 'with-data') {
        await namespace.setEnabled(db, shop, verified, actor, true);
        await db
          .collection('extension_namespaces')
          .updateOne({ extensionId: id }, { $set: { data: { records: ['saved'] } } });
      }
      if (schemaCase) {
        const filter = { license: shop.license, branch_id: shop.branchId, extensionId: id };
        const sale = { ...filter, _id: new ObjectId(), sales_id: 'QA-POST-UPDATE',
          currency: 'USD', totalMinor: 2175, taxMinor: 175, status: 'paid' };
        const receipt = { ...filter, operationId: 'checkout-0004', saleId: sale._id, status: 'committed' };
        await db.collection('sales').insertOne(sale);
        await db.collection('extension_command_receipts').insertOne(receipt);
        const states = db.collection('extension_namespaces');
        const data = { version: damage === 'schema-changed' ? 2 : 1, records: [sale.sales_id] };
        const active = loader.loadVerifiedDirectory(path.join(root, id, 'versions', '1.1.0'), publicKey);
        await namespace.setEnabled(db, shop, active.descriptor, actor, true);
        await states.updateOne(filter, { $set: { data } });
        if (damage === 'schema-sibling') {
          await states.insertOne({ ...filter, branch_id: new ObjectId(), data: { version: 2 } });
        }
        await recovery.recover(db, shop, actor.userId, { id, action: 'disable' });
        const review = () => recovery.recover(db, shop, actor.userId, { id, action: 'previous' });
        const current = path.join(root, id, 'current');
        const expected = damage === 'schema-compatible' ? '1.0.0' : '1.1.0';
        if (damage === 'schema-changed' || damage === 'schema-sibling') {
          await assert.rejects(review(), { code: 'extension_state_version_incompatible', status: 409 });
          assert.ok(!queue.read(root));
        } else {
          const prior = await review();
          if (damage === 'schema-after-consent') {
            await assert.rejects(apply(prior.version, prior.currentDigest, async () => {
              assert.ok(queue.read(root));
              data.version = 2;
              await states.updateOne(filter, { $set: { data } });
            }),
              { code: 'extension_state_version_incompatible' });
            queue.cancel({ root, scope: shop });
          } else {
            await apply(prior.version, prior.currentDigest);
          }
        }
        assert.equal(fs.readFileSync(current, 'utf8').trim(), expected);
        assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
        const installed = await db.collection('extension_installations').findOne(filter);
        assert.equal(installed.packageDigest, expected === '1.0.0' ? original : bad);
        const retained = await states.findOne(filter);
        assert.equal(retained.lifecycle.enabled, false);
        assert.deepEqual(retained.data, data);
        assert.deepEqual(await db.collection('sales').find().toArray(), [sale]);
        assert.deepEqual(await db.collection('extension_command_receipts').find().toArray(), [receipt]);
        return;
      }
      if (damage !== 'none')
        fs.writeFileSync(path.join(root, id, 'versions', '1.1.0', 'worker.js'), 'damaged');
      await recovery.recover(db, shop, actor.userId, { id, action: 'disable' });
      const before = await db.collection('extension_namespaces').findOne({ extensionId: id });
      releases = [approved[1]];
      await assert.rejects(recovery.recover(db, shop, actor.userId, { id, action: 'previous' }),
        { code: 'extension_review_required' });
      releases = approved;
      const prior = await recovery.recover(db, shop, actor.userId, { id, action: 'previous' });
      assert.equal(prior.packageDigest, original);
      assert.equal(prior.currentDigest, bad);
      await apply(prior.version, prior.currentDigest);
      assert.equal((await recovery.list(db, shop))[0].enabled, false);
      assert.deepEqual(
        (await db.collection('extension_namespaces').findOne({ extensionId: id })).data,
        before.data
      );
      if (damage === 'none') await assert.rejects(apply('1.1.0'), /extension_version_quarantined/);
      else {
        const restored = await db
          .collection('extension_installations')
          .findOne({ extensionId: id });
        assert.ok(restored.quarantinedDigests.includes(bad));
        assert.equal(before.lifecycle.enabled, false);
        if (damage === 'before-first-use') assert.equal(before.data, undefined);
        await namespace.setEnabled(db, shop, verified, actor, true);
        const after = await db.collection('extension_namespaces').findOne({ extensionId: id });
        assert.deepEqual(
          after.data,
          damage === 'with-data' ? { records: ['saved'] } : verified.initialState
        );
      }
      assert.equal(fs.readFileSync(path.join(root, id, 'current'), 'utf8').trim(), '1.0.0');
    }
  );
const { createStartupGuard } = require('../src/extension-startup');
test('two interrupted desktop launches pause before activation until an explicit recovery restart', async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-profile-'));
  t.after(() => {
    runtime.clear();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  const root = path.join(profile, 'extensions');
  const original = signed(root, '1.0.0');
  t.mock.method(require('../api/src/services/extension-release-review'), 'approvals',
    () => [{ id, version: '1.0.0', packageDigest: original, execution: 'trusted-node-v1', status: 'approved' }]);
  signed(root, '1.1.0');
  const pointer = path.join(root, id, 'current');
  fs.writeFileSync(pointer, '1.0.0');
  queue.queue({ root, publicKey, id, version: '1.1.0', scope });
  for (let i = 0; i < 2; i++) {
    const child = require('node:child_process').spawnSync(
      process.execPath,
      [
        '-e',
        "const {createStartupGuard}=require('./src/extension-startup');const reason=createStartupGuard(process.argv[1]).begin(process.argv[2]);process.exit(reason?1:25)",
        profile,
        root,
      ],
      { windowsHide: true, cwd: path.resolve(__dirname, '..') }
    );
    assert.equal(child.status, 25);
  }
  const safe = createStartupGuard(profile);
  assert.equal(safe.begin(root), 'interrupted');
  const state = await loader.initializeInstalledExtensions({
    root,
    publicKey,
    db: { collection: () => assert.fail('must skip activation') },
    safeMode: !!safe.reason,
  });
  assert.equal(state.safeMode, true);
  assert.deepEqual(runtime.list(), []);
  assert.equal(queue.read(root).version, '1.1.0');
  assert.equal(fs.readFileSync(pointer, 'utf8'), '1.0.0');
  safe.interfaceReady();
  safe.cleanQuit();
  assert.equal(createStartupGuard(profile).begin(root), 'interrupted');
  queue.cancel({ root, scope });
  assert.equal(safe.exitSafeMode(), true);
  const restored = createStartupGuard(profile);
  assert.equal(restored.begin(root), null);
  const result = await loader.initializeInstalledExtensions({
    root,
    publicKey,
    safeMode: !!restored.reason,
  });
  try {
    assert.equal(runtime.get(id).version, '1.0.0');
  } finally {
    await result.release();
  }
  restored.interfaceReady();
  restored.cleanQuit();
  assert.equal(fs.existsSync(path.join(profile, '.extension-startup.json')), false);
});
test('staging alone, manual safe launch and clean starts do not consume crash attempts', (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-health-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const root = path.join(profile, 'extensions'),
    marker = path.join(profile, '.extension-startup.json');
  signed(root, '1.0.0');
  assert.equal(createStartupGuard(profile).begin(root), null);
  assert.equal(fs.existsSync(marker), false);
  fs.writeFileSync(path.join(root, id, 'current'), '1.0.0');
  assert.equal(createStartupGuard(profile, { manual: true }).begin(root), 'manual');
  assert.equal(fs.existsSync(marker), false);
  let alarm;
  const options = {
    schedule: (fn, ms) => {
      assert.equal(ms, 30000);
      alarm = fn;
      return 1;
    },
    cancel: () => {
      alarm = null;
    },
  };
  const first = createStartupGuard(profile, options);
  assert.equal(first.begin(root), null);
  assert.equal(first.begin(root), null);
  first.interfaceReady();
  first.setResponsive(false);
  assert.equal(alarm, null);
  first.setResponsive(true);
  assert.equal(typeof alarm, 'function');
  first.rendererFailed();
  assert.equal(alarm, null);
  first.cleanQuit();
  assert.equal(JSON.parse(fs.readFileSync(marker)).attempts, 1);
  const second = createStartupGuard(profile, options);
  assert.equal(second.begin(root), null);
  second.interfaceReady();
  alarm();
  assert.equal(fs.existsSync(marker), false);
  fs.writeFileSync(marker, 'corrupt');
  const damaged = createStartupGuard(profile);
  assert.equal(damaged.begin(root), 'unavailable');
  assert.equal(damaged.exitSafeMode(), true);
  assert.equal(fs.existsSync(marker), false);
});
test(
  'shared update requires fresh independent approvals across shops and survives interruption',
  { skip: !process.env.MONGOMS_SYSTEM_BINARY },
  async (t) => {
    const express = require('express');
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const { MongoClient, ObjectId } = require('mongodb');
    const shared = require('../api/src/services/extension-shared-update');
    const { createRouter } = require('../api/src/routes/extensions.routes');
    const policy = require('../src/extension-access-policy');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-shared-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const mongo = await MongoMemoryServer.create();
    const client = new MongoClient(mongo.getUri());
    t.after(async () => {
      await client.close();
      await mongo.stop();
    });
    const db = client.db('shared');
    const config = { root, publicKey, db };
    t.mock.method(queue, 'configuration', () => config);
    const old = signed(root, '1.0.0', true),
      version = '1.1.0',
      packageDigest = signed(root, version, true);
    const current = path.join(root, id, 'current');
    fs.writeFileSync(current, '1.0.0');
    const descriptor = loader.loadVerifiedDirectory(
      path.join(root, id, 'versions', version),
      publicKey
    ).descriptor;
    const target = {
      id,
      version,
      packageDigest,
      accessReview: policy.review(descriptor.accessPolicy),
    };
    const shops = ['North', 'South', 'Private'].map((branch_name) => ({
      license: new ObjectId(),
      branchId: new ObjectId(),
      actor: new ObjectId(),
      branch: { branch_name },
    }));
    shops[1].license = shops[0].license;
    const installations = db.collection('extension_installations');
    for (const shop of shops) {
      await db
        .collection('branches')
        .insertOne({ _id: shop.branchId, license: shop.license, ...shop.branch });
      await installations.insertOne({
        license: shop.license,
        branch_id: shop.branchId,
        extensionId: id,
        enabled: true,
        packageDigest: old,
        accessConsent: {
          packageDigest: old,
          policyDigest: target.accessReview.digest,
          permissions: ['orders.read'],
          approvedBy: String(shop.actor),
        },
        accessHistory: [{ packageDigest: old, event: 'installation-approved' }],
        version: '1.0.0',
      });
    }
    let active = shops[0];
    const app = express();
    app.use(
      express.json(),
      createRouter({
        operator: { revalidateOperator: async req => req.user },
        authenticate(req, res, next) {
          req.db = db;
          req.user = { _id: active.actor, usertype: 'owner' };
          req.tenantContext = { licenseId: active.license, branchId: active.branchId };
          next();
        },
      })
    );
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    t.after(() => server.close());
    const post = async (index, route, body, status = 200) => {
      active = shops[index];
      const res = await fetch(
        'http://127.0.0.1:' + server.address().port + '/installation/' + route,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      const data = await res.json();
      assert.equal(res.status, status, JSON.stringify(data));
      return data;
    };
    // The signed ZIP must show the same recovery risk to every affected branch
    // without revealing which shop lacks a current approval.
    const archive = require('archiver')('zip');
    const chunks = [];
    archive.on('data', (chunk) => chunks.push(chunk));
    const finished = require('node:events').once(archive, 'end');
    const directory = path.join(root, id, 'versions', version);
    for (const name of fs.readdirSync(directory))
      archive.append(fs.readFileSync(path.join(directory, name)), { name });
    await archive.finalize();
    await finished;
    const stage = async () => {
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/installation/stage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: Buffer.concat(chunks),
      });
      const data = await res.json();
      assert.equal(res.status, 200, JSON.stringify(data));
      return data;
    };
    assert.equal((await stage()).rollbackUnavailable, undefined);
    const owner = { branch_id: shops[2].branchId };
    const { accessConsent } = await installations.findOne(owner);
    await installations.updateOne(owner, { $unset: { accessConsent: '' } });
    const warning = await stage();
    assert.equal(warning.rollbackUnavailable, true);
    assert.equal(JSON.stringify(warning).includes(String(shops[2].branchId)), false);
    await installations.updateOne(owner, {
      $set: { accessConsent: { ...accessConsent, revoked: true } },
    });
    assert.equal((await stage()).rollbackUnavailable, true);
    await installations.updateOne(owner, { $set: { accessConsent } });
    assert.equal(queue.read(root), null);
    const zipDigest = crypto.createHash('sha256').update(Buffer.concat(chunks)).digest('hex');
    let decisions = [{ id, version, packageDigest, sha256: zipDigest, execution: 'trusted-node-v1', status: 'approved' }];
    t.mock.method(
      require('../api/src/services/extension-release-review'),
      'approvals',
      () => decisions
    );
    const impact = (await shared.attach({ db, installScope: active }, target)).shared;
    assert.equal(target.rollbackUnavailable, undefined);
    assert.deepEqual(Object.keys(impact).sort(), [
      'approved',
      'branch',
      'count',
      'plan',
      'waiting',
    ]);
    assert.equal(impact.branch, 'North');
    assert.equal(impact.count, 3);
    const sharedPlan = impact.plan;
    const users = db.collection('users');
    const account = { _id: active.actor, license: active.license };
    const assignments = shops.map((shop) => ({ branch_id: shop.branchId }));
    await users.insertOne({
      ...account,
      usertype: 'owner',
      branch_access: [assignments[0], assignments[2]],
    });
    const inventory = async (usertype = 'owner') => {
      const request = {
        db,
        installScope: shops[0],
        user: { ...account, usertype, branch_access: assignments },
        tenantContext: { validated: true, licenseId: account.license, branchId: shops[0].branchId },
      };
      return (await shared.attach(request, { ...target })).shared.branches;
    };
    const north = { name: 'North', current: true, approved: false };
    const south = { name: 'South', current: false, approved: false };
    assert.deepEqual(await inventory(), [north]);
    assert.equal(await inventory('super_admin'), undefined);
    await users.updateOne(account, { $set: { usertype: 'super_admin', branch_access: [] } });
    assert.deepEqual(await inventory('super_admin'), [north, south]);
    const device = require('./helpers/extension-managed-fixture.cjs')(
      root, db, shops.map((shop) => shop.branchId)
    );
    try {
      assert.equal(await inventory('super_admin'), undefined);
      await device.ready([shops[0].branchId]);
      assert.deepEqual(await inventory('super_admin'), [north]);
      await device.ready([shops[1].branchId]);
      assert.equal(await inventory('super_admin'), undefined);
      await device.ready(shops.map((shop) => shop.branchId));
      assert.deepEqual(await inventory('super_admin'), [north, south]);
    } finally {
      device.restore();
    }
    await users.updateOne(account, { $set: { usertype: 'owner', branch_access: assignments } });
    assert.deepEqual(await inventory(), [north, south]);
    const approve = (index, expectedRevision, plan = sharedPlan, status) =>
      post(
        index,
        'activate',
        {
          id,
          version,
          sharedPlan: plan,
          archiveReview: index !== 2 ? { sha256: zipDigest, status: 'approved' } : undefined,
          approval: {
            packageDigest,
            policyDigest: target.accessReview.digest,
            expectedRevision,
            permissions: ['orders.read'],
          },
        },
        status
      );
    await approve(0, 0, null, 409);
    const authorized = decisions;
    decisions = decisions.map(({ execution, ...passive }) => passive);
    await approve(0, 0, sharedPlan, 409);
    assert.equal(queue.read(root), null);
    assert.equal(await installations.countDocuments({ pendingAccessConsent: { $exists: true } }), 0);
    assert.deepEqual(await inventory(), [north, south]);
    decisions = authorized;
    assert.equal((await approve(0, 0)).waiting, 2);
    assert.deepEqual(await inventory(), [{ ...north, approved: true }, south]);
    await users.updateOne(account, { $set: { branch_access: [assignments[0]] } });
    assert.deepEqual(await inventory(), [{ ...north, approved: true }]);
    assert.equal(queue.read(root), null);
    const source = { id, version, repository: 'demo/private-releases', tag: 'v' + version,
      asset: 'release.zip', assetId: 17, sha256: 'b'.repeat(64) };
    const pins = db.collection('extension_release_pins');
    const remotePin = { license: shops[2].license, branch_id: shops[2].branchId,
      extensionId: id, packageDigest, source };
    await pins.insertOne(remotePin);
    const archiveOnly = decisions;
    const githubOnly = [{ ...source, packageDigest, execution: 'trusted-node-v1', status: 'approved' }];
    decisions = [...archiveOnly, ...githubOnly];
    assert.equal((await approve(1, 0)).waiting, 1);
    assert.equal((await approve(2, 0)).restartRequired, true);
    const withdrawal = { id, packageDigest, sharedPlan, expectedRevision: 1 };
    active = shops[0];
    const status = await (
      await fetch('http://127.0.0.1:' + server.address().port + '/installation/status')
    ).json();
    assert.deepEqual(status.withdrawal, { ...withdrawal, version });
    assert.equal(status.pending, null);
    await post(0, 'withdraw-shared', withdrawal);
    assert.equal(queue.read(root), null);
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    assert.equal((await approve(0, 2)).restartRequired, true);
    await post(0, 'withdraw-shared', withdrawal, 409);

    const approvedDecisions = decisions;
    assert.equal(await queue.reviewPending(db, root, queue.read(root)), undefined);
    decisions = archiveOnly;
    active = shops[0];
    const paused = await (
      await fetch('http://127.0.0.1:' + server.address().port + '/installation/status')
    ).json();
    assert.equal(paused.queueStatus, 'review-required');
    assert.equal(JSON.stringify(paused).includes(source.repository), false);
    await assert.rejects(queue.apply(config), /withdrawn/);
    decisions = approvedDecisions;
    await pins.deleteOne({ _id: remotePin._id });
    assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'review-required');
    await pins.insertOne(remotePin);
    // The approval list can change while the remaining startup checks await I/O.
    const verify = shared.verify;
    const lateWithdrawal = t.mock.method(shared, 'verify', async (...args) => {
      await verify(...args);
      decisions = archiveOnly;
    });
    await assert.rejects(queue.apply(config), /withdrawn/);
    lateWithdrawal.mock.restore();
    assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    decisions = githubOnly;
    assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'review-required');
    await assert.rejects(queue.apply(config), { code: 'extension_review_changed' });
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    decisions = approvedDecisions;
    const first = { branch_id: shops[0].branchId };
    await installations.updateOne(first, {
      $set: { 'pendingAccessConsent.approvedAt': new Date(0) },
    });
    assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'review-required');
    await assert.rejects(queue.apply(config), /Shared installations/);
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    await installations.updateOne(first, {
      $set: { 'pendingAccessConsent.approvedAt': new Date() },
    });
    const fourth = await installations.insertOne({
      license: new ObjectId(),
      branch_id: new ObjectId(),
      extensionId: id,
      enabled: true,
      packageDigest: old,
    });
    await assert.rejects(queue.apply(config), /approval_required/);
    await installations.deleteOne({ _id: fourth.insertedId });
    // A late move of another approving branch must stop the host-wide switch.
    const queued = queue.read(root);
    const participant = shops.find((shop) => String(shop.branchId) !== queued.branchId);
    const moved = new ObjectId();
    const branchRows = db.collection('branches');
    const lateMove = t.mock.method(shared, 'verify', async (...args) => {
      await verify(...args);
      await branchRows.updateOne({ _id: participant.branchId }, { $set: { license: moved } });
    });
    try {
      await assert.rejects(queue.apply(config), { code: 'extension_assignment_changed' });
      assert.deepEqual(queue.read(root), queued);
      assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
      assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    } finally {
      lateMove.mock.restore();
      await branchRows.updateOne(
        { _id: participant.branchId, license: moved },
        { $set: { license: participant.license } }
      );
    }
    const scope = { license: String(shops[0].license), branchId: String(shops[0].branchId) };
    // One shared pointer serves three branches across two shops. A stopped
    // upgrade may restore it only while every original installation agrees.
    const oldSource = { ...source, version: '1.0.0', tag: 'v1.0.0', assetId: 16, sha256: 'a'.repeat(64) };
    const oldDecision = { ...oldSource, packageDigest: old, execution: 'trusted-node-v1', status: 'approved' };
    const oldPins = shops.map(shop => ({
      license: shop.license, branch_id: shop.branchId, extensionId: id, packageDigest: old, source: oldSource,
    }));
    // The first branch installed the old version by ZIP. Only the other
    // branches should require a matching GitHub release pin.
    const oldZip = require('archiver')('zip');
    const oldBytes = [];
    oldZip.on('data', chunk => oldBytes.push(chunk));
    const closed = require('node:events').once(oldZip, 'end');
    const oldDirectory = path.join(root, id, 'versions', '1.0.0');
    for (const name of fs.readdirSync(oldDirectory))
      oldZip.append(fs.readFileSync(path.join(oldDirectory, name)), { name });
    await oldZip.finalize();
    await closed;
    const receipt = await require('../api/src/services/extension-installation')
      .stageExtensionArchive(Buffer.concat(oldBytes), config);
    assert.equal(receipt.packageDigest, old);
    const archiveApproval = { id, version: '1.0.0', packageDigest: old, sha256: receipt.sha256,
      execution: 'trusted-node-v1', status: 'approved' };
    await installations.updateOne({ branch_id: shops[0].branchId, extensionId: id }, {
      $set: { 'accessConsent.archiveReview': { sha256: receipt.sha256, status: 'approved' } },
    });
    await pins.insertMany(oldPins.slice(1));
    const journal = path.join(root, id, 'activation.pending.json');
    const allRows = () => installations.find({ extensionId: id }).sort({ _id: 1 }).toArray();
    const initialRows = await allRows();
    decisions = [...approvedDecisions, oldDecision];
    await assert.rejects(require('../api/src/services/extension-activation').activateStagedVersion({
      ...config, id, version, enableScopes: [scope], requestedByShop: true, sharedPlan,
      afterPointer() { throw Error('interrupt shared switch'); },
    }), /interrupt shared switch/);
    assert.equal(fs.readFileSync(current, 'utf8').trim(), version);
    assert.ok(fs.existsSync(journal));
    assert.deepEqual(await allRows(), initialRows);
    decisions = [oldDecision, { ...githubOnly[0], status: 'blocked' }];
    const checkStartup = async restored => {
      const result = await loader.initializeInstalledExtensions(config);
      try {
        assert.ok(result.failures.some(error => error.code === 'extension_release_withdrawn'));
        assert.deepEqual(result.loaded, restored ? [id] : []);
        assert.equal(fs.existsSync(journal), !restored);
        assert.equal(fs.readFileSync(current, 'utf8').trim(), restored ? '1.0.0' : version);
        assert.deepEqual(queue.read(root), queued);
      } finally { await result.release(); }
    };
    await checkStartup(false);
    decisions = [...decisions, archiveApproval];
    const privateScope = { branch_id: shops[2].branchId, extensionId: id };
    await installations.updateOne(privateScope, { $set: { 'accessConsent.revoked': true } });
    await checkStartup(false);
    await installations.updateOne(privateScope, { $unset: { 'accessConsent.revoked': '' } });
    await branchRows.updateOne({ _id: participant.branchId }, { $set: { license: moved } });
    await checkStartup(false);
    await branchRows.updateOne({ _id: participant.branchId }, { $set: { license: participant.license } });
    await pins.updateOne({ _id: oldPins[2]._id }, { $set: { 'source.assetId': 19 } });
    await checkStartup(false);
    await pins.updateOne({ _id: oldPins[2]._id }, { $set: { 'source.assetId': oldSource.assetId } });
    await checkStartup(true);
    assert.deepEqual(await allRows(), initialRows);
    assert.equal(await queue.reviewPending(db, root, queued), 'review-required');
    t.diagnostic('ZIP approval and two branch pins matched before the prior shared release resumed. No grant changed.');
    decisions = approvedDecisions;

    await assert.rejects(
      require('../api/src/services/extension-activation').activateStagedVersion({
        ...config,
        id,
        version,
        enableScopes: [scope],
        requestedByShop: true,
        sharedPlan,
        afterPointer() {
          throw Error('interrupted');
        },
      }),
      /interrupted/
    );
    decisions = githubOnly;
    await assert.rejects(queue.apply(config), { code: 'extension_review_changed' });
    assert.ok(fs.existsSync(path.join(root, id, 'activation.pending.json')));
    // Only one branch's grant reached MongoDB. A withdrawal must leave the
    // journal in place and never expose the mismatched installation.
    decisions = [...approvedDecisions, oldDecision];
    const beforeLostReply = db.collection.bind(db);
    let writes = 0;
    const lostReply = t.mock.method(db, 'collection', (name, ...options) => {
      const collection = beforeLostReply(name, ...options);
      if (name === 'extension_installations') {
        const write = collection.updateOne.bind(collection);
        collection.updateOne = async (filter, change, ...args) => {
          const result = await write(filter, change, ...args);
          if (change.$set?.accessConsent && result.matchedCount === 1) {
            writes++;
            throw Error('lost branch acknowledgement');
          }
          return result;
        };
      }
      return collection;
    });
    try {
      await assert.rejects(queue.apply(config), /lost branch acknowledgement/);
    } finally { lostReply.mock.restore(); }
    assert.equal(writes, 1);
    const partial = await allRows();
    assert.equal(partial.filter(row => row.packageDigest === packageDigest).length, 1);
    assert.equal(partial.filter(row => row.packageDigest === old).length, 2);
    decisions = [oldDecision, archiveApproval, { ...githubOnly[0], status: 'blocked' }];
    await checkStartup(false);
    assert.deepEqual(await allRows(), partial);
    assert.throws(() => queue.cancel({ root, scope }), /recovery_required/);
    decisions = [...approvedDecisions, oldDecision];
    await queue.apply(config);
    const committedRows = await allRows();
    assert.deepEqual(committedRows.map(row => row.accessHistory), initialRows.map(row => row.accessHistory));
    assert.equal(fs.readFileSync(path.join(root, id, 'previous'), 'utf8').trim(), '1.0.0');
    assert.equal(fs.existsSync(journal), false);
    t.diagnostic('A lost reply after one branch committed kept the partial switch unavailable. Reapproval resumed all three branches without duplicating consent.');
    await pins.deleteMany({ _id: { $in: oldPins.slice(1).map(pin => pin._id) } });
    assert.equal(queue.read(root), null);
    assert.equal(fs.readFileSync(current, 'utf8').trim(), version);
    for (const shop of shops) {
      const row = await installations.findOne({ branch_id: shop.branchId });
      assert.equal(row.packageDigest, packageDigest);
      assert.equal(row.accessConsent.approvedBy, String(shop.actor));
      assert.equal(row.pendingAccessConsent, undefined);
      assert.equal(row.previousApprovedDigest, old);
    }
    decisions = [...approvedDecisions, { id, version: '1.0.0', packageDigest: old, execution: 'trusted-node-v1', status: 'approved' }];
    const review = { id, action: 'previous' };
    await post(0, 'recovery', review, 409);
    const states = db.collection('extension_namespaces');
    const repair = async (index) => {
      const prior = await post(index, 'recovery', review);
      assert.equal(prior.packageDigest, old);
      const body = {
        id,
        version: prior.version,
        sharedPlan: prior.shared.plan,
        recovery: true,
        approval: {
          packageDigest: old,
          policyDigest: prior.accessReview.digest,
          expectedRevision: prior.accessRevision,
          permissions: ['orders.read'],
        },
      };
      if (index === 0) {
        await assert.rejects(shared.inspect(db, shops[0], prior), /Use Recovery/);
        // A retained namespace can change between the review and approval.
        // Never identify the affected shop or write an obsolete approval.
        const privateScope = { extensionId: id, license: shops[2].license, branch_id: shops[2].branchId };
        const saved = await installations.findOne({ branch_id: shops[0].branchId });
        const incompatible = await states.insertOne({ ...privateScope, data: { version: 2 } });
        const denied = await post(0, 'activate', body, 409);
        assert.equal(denied.error.code, 'extension_state_version_incompatible');
        assert.match(denied.error.message, /leave the extension disabled.*signed repair/i);
        assert.equal(JSON.stringify(denied).includes(String(shops[2].branchId)), false);
        assert.equal(JSON.stringify(denied).includes(String(shops[2].license)), false);
        assert.deepEqual(await installations.findOne({ branch_id: shops[0].branchId }), saved);
        assert.equal(queue.read(root), null);
        await states.deleteOne({ _id: incompatible.insertedId });
        await post(0, 'activate', { ...body, sharedPlan }, 409);
        await post(0, 'activate', { ...body, recovery: false }, 409);
      }
      return post(index, 'activate', body);
    };
    for (let i = 0; i < shops.length; i++) {
      await post(i, 'recovery', { id, action: 'disable' });
      await states.updateOne(
        { branch_id: shops[i].branchId },
        { $set: { data: { records: [i] } } }
      );
      if (i === 1) {
        await installations.updateOne(
          { branch_id: shops[i].branchId },
          { $unset: { previousApprovedDigest: '' } }
        );
        await post(i, 'recovery', review, 409);
        await installations.updateOne(
          { branch_id: shops[i].branchId },
          { $set: { previousApprovedDigest: old } }
        );
      }
      const response = await repair(i);
      assert.equal(response.restartRequired, i === 2);
      if (i < 2) assert.equal(queue.read(root), null);
    }
    assert.equal(queue.read(root).rollbackFrom, packageDigest);
    await states.updateOne(first, { $set: { 'lifecycle.enabled': true } });
    await assert.rejects(queue.apply(config), /Disable the extension/);
    assert.equal(fs.readFileSync(current, 'utf8').trim(), version);
    await states.updateOne(first, { $set: { 'lifecycle.enabled': false } });
    fs.writeFileSync(path.join(root, id, 'versions', version, 'worker.js'), 'damaged');
    const originalCollection = db.collection.bind(db);
    const hook = t.mock.method(db, 'collection', (name) => {
      const c = originalCollection(name);
      if (name === 'extension_installations') {
        const write = c.updateOne.bind(c);
        c.updateOne = async (...args) => {
          const result = await write(...args);
          if (args[1].$set?.accessConsent) throw Error('power loss during restoration');
          return result;
        };
      }
      return c;
    });
    await assert.rejects(queue.apply(config), /power loss during restoration/);
    hook.mock.restore();
    assert.equal(await installations.countDocuments({ quarantinedDigests: packageDigest }), 1);
    await queue.apply(config);
    assert.equal(queue.read(root), null);
    assert.equal(fs.readFileSync(current, 'utf8').trim(), '1.0.0');
    for (let i = 0; i < shops.length; i++) {
      const key = { branch_id: shops[i].branchId };
      const row = await installations.findOne(key);
      assert.equal(row.packageDigest, old);
      assert.deepEqual(row.quarantinedDigests, [packageDigest]);
      const state = await states.findOne(key);
      assert.equal(state.lifecycle.enabled, false);
      assert.deepEqual(state.data, { records: [i] });
    }
    fs.writeFileSync(path.join(root, id, 'versions', version, 'worker.js'), 'module.exports = {};');
    for (let i = 0; i < shops.length; i++)
      assert.match((await approve(i, 0, sharedPlan, 409)).error.message, /quarantined/);
    assert.equal(queue.read(root), null);
  }
);
