'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const choices = require('../api/src/services/extension-till-choices');
const policy = require('../api/src/services/extension-device-policy');
const market = require('../api/src/services/extension-marketplace');
test('only scoped, active connector processes can report running', async (t) => {
  const runtime = require('../api/src/services/extension-runtime');
  const grants = require('../api/src/services/extension-desktop-grants');
  const access = require('../api/src/services/extension-access');
  const row = { license: 'a'.repeat(24), branchId: 'b'.repeat(24), extensionId: 'demo.orders' };
  const dep = { name: 'demo', version: '1.0.0' };
  const descriptor = { id: row.extensionId, desktopConnector: dep, packageDigest: 'c'.repeat(64) };
  t.mock.method(runtime, 'get', () => descriptor);
  let allowed = true;
  t.mock.method(access, 'assertCurrent', async (db, scope, desc, permissions) => {
    assert.deepEqual(permissions, ['background.run']);
    if (!allowed) throw Error('revoked');
  });
  t.mock.method(
    grants,
    'active',
    (binding) =>
      binding.branchId === row.branchId &&
      binding.license === row.license &&
      binding.extensionId === row.extensionId &&
      binding.packageDigest === descriptor.packageDigest
  );
  const running = async () => 'running';
  assert.equal(await policy.connectorState({}, row, 'queued', running), undefined);
  assert.equal(await policy.connectorState({}, row, 'installed', running), 'running');
  assert.equal(
    await policy.connectorState({}, { ...row, branchId: 'd'.repeat(24) }, 'installed', running),
    'setup-required'
  );
  assert.equal(
    await policy.connectorState({}, row, 'installed', () => ({ settings: 'private' })),
    'unknown'
  );
  allowed = false;
  assert.equal(await policy.connectorState({}, row, 'installed', running), 'unknown');
  descriptor.desktopConnector = null;
  assert.equal(await policy.connectorState({}, row, 'installed', running), undefined);
});
test('branch choices are optional, pinned, audited, reversible and isolated', async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server'),
    { MongoClient, ObjectId } = require('mongodb');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('ownerChoices');
  const scope = {
    license: new ObjectId(),
    branchId: new ObjectId(),
    branch: { branch_name: 'West' },
  };
  const actor = String(new ObjectId()),
    id = 'example.orders',
    releaseId = 'b'.repeat(64);
  const item = { id, releaseId, revision: 0, assigned: true, branchId: String(scope.branchId) };
  const choose = (args = {}) => choices.choose(db, scope, actor, { ...item, ...args });
  process.env.POSNIC_EXTENSION_ASSIGN_TILLS = '0';
  await assert.rejects(choose(), /unavailable/);
  process.env.POSNIC_EXTENSION_ASSIGN_TILLS = '1';
  let blocked = true;
  t.mock.method(market, 'browse', async () => [
    { id, version: '1.0.0', sha256: releaseId, compatible: true, blocked },
  ]);
  await assert.rejects(choose(), /signed release/);
  blocked = false;
  await assert.rejects(choose({ mode: 'required' }), /branch/);
  await assert.rejects(choose({ branchId: String(new ObjectId()) }), /branch/);
  await assert.rejects(choose({ releaseId: 'a'.repeat(64) }), /signed release/);
  const inventory = db.collection('extension_till_inventory');
  const key = String(scope.license) + ':' + String(scope.branchId);
  const good = 'c'.repeat(64),
    other = 'd'.repeat(64),
    expired = 'e'.repeat(64);
  await inventory.insertMany([
    { _id: good, scopes: [key], seenAt: new Date(), name: 'Counter A' },
    { _id: other, scopes: [key + '0'], seenAt: new Date(), name: 'Elsewhere' },
    { _id: expired, scopes: [key], seenAt: new Date(0), name: 'Retired' },
  ]);
  assert.deepEqual(
    (await choices.list(db, scope)).tills.map((t) => t.id),
    [good]
  );
  await assert.rejects(choose({ targets: [] }), /distinct/);
  await assert.rejects(choose({ targets: [good, good] }), /distinct/);
  await assert.rejects(choose({ targets: [other] }), /linked tills changed/);
  await assert.rejects(choose({ targets: [expired] }), /linked tills changed/);
  const concurrent = await Promise.allSettled([choose(), choose()]);
  assert.equal(concurrent.filter((v) => v.status === 'fulfilled').length, 1);
  assert.equal((await choices.list(db, { ...scope, branchId: new ObjectId() })).items.length, 0);
  assert.equal((await choices.list(db, scope)).items[0].assigned, true);
  // Damaged selections must not prevent the owner from stopping delivery.
  for (const targets of ['bad-list', [good, 'bad-key'], [good, good], [], [null, good]]) {
    await db.collection('extension_till_choices').updateOne({}, { $set: { targets } });
    const [held] = (await choices.list(db, scope)).items;
    assert.equal(held.selectionInvalid, true);
    assert.equal(held.assigned, true);
    assert.deepEqual(held.targets, []);
    assert.deepEqual(held.reports, []);
    assert.equal(held.selectedCount, 0);
    assert.doesNotMatch(JSON.stringify(held), /bad-list|bad-key/);
  }
  await assert.rejects(choose({ assigned: false }), /changed/);
  blocked = true;
  assert.equal((await choose({ revision: 1, assigned: false })).revision, 2);
  const row = await db.collection('extension_till_choices').findOne({});
  assert.deepEqual(
    row.history.map((e) => [e.actor, e.assigned]),
    [
      [actor, true],
      [actor, false],
    ]
  );
  assert.equal(await db.collection('extension_installations').countDocuments(), 0);
  process.env.POSNIC_EXTENSION_POLICY_SYNC = '1';
  assert.equal(choices.enabled(), false);
});
test('central and owner revisions cannot replace mandates or replay withdrawn choices', () => {
  const selected = {
    mode: 'optional',
    revision: 0,
    ownerRevision: 1,
    ownerAssigned: true,
    releaseId: 'signed',
  };
  const stopped = { ...selected, ownerRevision: 2, ownerAssigned: false, releaseId: null };
  const required = { mode: 'required', revision: 1, releaseId: 'mandate' };
  assert.equal(policy.validRevision(selected), true);
  assert.equal(policy.validRevision(stopped, selected), true);
  assert.equal(policy.validRevision(selected, stopped), false);
  assert.equal(policy.validRevision({ ...selected, releaseId: 'different' }, selected), false);
  assert.equal(policy.validRevision(required, selected), true);
  const newer = { ...selected, revision: 2, mode: 'recommended' };
  assert.equal(policy.validRevision(newer, selected), true);
  assert.equal(policy.validRevision({ ...newer, releaseId: 'changed' }, selected), false);
  assert.equal(policy.validRevision(newer, stopped), false);
  assert.equal(policy.validRevision({ ...newer, ownerRevision: 2 }, stopped), false);
  assert.equal(policy.validRevision({ ...newer, ownerRevision: 3 }, stopped), true);
  const mandated = { ...required, lastOwnerChoice: { ownerRevision: 2, ownerAssigned: false } };
  assert.equal(policy.validRevision(newer, mandated, true), false);
  assert.equal(policy.validRevision({ ...newer, ownerRevision: 3 }, mandated, true), true);
  assert.equal(policy.validRevision({ ...required, revision: 2 }, mandated), true);
  assert.equal(policy.validRevision(stopped, required), false);
  assert.equal(policy.validRevision({ ...required, ownerAssigned: true, ownerRevision: 1 }), false);
});
test('only pairing can resolve a deferred branch kit at the same shop revision', () => {
  const stop = { mode: 'optional', revision: 0, ownerRevision: 4, ownerAssigned: false, releaseId: null };
  const kit = { ...stop, ownerDeferred: true, catalogue: null };
  const saved = { ...kit, kitExpiresAt: Date.now() + 10000 };
  const selected = { ...stop, ownerAssigned: true, releaseId: 'b'.repeat(64) };
  assert.equal(policy.validRevision(kit), true);
  assert.equal(policy.validRevision(kit, saved), true);
  assert.equal(policy.validRevision(selected, saved, true), true);
  assert.equal(policy.validRevision(stop, saved, true), true);
  assert.equal(policy.validRevision(stop, saved), false);
  assert.equal(policy.validRevision(selected, saved), false);
  assert.equal(policy.validRevision(selected, stop, true), false);
  assert.equal(policy.validRevision(selected, { ...stop, kitExpiresAt: saved.kitExpiresAt }, true), false);
  assert.equal(policy.validRevision(selected, kit, true), false);
  assert.equal(policy.validRevision(kit, stop), false);
  assert.equal(policy.validRevision(kit, selected), false);
  assert.equal(policy.validRevision(kit, undefined, true), false);
  assert.equal(policy.validRevision({ ...selected, ownerRevision: 3 }, saved, true), false);
  assert.equal(policy.validRevision({ ...selected, releaseId: 'c'.repeat(64) }, selected, true), false);
  assert.equal(policy.validRevision({ ...stop, ownerRevision: 5 }, saved), true);
  for (const patch of [{ ownerAssigned: true }, { mode: 'required' }, { catalogue: {} }, { releaseId: selected.releaseId }])
    assert.equal(policy.validRevision({ ...kit, ...patch }), false);
});

test('manual branch refresh shares the startup lock and stops with the watcher', async () => {
  const db = {},
    scope = { license: 'a'.repeat(24), branchId: 'b'.repeat(24) };
  let resolve,
    active = true;
  const watcher = policy.watch(db, {
    manual: true,
    interval: 0,
    active: () => active,
    run: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  assert.equal(policy.canRefresh({}), false);
  await assert.rejects(policy.refresh(db, scope), { status: 409 });
  resolve();
  await watcher.ready;
  const retry = policy.refresh(db, scope);
  await assert.rejects(policy.refresh(db, scope), { status: 409 });
  resolve({ checked: 1, failed: 0 });
  assert.deepEqual(await retry, { checked: 1, failed: 0 });
  active = false;
  await assert.rejects(policy.refresh(db, scope), { status: 409 });
  watcher.stop();
  active = true;
  assert.equal(policy.canRefresh(db), false);
});
test('a scheduled check still covers all branches after a manual retry', async () => {
  const db = {},
    scope = { license: 'a'.repeat(24), branchId: 'b'.repeat(24) };
  let scheduled, finish;
  const runs = [];
  const watcher = policy.watch(db, {
    manual: true,
    interval: 15,
    schedule(fn) {
      scheduled = fn;
      return {};
    },
    clear() {},
    run: async (database, branch) => {
      runs.push(branch);
      if (branch)
        await new Promise((resolve) => {
          finish = resolve;
        });
      return { checked: 1, failed: 0 };
    },
  });
  await watcher.ready;
  const manual = policy.refresh(db, scope);
  const periodic = scheduled();
  assert.deepEqual(runs, [undefined, scope]);
  finish();
  await Promise.all([manual, periodic]);
  assert.deepEqual(runs, [undefined, scope, undefined]);
  watcher.stop();
});
test('managed startup stops local readiness checks on shutdown and never calls the gateway early', async (t) => {
  const previous = process.env.POSNIC_MANAGED_PROFILE;
  process.env.POSNIC_MANAGED_PROFILE = 'fixture';
  t.after(() => {
    if (previous === undefined) delete process.env.POSNIC_MANAGED_PROFILE;
    else process.env.POSNIC_MANAGED_PROFILE = previous;
  });
  const profile = require('../api/src/utils/managed-profile');
  const ready = t.mock.method(profile, 'assignmentFor', async () => false);
  const db = {};
  const calls = [];
  const delays = [];
  let pending, cleared;
  const watcher = policy.watch(db, {
    interval: 0, manual: true,
    run: async () => calls.push('unexpected'),
    schedule(fn, delay) {
      delays.push(delay);
      pending = fn;
      return { fn };
    },
    clear(timer) { cleared = timer.fn; },
  });
  await watcher.ready;
  assert.deepEqual(calls, []);
  await assert.rejects(
    policy.refresh(db, { license: 'a'.repeat(24), branchId: 'b'.repeat(24) }),
    { status: 503 }
  );
  for (let n = 0; n < 6; n++) await pending();
  assert.deepEqual(delays, [5000, 10000, 20000, 40000, 60000, 60000, 60000]);
  watcher.stop();
  assert.equal(cleared, pending);
  await pending();
  assert.equal(ready.mock.callCount(), 8);
  assert.deepEqual(calls, []);
});
test('a delayed outlet cannot suppress periodic checks or trigger repeated cloud requests', async t => {
  const previous = process.env;
  process.env = { ...previous, POSNIC_MANAGED_PROFILE: 'fixture' };
  t.after(() => { process.env = previous; });
  const branches = ['a'.repeat(24), 'b'.repeat(24), 'c'.repeat(24)];
  const profile = require('../api/src/utils/managed-profile');
  t.mock.method(profile, 'assignmentFor', async () => ({ deviceId: 'test', revision: 1, branches }));
  let now = 1000, pending, unavailable = true;
  const local = [branches[0]];
  const runs = [];
  t.mock.method(Date, 'now', () => now);
  const db = { collection: () => ({ find: () => ({ toArray: async () => {
    if (unavailable) throw Error('local database starting');
    return local.map(_id => ({ _id }));
  } }) }) };
  const watcher = policy.watch(db, {
    interval: 15,
    schedule(fn) { pending = fn; return {}; },
    clear() {}, warn() {},
    run: async (_, scope) => runs.push(scope ? [...scope] : 'all'),
  });
  t.after(() => watcher.stop());
  await watcher.ready;
  assert.deepEqual(runs, []);
  unavailable = false;
  await pending();
  assert.deepEqual(runs, [[branches[0]]]);
  now += 899999;
  await pending();
  assert.equal(runs.length, 1);
  now++;
  await pending();
  assert.deepEqual(runs, [[branches[0]], [branches[0]]]);
  local.push(...branches.slice(1));
  await pending();
  assert.deepEqual(runs[2], branches.slice(1));
  await pending();
  assert.equal(runs[3], 'all');
});
test('recheck after offline boot is opt-in, serialized and stoppable', async () => {
  let attempt = 0,
    pending,
    cleared,
    warnings = 0;
  const watcher = policy.watch(
    {},
    {
      interval: 15,
      run: async () => {
        if (++attempt === 1) throw Error('offline');
      },
      warn: () => warnings++,
      schedule: (fn, delay) => {
        assert.equal(delay, 900000);
        pending = fn;
        return { fn };
      },
      clear: (handle) => {
        cleared = handle.fn;
      },
    }
  );
  assert.equal(pending, undefined);
  await watcher.ready;
  assert.equal(warnings, 1);
  await pending();
  assert.equal(attempt, 2);
  watcher.stop();
  assert.equal(cleared, pending);
  await pending();
  assert.equal(attempt, 2);
  await policy.watch(
    {},
    { interval: 1, run: async () => {}, schedule: () => assert.fail('unexpected retry') }
  ).ready;
});
