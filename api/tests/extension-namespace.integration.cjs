'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const {
  readNamespace,
  executeNamespace,
  recoverNamespace,
  setEnabled,
  readLifecycleAudit,
  setInstalled,
} = require('../src/services/extension-namespace');
let mongo, client, db;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('extension_namespace');
});
after(async () => {
  await client?.close();
  await mongo?.stop();
});
function fixture() {
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const actor = { userId: String(new ObjectId()), permissions: ['read', 'write', 'manage'] };
  const descriptor = {
    id: 'posnic.example',
    version: '1.0.0',
    initialState: { records: [] },
    commands: { add: ['write'], clear: ['manage'] },
    plan: async ({ state, command, operationId }) =>
      command.type === 'clear'
        ? { state: { records: [] }, effects: [], result: { deleted: true } }
        : {
            state: {
              records: [...state.records, { id: operationId, description: command.description }],
            },
            effects: [{ kind: 'stock.debit', reference: operationId }],
            result: { recordId: operationId },
          },
  };
  const input = {
    requestKey: 'request-operation-001',
    expectedRevision: 0,
    command: { type: 'add', description: 'Private unpaid item' },
  };
  return { scope, actor, descriptor, input };
}
const noEffect = { executeEffect: async () => ({ applied: true }) };

async function versionedBranch() {
  const { scope, descriptor, actor, input } = fixture();
  descriptor.initialState.version = 1;
  const plan = descriptor.plan;
  descriptor.plan = async (args) => {
    const result = await plan(args);
    result.state.version = 1;
    return result;
  };
  await setEnabled(db, scope, descriptor, actor, true);
  const collection = db.collection('extension_namespaces');
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: descriptor.id };
  return {
    descriptor,
    get: () => collection.findOne(key),
    restore: (records) => collection.updateOne(key, { $set: { 'data.records': records } }),
    migrate: (version) => collection.updateOne(key, { $set: { 'data.version': version } }),
    read: () => readNamespace(db, scope, descriptor, actor),
    run: (executeEffect) => executeNamespace(db, scope, descriptor, actor, input, { executeEffect }),
    recover: (executeEffect) => recoverNamespace(db, scope, descriptor, actor, { executeEffect }),
    enable: (enabled) => setEnabled(db, scope, descriptor, actor, enabled),
    scope, actor, input,
  };
}

test('same-schema restore during planning preserves restored records without claiming the command', async () => {
  const f = await versionedBranch();
  const plan = f.descriptor.plan;
  f.descriptor.plan = async args => {
    await f.restore([{ id: 'restored' }]);
    return plan(args);
  };
  await assert.rejects(f.run(assert.fail), { code: 'extension_revision_conflict' });
  const row = await f.get();
  assert.deepEqual(row.data.records, [{ id: 'restored' }]);
  assert.equal(row.pending, undefined);
  assert.equal(row.revision, 0);
});

test('same-schema restore after debit holds the journal without overwriting restored records', async () => {
  const f = await versionedBranch();
  const item = { _id: new ObjectId(), license: f.scope.license, branch_id: f.scope.branchId,
    track_inventory: true, item_status: 'regular', available_quantity: 5 };
  const items = db.collection('items');
  await items.insertOne(item);
  const debit = ({ operationId, sequence }) =>
    require('../src/services/extension-stock-effects').applyStockEffect(db, f.scope, {
      itemId: String(item._id), operationId, deltaMilli: -1000,
      stream: { id: f.descriptor.id, sequence },
    });
  const held = { code: 'extension_recovery_required' };
  await assert.rejects(f.run(async ctx => {
    const result = await debit(ctx);
    await f.restore([{ id: 'restored' }]);
    return result;
  }), held);
  const row = await f.get();
  assert.deepEqual(row.data.records, [{ id: 'restored' }]);
  assert.equal(row.pending.phase, 'planned');
  assert.equal(row.revision, 0);
  await assert.rejects(f.recover(assert.fail), held);
  assert.deepEqual(await f.get(), row);
  assert.equal((await items.findOne({ _id: item._id })).available_quantity, 4);
  const receipts = db.collection('extension_command_receipts');
  assert.equal(await receipts.countDocuments({ _id: row.pending.operationId }), 0);
  // Simulate reconciliation restoring the exact pre-command state.
  await f.restore([]);
  await f.recover(debit);
  const saved = await f.get();
  assert.equal(saved.pending, undefined);
  assert.equal(saved.data.records.length, 1);
  assert.equal(saved.data.records[0].id, row.pending.operationId);
  assert.equal((await items.findOne({ _id: item._id })).available_quantity, 4);
  assert.equal(await receipts.countDocuments({ _id: row.pending.operationId }), 1);
});

test('same-schema restore blocks replay of a previously interrupted plan', async () => {
  const f = await versionedBranch();
  await assert.rejects(f.run(async () => { throw Error('offline'); }), /offline/);
  await f.restore([{ id: 'restored' }]);
  const before = await f.get();
  await assert.rejects(f.recover(assert.fail), { code: 'extension_recovery_required' });
  assert.deepEqual(await f.get(), before);
});

test('same-schema restore during a refusal does not finalize the wrong state', async () => {
  const f = await versionedBranch();
  const refusal = { rejected: true, failureCode: 'extension_out_of_stock' };
  await assert.rejects(f.run(async () => {
    await f.restore([{ id: 'restored' }]);
    return refusal;
  }), { code: 'extension_recovery_required' });
  const held = await f.get();
  assert.equal(held.pending.phase, 'planned');
  assert.deepEqual(held.data.records, [{ id: 'restored' }]);
  await assert.rejects(f.recover(assert.fail), { code: 'extension_recovery_required' });
  await f.restore([]);
  await assert.rejects(f.recover(async () => refusal), { code: refusal.failureCode });
  const saved = await f.get();
  assert.equal(saved.pending, undefined);
  assert.equal(saved.revision, 0);
  assert.deepEqual(saved.data.records, []);
});

test('a legacy plan without an original state digest still resumes exactly once', async () => {
  const f = await versionedBranch();
  await assert.rejects(f.run(async () => { throw Error('offline'); }), /offline/);
  const held = await f.get();
  assert.match(held.pending.originalStateDigest, /^[a-f0-9]{64}$/);
  await db.collection('extension_namespaces').updateOne(
    { _id: held._id }, { $unset: { 'pending.originalStateDigest': '' } }
  );
  let calls = 0;
  const result = await f.recover(async () => { calls++; return { applied: true }; });
  assert.deepEqual(await f.run(assert.fail), result);
  assert.equal(calls, 1);
  assert.equal((await f.get()).data.records.length, 1);
});

const incompatible = { code: 'extension_state_version_incompatible', status: 409 };

test('restored schema blocks reads, commands and enabling but permits emergency disable', async () => {
  const f = await versionedBranch();
  await f.migrate(2);
  const before = await f.get();
  f.descriptor.plan = () => assert.fail('incompatible state reached extension');
  await assert.rejects(f.read(), incompatible);
  await assert.rejects(f.run(assert.fail), incompatible);
  assert.deepEqual(await f.get(), before);
  assert.equal((await f.enable(false)).enabled, false);
  await assert.rejects(f.enable(true), incompatible);
  assert.equal((await f.get()).lifecycle.enabled, false);
  await f.migrate(1);
  assert.equal((await f.enable(true)).enabled, true);
});

test('schema cannot be stripped by a plan or replaced by its finalizer', async () => {
  const f = await versionedBranch();
  const plan = f.descriptor.plan;
  f.descriptor.plan = async () => ({ state: { records: [] }, effects: [], result: {} });
  await assert.rejects(f.run(assert.fail), incompatible);
  assert.equal((await f.get()).pending, undefined);
  f.descriptor.plan = async (args) => ({ ...(await plan(args)), effects: [] });
  f.descriptor.finalize = (state) => ({ ...state, version: 2 });
  await assert.rejects(f.run(assert.fail), incompatible);
  const interrupted = await f.get();
  assert.deepEqual(interrupted.data, f.descriptor.initialState);
  assert.equal(interrupted.pending.phase, 'planned');
  delete f.descriptor.finalize;
  await f.recover(assert.fail);
  assert.equal((await f.get()).data.records.length, 1);
});

test('schema change during planning prevents the claim and stock debit', async () => {
  const f = await versionedBranch();
  const plan = f.descriptor.plan;
  f.descriptor.plan = async (args) => {
    await f.migrate(2);
    return plan(args);
  };
  await assert.rejects(f.run(assert.fail), incompatible);
  const row = await f.get();
  assert.equal(row.pending, undefined);
  assert.equal(row.data.version, 2);
  assert.equal(row.revision, 0);
});

test('schema change after stock debit preserves the journal until compatible recovery', async () => {
  const f = await versionedBranch();
  const item = { _id: new ObjectId(), license: f.scope.license, branch_id: f.scope.branchId,
    track_inventory: true, item_status: 'regular', available_quantity: 5 };
  const items = db.collection('items');
  await items.insertOne(item);
  const debit = ({ operationId, sequence }) =>
    require('../src/services/extension-stock-effects').applyStockEffect(db, f.scope, {
      itemId: String(item._id), operationId, deltaMilli: -1000,
      stream: { id: f.descriptor.id, sequence },
    });
  await assert.rejects(f.run(async (ctx) => {
    const result = await debit(ctx);
    await f.migrate(2);
    return result;
  }), incompatible);
  const pending = await f.get();
  assert.equal(pending.pending.phase, 'planned');
  assert.equal(pending.data.version, 2);
  assert.equal((await items.findOne({ _id: item._id })).available_quantity, 4);
  await assert.rejects(f.recover(assert.fail), incompatible);
  assert.deepEqual(await f.get(), pending);
  await f.migrate(1);
  await f.recover(debit);
  const saved = await f.get();
  assert.equal(saved.pending, undefined);
  assert.equal(saved.data.records.length, 1);
  assert.equal((await items.findOne({ _id: item._id })).available_quantity, 4);
});

for (const route of ['retry', 'activation']) {
  test('legacy receipt holds across interrupted schema migration during ' + route, async () => {
    const { terminalCleanup } = require('../src/services/extension-namespace');
    const { applyStockEffect } = require('../src/services/extension-stock-effects');
    const f = await versionedBranch();
    f.descriptor.packageDigest = 'e'.repeat(64);
    const { scope, descriptor } = f;
    const item = { _id: new ObjectId(), license: scope.license, branch_id: scope.branchId,
      track_inventory: true, item_status: 'regular', available_quantity: 5 };
    const items = db.collection('items');
    await items.insertOne(item);
    const interrupted = {
      collection(name, options) {
        const col = db.collection(name, options);
        const update = col.updateOne.bind(col);
        col.updateOne = async (filter, change, opts) => {
          if (change.$unset?.pending !== undefined) throw Error('interrupted before unlock');
          return update(filter, change, opts);
        };
        return col;
      },
    };
    const debit = operationId => applyStockEffect(db, scope, {
      itemId: String(item._id), operationId, deltaMilli: -1000,
    });
    await assert.rejects(executeNamespace(interrupted, scope, descriptor, f.actor, f.input, {
      executeEffect: ({ operationId }) => debit(operationId),
    }), /interrupted before unlock/);
    const saved = await f.get();
    assert.equal(saved.pending.phase, 'applied');
    assert.equal((await items.findOne({ _id: item._id })).available_quantity, 4);
    const receiptKey = { _id: saved.pending.operationId };
    const receipts = db.collection('extension_command_receipts');
    const original = await receipts.findOne(receiptKey);
    assert.equal(original.status, 'completed');
    // Older backups only retain the indexed receipt. The installation
    // inventory may have been read before the migration started.
    await db.collection('extension_namespaces').updateOne({ _id: saved._id }, { $unset: {
      'pending.committedStateDigest': '', 'pending.originalStateDigest': '', 'pending.receipt': '',
    } });
    const inventory = await f.get();
    await f.migrate(2);
    await debit('later-stock-movement-001');
    const migrated = await f.get();
    if (route === 'retry') await assert.rejects(f.recover(assert.fail), incompatible);
    else await assert.rejects(terminalCleanup(db, scope, descriptor, inventory), incompatible);
    assert.deepEqual(await f.get(), migrated);
    assert.deepEqual(await receipts.findOne(receiptKey), original);
    await f.migrate(1);
    if (route === 'activation') await (await terminalCleanup(db, scope, descriptor, inventory))();
    assert.deepEqual(await f.run(assert.fail), original.result);
    const result = await f.get();
    assert.equal(result.pending, undefined);
    assert.deepEqual(result.data, saved.data);
    assert.equal(result.revision, saved.revision);
    assert.equal((await items.findOne({ _id: item._id })).available_quantity, 3);
    assert.deepEqual(await receipts.findOne(receiptKey), original);
  });
}

test('database restarts at dispatch and completion retain the plan, stock debit and receipt', async t => {
  const { scope, descriptor, actor, input } = fixture();
  descriptor.packageDigest = 'd'.repeat(64);
  const server = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    instance: { args: ['--journalCommitInterval', '300'] },
  });
  const path = server.instanceInfo.dbPath;
  const writes = [];
  let connection;
  t.after(async () => {
    await connection?.close();
    await server.stop();
  });
  async function open() {
    connection = await MongoClient.connect(server.getUri(), { monitorCommands: true });
    connection.on('commandStarted', ({ command }) => {
      if (['extension_namespaces', 'extension_command_receipts', 'extension_lifecycle_events'].includes(command.update))
        writes.push({ collection: command.update, concern: command.writeConcern });
    });
    return connection.db('restart_stock', {
      writeConcern: { w: 'majority', journal: false, wtimeoutMS: 5000 },
    });
  }
  async function restart() {
    await connection.close();
    await server.stop({ doCleanup: false });
    await server.start();
    assert.equal(server.instanceInfo.dbPath, path);
    return open();
  }
  let shop = await open();
  const item = { _id: new ObjectId(), license: scope.license, branch_id: scope.branchId,
    track_inventory: true, item_status: 'regular', available_quantity: 5 };
  await shop.collection('items').insertOne(item, { writeConcern: { journal: true } });
  let dispatched;
  await assert.rejects(executeNamespace(shop, scope, descriptor, actor, input, {
    async executeEffect({ operationId }) {
      dispatched = operationId;
      throw Error('interrupted at dispatch');
    },
  }), /interrupted at dispatch/);
  shop = await restart();
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: descriptor.id };
  const pending = (await shop.collection('extension_namespaces').findOne(key))?.pending;
  assert.equal(typeof dispatched, 'string');
  assert.equal(pending?.operationId, dispatched);
  assert.equal(pending.packageDigest, descriptor.packageDigest);
  assert.equal(pending.phase, 'planned');
  const saved = await recoverNamespace(shop, scope, descriptor, actor, {
    async executeEffect({ operationId, sequence }) {
      assert.equal(operationId, dispatched);
      return require('../src/services/extension-stock-effects').applyStockEffect(shop, scope, {
        itemId: String(item._id), operationId, deltaMilli: -1000,
        stream: { id: descriptor.id, sequence },
      });
    },
  });
  shop = await restart();
  const restored = await shop.collection('extension_namespaces').findOne(key);
  assert.equal(restored.pending, undefined);
  assert.equal(restored.revision, 1);
  assert.equal(restored.data.records.length, 1);
  const receipt = await shop.collection('extension_command_receipts').findOne({ _id: dispatched });
  assert.deepEqual(receipt?.result, saved);
  const replay = await executeNamespace(shop, scope, descriptor, actor, input, {
    executeEffect: () => assert.fail('completed debit repeated'),
  });
  assert.deepEqual(replay, saved);
  assert.equal((await shop.collection('items').findOne({ _id: item._id })).available_quantity, 4);
  const stopped = await setEnabled(shop, scope, descriptor, actor, false);
  shop = await restart();
  const disabled = await shop.collection('extension_namespaces').findOne(key);
  assert.equal(disabled.lifecycle.enabled, false);
  assert.equal(disabled.lifecycle.generation, stopped.generation);
  assert.equal(await shop.collection('extension_lifecycle_events').countDocuments({
    namespaceId: disabled._id, generation: stopped.generation,
  }), 1);
  await assert.rejects(executeNamespace(shop, scope, descriptor, actor, {
    ...input, expectedRevision: 1, requestKey: 'restart-new-command',
  }, noEffect), { code: 'extension_disabled' });
  assert.ok(writes.some(w => w.collection === 'extension_command_receipts'));
  for (const write of writes)
    assert.deepEqual(write.concern, { w: 'majority', j: true, wtimeout: 5000 }, write.collection);
});

test('lost claim and receipt acknowledgements do not dispatch early or repeat a debit', async () => {
  const { scope, descriptor, actor, input } = fixture();
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: descriptor.id };
  const namespaces = db.collection('extension_namespaces');
  descriptor.finalize = state => {
    state.finalized = true;
    return state;
  };
  const lost = new Set(['extension_namespaces', 'extension_command_receipts']);
  const unreliable = {
    collection(name, options) {
      const collection = db.collection(name, options);
      const update = collection.updateOne.bind(collection);
      collection.updateOne = async (...args) => {
        const result = await update(...args);
        if (lost.delete(name)) throw Error('lost acknowledgement for ' + name);
        return result;
      };
      return collection;
    },
  };
  const calls = [];
  const effects = {
    async executeEffect({ operationId }) {
      calls.push(operationId);
      return { applied: true };
    },
  };
  await assert.rejects(executeNamespace(unreliable, scope, descriptor, actor, input, effects),
    /lost acknowledgement for extension_namespaces/);
  const { pending } = await namespaces.findOne(key);
  assert.equal(pending.phase, 'planned');
  assert.deepEqual(calls, []);
  await assert.rejects(recoverNamespace(unreliable, scope, descriptor, actor, effects),
    /lost acknowledgement for extension_command_receipts/);
  assert.equal((await namespaces.findOne(key)).pending.phase, 'applied');
  const receipt = await db.collection('extension_command_receipts').findOne({ _id: pending.operationId });
  assert.equal(receipt.status, 'completed');
  const receipts = db.collection('extension_command_receipts');
  const applied = await namespaces.findOne(key);
  assert.equal(applied.data.finalized, true);
  await receipts.updateOne({ _id: receipt._id }, { $set: { 'result.revision': 77 } });
  await assert.rejects(recoverNamespace(db, scope, descriptor, actor, effects),
    { code: 'extension_recovery_required' });
  assert.deepEqual(await namespaces.findOne(key), applied);
  await receipts.deleteOne({ _id: receipt._id });
  await namespaces.updateOne(key, { $set: { 'pending.phase': 'planned' } });
  await assert.rejects(recoverNamespace(db, scope, descriptor, actor, effects),
    { code: 'extension_recovery_required' });
  assert.deepEqual(calls, [pending.operationId]);
  await namespaces.updateOne(key, { $set: {
    'pending.phase': 'applied', 'pending.receipt.result.revision': 88,
  } });
  await assert.rejects(recoverNamespace(db, scope, descriptor, actor, effects),
    { code: 'extension_recovery_required' });
  assert.equal(await receipts.findOne({ _id: receipt._id }), null);
  await namespaces.replaceOne(key, applied);
  assert.deepEqual(await recoverNamespace(db, scope, descriptor, actor, effects), receipt.result);
  assert.deepEqual(await receipts.findOne({ _id: receipt._id }), receipt);
  assert.deepEqual(await executeNamespace(db, scope, descriptor, actor, input, effects), receipt.result);
  assert.deepEqual(calls, [pending.operationId]);
  assert.equal((await namespaces.findOne(key)).pending, undefined);
});

test('rejected terminal cleanup requires the original failure and an unchanged journal', async () => {
  const { scope, descriptor, actor, input } = fixture();
  const { terminalCleanup } = require('../src/services/extension-namespace');
  descriptor.packageDigest = 'b'.repeat(64);
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: descriptor.id };
  const interrupted = {
    collection(name, options) {
      const col = db.collection(name, options);
      const update = col.updateOne.bind(col);
      col.updateOne = async (filter, change, opts) => {
        if (change.$unset?.pending !== undefined) throw Error('lost rejection response');
        return update(filter, change, opts);
      };
      return col;
    },
  };
  await assert.rejects(executeNamespace(interrupted, scope, descriptor, actor, input, {
    executeEffect: async () => ({ rejected: true, failureCode: 'extension_stock_unavailable' }),
  }), /lost rejection response/);
  const states = db.collection('extension_namespaces');
  const row = await states.findOne(key);
  assert.equal(row.pending.phase, 'rejected');
  assert.equal(await terminalCleanup(db, scope, descriptor, {
    ...row, pending: { ...row.pending, failureCode: 'extension_other' },
  }), undefined);
  const finish = await terminalCleanup(db, scope, descriptor, row);
  await states.updateOne(key, { $set: { 'data.records': [{ id: 'restored' }] } });
  await assert.rejects(finish(), { code: 'extension_activation_operation_pending' });
  assert.equal(await terminalCleanup(db, scope, descriptor, row), undefined);
  assert.deepEqual((await states.findOne(key)).pending, row.pending);
  await states.replaceOne(key, row);
  await states.updateOne(key, { $set: { 'pending.phase': 'planned' } });
  await assert.rejects(finish(), { code: 'extension_activation_operation_pending' });
  assert.equal((await states.findOne(key)).pending.phase, 'planned');
  await states.replaceOne(key, row);
  const receipts = db.collection('extension_command_receipts');
  const receiptKey = { _id: row.pending.operationId };
  const lost = await terminalCleanup(db, scope, descriptor, row);
  await receipts.updateOne(receiptKey, { $set: { failureCode: 'extension_other' } });
  await assert.rejects(lost(), { code: 'extension_activation_operation_pending' });
  assert.deepEqual(await states.findOne(key), row);
  assert.equal(await terminalCleanup(db, scope, descriptor, row), undefined);
  await receipts.deleteOne(receiptKey);
  await (await terminalCleanup(db, scope, descriptor, row))();
  assert.deepEqual(await receipts.findOne(receiptKey), { ...receiptKey, ...row.pending.receipt });
  assert.equal((await states.findOne(key)).pending, undefined);
  await assert.rejects(executeNamespace(db, scope, descriptor, actor, input, {
    executeEffect: () => assert.fail('repeated rejected debit'),
  }), { code: 'extension_stock_unavailable' });
});

test('upgrade advances above imported fences without deleting items or replaying stock', async () => {
  const f = fixture();
  const token = require('node:crypto').createHash('sha256')
    .update(`${f.scope.license}:${f.scope.branchId}:${f.descriptor.id}`).digest('hex');
  const item = { _id: new ObjectId(), license: f.scope.license, branch_id: f.scope.branchId,
    track_inventory: true, item_status: 'regular', available_quantity: 5,
    extension_stock_streams: { [token]: { sequence: 330, digest: 'old-receipt', applied: true } } };
  await db.collection('items').insertMany([item,
    { ...item, _id: new ObjectId(), license: new ObjectId(), extension_stock_streams: { [token]: { sequence: 999 } } },
    { ...item, _id: new ObjectId(), branch_id: new ObjectId(), extension_stock_streams: { [token]: { sequence: 999 } } }]);
  const { applyStockEffect } = require('../src/services/extension-stock-effects');
  const deps = { executeEffect: async context => applyStockEffect(db, f.scope, {
    itemId: String(item._id), operationId: context.operationId, deltaMilli: -1000,
    stream: { id: f.descriptor.id, sequence: context.sequence } }) };
  const result = await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, deps);
  assert.deepEqual(await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, deps), result);
  const saved = await db.collection('items').findOne({ _id: item._id });
  assert.equal(saved.available_quantity, 4);
  assert.equal(saved.extension_stock_streams[token].sequence, 331);
  const row = await db.collection('extension_namespaces').findOne({ _id: token });
  assert.equal(row.effectSequence, 331);
  assert.equal(row.localStockFenceVersion, 1);
  assert.equal(await db.collection('items').countDocuments({ license: f.scope.license }), 2);
});

test('recovery requires the package that planned the pending effect even at the same version', async () => {
  const f = fixture();
  f.descriptor.packageDigest = 'a'.repeat(64);
  const namespaces = db.collection('extension_namespaces');
  const key = { license: f.scope.license };
  let original;
  await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, {
    executeEffect: async context => {
      original = context.operationId;
      throw Error('interrupted');
    },
  }), /interrupted/);
  const saved = await namespaces.findOne(key);
  let attempts = 0;
  const deps = { executeEffect: async context => {
    attempts++;
    assert.equal(context.operationId, original);
    return { applied: true };
  } };
  for (const packageDigest of ['b'.repeat(64), undefined]) {
    const replacement = { ...f.descriptor, packageDigest };
    await assert.rejects(recoverNamespace(db, f.scope, replacement, f.actor, deps),
      { code: 'extension_recovery_version_mismatch' });
    await assert.rejects(executeNamespace(db, f.scope, replacement, f.actor, f.input, deps),
      { code: 'extension_recovery_version_mismatch' });
    assert.equal(attempts, 0);
    assert.deepEqual(await namespaces.findOne(key), saved);
  }
  assert.equal(saved.pending.packageDigest, f.descriptor.packageDigest);
  await recoverNamespace(db, f.scope, f.descriptor, f.actor, deps);
  await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, deps);
  assert.equal(attempts, 1);
  const row = await namespaces.findOne(key);
  assert.equal(row.revision, 1);
  assert.equal(row.pending, undefined);
  assert.equal(row.data.records.length, 1);
});

test('upgrade does not renumber a pending effect or discard its receipts', async () => {
  const f = fixture();
  await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor, f.input,
    { executeEffect: async () => { throw Error('interrupted'); } }), /interrupted/);
  const row = await db.collection('extension_namespaces').findOne({ license: f.scope.license });
  await db.collection('extension_namespaces').updateOne({ _id: row._id }, { $unset: { localStockFenceVersion: '' } });
  const item = { _id: new ObjectId(), license: f.scope.license, branch_id: f.scope.branchId,
    available_quantity: 4, extension_stock_streams: { [row._id]: { sequence: 330 } } };
  await db.collection('items').insertOne(item);
  assert.equal(row.pending.packageDigest, undefined);
  f.descriptor.packageDigest = 'c'.repeat(64);
  await recoverNamespace(db, f.scope, f.descriptor, f.actor, {
    executeEffect: async context => { assert.equal(context.sequence, 1); return { applied: true }; } });
  assert.deepEqual(await db.collection('items').findOne({ _id: item._id }), item);
  assert.equal((await db.collection('extension_namespaces').findOne({ _id: row._id })).effectSequence, 1);
});

test('invalid imported fence refuses a new command without changing stock', async () => {
  const f = fixture();
  const token = require('node:crypto').createHash('sha256')
    .update(`${f.scope.license}:${f.scope.branchId}:${f.descriptor.id}`).digest('hex');
  const item = { _id: new ObjectId(), license: f.scope.license, branch_id: f.scope.branchId,
    available_quantity: 5, extension_stock_streams: { [token]: { sequence: 'bad' } } };
  await db.collection('items').insertOne(item);
  await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect), /extension_stock_receipt_invalid/);
  assert.deepEqual(await db.collection('items').findOne({ _id: item._id }), item);
  assert.equal((await db.collection('extension_namespaces').findOne({ _id: token })).pending, undefined);
});

test('repeated removal and restore retain state, effect receipts and other shops', async () => {
  const f = fixture();
  await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect);
  const original = await readNamespace(db, f.scope, f.descriptor, f.actor);
  const receiptsBefore = await db.collection('extension_command_receipts').countDocuments();
  const other = { ...f.scope, branchId: new ObjectId() };
  await setEnabled(db, other, f.descriptor, f.actor, true);
  for (let n = 0; n < 4; n++) {
    await setInstalled(db, f.scope, f.descriptor, f.actor, false);
    await setInstalled(db, f.scope, f.descriptor, f.actor, false);
    await assert.rejects(setEnabled(db, f.scope, f.descriptor, f.actor, true), /extension_removed/);
    await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor,
      { ...f.input, requestKey: 'fresh-command-removal', expectedRevision: 1 }, noEffect), /extension_disabled/);
    await setInstalled(db, f.scope, f.descriptor, f.actor, true);
    await setEnabled(db, f.scope, f.descriptor, f.actor, true);
    await setInstalled(db, f.scope, f.descriptor, f.actor, true);
    assert.deepEqual(await readNamespace(db, f.scope, f.descriptor, f.actor), original);
  }
  assert.equal(await db.collection('extension_command_receipts').countDocuments(), receiptsBefore);
  const sibling = await db.collection('extension_namespaces').findOne({ license: other.license, branch_id: other.branchId });
  assert.notEqual(sibling.lifecycle?.enabled, false);
  assert.equal((await readLifecycleAudit(db, f.scope, f.descriptor, f.actor)).filter(e => e.action === 'removed').length, 4);
});

test('payment starts during removal and finishes its command before the manager returns', async () => {
  const f = fixture();
  await setEnabled(db, f.scope, f.descriptor, f.actor, true);
  const payment = {
    license: f.scope.license, branch_id: f.scope.branchId,
    extensionId: f.descriptor.id, status: 'pending',
  };
  const checkout = { async executeEffect() {
    await db.collection('extension_payments').insertOne(payment);
    return { applied: true };
  } };
  const manager = { ...f.actor, async beforeWrite() {
    await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, checkout);
  } };
  await assert.rejects(setInstalled(db, f.scope, f.descriptor, manager, false),
    { status: 409, code: 'extension_lifecycle_conflict' });
  const current = await db.collection('extension_namespaces').findOne({ license: f.scope.license });
  assert.equal(current.revision, 1);
  assert.equal(current.pending, undefined);
  assert.equal(current.lifecycle?.installed, undefined);
  assert.equal(current.data.records.length, 1);
  assert.equal(await db.collection('extension_payments').countDocuments(payment), 1);
  assert.deepEqual(await readLifecycleAudit(db, f.scope, f.descriptor, f.actor), []);
  await assert.rejects(setInstalled(db, f.scope, f.descriptor, f.actor, false),
    { code: 'extension_payment_unresolved' });
  await db.collection('extension_payments').updateOne(payment, { $set: { status: 'paid' } });
  await setInstalled(db, f.scope, f.descriptor, f.actor, false);
  assert.deepEqual((await readLifecycleAudit(db, f.scope, f.descriptor, f.actor)).map(e => e.action), ['removed']);
});

test('removal refuses unresolved payments and unauthorized callers', async () => {
  const f = fixture();
  await db.collection('extension_payments').insertOne({ license: f.scope.license, branch_id: f.scope.branchId,
    extensionId: f.descriptor.id, status: 'pending' });
  await assert.rejects(setInstalled(db, f.scope, f.descriptor, f.actor, false), /extension_payment_unresolved/);
  await assert.rejects(setInstalled(db, f.scope, f.descriptor, { ...f.actor, permissions: ['read'] }, false), /extension_manage_required/);
  await db.collection('extension_payments').updateOne({ license: f.scope.license }, { $set: { status: 'paid' } });
  await setInstalled(db, f.scope, f.descriptor, f.actor, false);
  assert.equal((await db.collection('extension_payments').findOne({ license: f.scope.license })).status, 'paid');
});

test('lifecycle audit survives archive failure and retries without losing or duplicating a transition', async () => {
  const f = fixture();
  const broken = { collection(name) {
    if (name === 'extension_lifecycle_events') return { updateOne: async () => { throw Error('archive unavailable'); } };
    return db.collection(name);
  } };
  await assert.rejects(setEnabled(broken, f.scope, f.descriptor, f.actor, false), /archive unavailable/);
  const row = await db.collection('extension_namespaces').findOne({ license: f.scope.license });
  assert.equal(row.lifecycle.enabled, false);
  assert.equal(row.lifecycleAuditPending.generation, 1);
  await setEnabled(db, f.scope, f.descriptor, f.actor, false);
  await setEnabled(db, f.scope, f.descriptor, f.actor, true);
  const events = await readLifecycleAudit(db, f.scope, f.descriptor, f.actor);
  assert.deepEqual(events.map(e => [e.generation, e.action]), [[2, 'enabled'], [1, 'disabled']]);
  assert.equal(events[0].actorId, f.actor.userId);
  assert.equal(events[0].version, f.descriptor.version);
  assert.equal(events[0].changedAt instanceof Date, true);
  assert.equal((await readLifecycleAudit(db, f.scope, f.descriptor, f.actor, 2)).length, 1);
  assert.deepEqual(await readLifecycleAudit(db, { ...f.scope, branchId: new ObjectId() }, f.descriptor, f.actor), []);
  await assert.rejects(readLifecycleAudit(db, f.scope, f.descriptor, { permissions: ['read'] }), /extension_manage_required/);
  assert.equal((await db.collection('extension_namespaces').findOne({ _id: row._id })).lifecycleAuditPending, undefined);
});

test('lifecycle audit resumes after archive succeeds but outbox cleanup fails', async () => {
  const f = fixture();
  const broken = { collection(name) {
    const collection = db.collection(name);
    return new Proxy(collection, { get(target, property) {
      if (name === 'extension_namespaces' && property === 'updateOne') return async (filter, update, options) => {
        if (update.$unset?.lifecycleAuditPending !== undefined) throw Error('cleanup interrupted');
        return target.updateOne(filter, update, options);
      };
      const value = target[property];
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
  await assert.rejects(setEnabled(broken, f.scope, f.descriptor, f.actor, false), /cleanup interrupted/);
  await setEnabled(db, f.scope, f.descriptor, f.actor, true);
  assert.equal((await readLifecycleAudit(db, f.scope, f.descriptor, f.actor)).length, 2);
});

for (const [first, second] of [
  ['disabled', 'removed'], ['removed', 'restored'], ['restored', 'removed'], ['enabled', 'disabled'],
]) test('two managers overlap ' + first + ' and ' + second + ' without stale success', async () => {
  const f = fixture();
  const other = { ...f.actor, userId: String(new ObjectId()) };
  const transition = (action, actor) => ['removed', 'restored'].includes(action)
    ? setInstalled(db, f.scope, f.descriptor, actor, action === 'restored')
    : setEnabled(db, f.scope, f.descriptor, actor, action === 'enabled');
  await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect);
  const states = db.collection('extension_namespaces');
  const key = { license: f.scope.license, branch_id: f.scope.branchId };
  await transition(first, f.actor);
  const before = await states.findOne(key);
  let winner;
  await assert.rejects(transition(first, {
    ...f.actor,
    async beforeWrite() { winner = await transition(second, other); },
  }), { code: 'extension_lifecycle_conflict', status: 409 });
  const after = await states.findOne(key);
  assert.deepEqual(after.data, before.data);
  assert.equal(after.revision, before.revision);
  assert.equal(after.lifecycle.generation, winner.generation);
  assert.equal(after.lifecycle.actorId, other.userId);
  assert.equal(after.lifecycle.installed, second !== 'removed');
  assert.equal(after.lifecycle.enabled, false);
  const audit = await readLifecycleAudit(db, f.scope, f.descriptor, f.actor);
  assert.equal(audit.length, winner.generation);
  assert.equal(audit[0].action, second);
  assert.equal(audit[0].actorId, other.userId);
});

test('concurrent lifecycle requests cannot overwrite an unarchived event', async () => {
  const f = fixture();
  await Promise.allSettled(Array.from({ length: 12 }, () =>
    setEnabled(db, f.scope, f.descriptor, f.actor, false)));
  await setEnabled(db, f.scope, f.descriptor, f.actor, false);
  await Promise.allSettled(Array.from({ length: 12 }, () =>
    setEnabled(db, f.scope, f.descriptor, f.actor, true)));
  await setEnabled(db, f.scope, f.descriptor, f.actor, true);
  assert.deepEqual((await readLifecycleAudit(db, f.scope, f.descriptor, f.actor))
    .map(event => [event.generation, event.action]), [[2, 'enabled'], [1, 'disabled']]);
});

test('disable retains state, fences stale planners and allows repeated reinstall-style enable cycles', async () => {
  const f = fixture();
  let unblock, planning;
  const ready = new Promise(resolve => { planning = resolve; });
  const originalPlan = f.descriptor.plan;
  f.descriptor.plan = async input => {
    planning();
    await new Promise(resolve => { unblock = resolve; });
    return originalPlan(input);
  };
  let effects = 0;
  const pending = executeNamespace(db, f.scope, f.descriptor, f.actor, f.input,
    { executeEffect: async () => { effects++; return { applied: true }; } });
  await ready;
  await setEnabled(db, f.scope, f.descriptor, f.actor, false);
  await setEnabled(db, f.scope, f.descriptor, f.actor, true);
  unblock();
  await assert.rejects(pending, /extension_operation_in_progress/);
  assert.equal(effects, 0);
  f.descriptor.plan = originalPlan;
  await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect);
  const before = await readNamespace(db, f.scope, f.descriptor, f.actor);
  for (let cycle = 0; cycle < 5; cycle++) {
    await setEnabled(db, f.scope, f.descriptor, f.actor, false);
    await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor,
      { ...f.input, requestKey: `other-operation-${cycle}`, expectedRevision: 1 }, noEffect), /extension_disabled/);
    await setEnabled(db, f.scope, f.descriptor, f.actor, true);
    assert.deepEqual(await readNamespace(db, f.scope, f.descriptor, f.actor), before);
  }
  await assert.rejects(setEnabled(db, f.scope, f.descriptor, { ...f.actor, permissions: ['read'] }, false), /extension_manage_required/);
});

test('an accepted unresolved effect blocks disabling and another shop remains unaffected', async () => {
  const f = fixture();
  await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor, f.input,
    { executeEffect: async () => { throw Error('connection lost'); } }), /connection lost/);
  await assert.rejects(setEnabled(db, f.scope, f.descriptor, f.actor, false), /extension_operation_in_progress/);
  await assert.rejects(setInstalled(db, f.scope, f.descriptor, f.actor, false), /extension_operation_in_progress/);
  const other = { ...f.scope, branchId: new ObjectId() };
  await setEnabled(db, other, f.descriptor, f.actor, false);
  await recoverNamespace(db, f.scope, f.descriptor, f.actor, noEffect);
  assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).revision, 1);
  assert.equal((await readNamespace(db, other, f.descriptor, f.actor)).revision, 0);
});
test('receipt committed before unlock survives connection loss and retry releases the lane', async () => {
  const f = fixture();
  const faultyDb = {
    collection(name) {
      const collection = db.collection(name);
      return new Proxy(collection, {
        get(target, property) {
          if (name === 'extension_namespaces' && property === 'updateOne')
            return async (filter, update, options) => {
              if (update.$unset?.pending !== undefined)
                throw new Error('lost connection before unlock');
              return target.updateOne(filter, update, options);
            };
          const value = target[property];
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
  await assert.rejects(
    executeNamespace(faultyDb, f.scope, f.descriptor, f.actor, f.input, noEffect),
    /before unlock/
  );
  assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).busy, true);
  const states = db.collection('extension_namespaces');
  const key = { license: f.scope.license, branch_id: f.scope.branchId, extensionId: f.descriptor.id };
  const committed = await states.findOne(key);
  await states.updateOne(key, { $set: { 'data.records': [{ id: 'restored' }] } });
  await assert.rejects(recoverNamespace(db, f.scope, f.descriptor, f.actor, noEffect),
    { code: 'extension_recovery_required' });
  assert.deepEqual((await states.findOne(key)).pending, committed.pending);
  await states.replaceOne(key, committed);
  const result = await recoverNamespace(db, f.scope, f.descriptor, f.actor, noEffect);
  assert.equal(result.revision, 1);
  assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).busy, false);
});
test('interruption resumes persisted plan and blocks unrelated commands until recovery', async () => {
  const f = fixture();
  let calls = 0;
  await assert.rejects(
    executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, {
      executeEffect: async () => {
        calls++;
        throw new Error('connection lost');
      },
    }),
    /connection lost/
  );
  const pending = await readNamespace(db, f.scope, f.descriptor, f.actor);
  assert.equal(pending.busy, true);
  assert.equal(pending.revision, 0);
  assert.deepEqual(pending.state.records, []);
  await assert.rejects(
    executeNamespace(
      db,
      f.scope,
      f.descriptor,
      f.actor,
      { ...f.input, requestKey: 'request-operation-002' },
      noEffect
    ),
    { code: 'extension_operation_in_progress' }
  );
  const recovered = await recoverNamespace(db, f.scope, f.descriptor, f.actor, noEffect);
  assert.equal(recovered.revision, 1);
  assert.equal(calls, 1);
  const result = await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, {
    executeEffect: async () => {
      throw new Error('must not execute twice');
    },
  });
  assert.deepEqual(result, recovered);
  assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).state.records.length, 1);
});
test('deletion clears payload, retries return only references and never revive deleted state', async () => {
  const f = fixture();
  const saved = await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect);
  await executeNamespace(
    db,
    f.scope,
    f.descriptor,
    f.actor,
    { requestKey: 'request-operation-clear', expectedRevision: 1, command: { type: 'clear' } },
    noEffect
  );
  assert.deepEqual(
    await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect),
    saved
  );
  const current = await readNamespace(db, f.scope, f.descriptor, f.actor);
  assert.deepEqual(current.state.records, []);
  assert.equal(current.revision, 2);
  assert.ok(
    !JSON.stringify(await db.collection('extension_command_receipts').find().toArray()).includes(
      'Private unpaid item'
    )
  );
});
test('compensated refusal releases the lane without committing planned state', async () => {
  const f = fixture();
  const sequences = [];
  await assert.rejects(
    executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, {
      executeEffect: async (context) => {
        sequences.push(context.sequence);
        return { rejected: true };
      },
    }),
    { code: 'extension_effect_rejected' }
  );
  await assert.rejects(executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect), {
    code: 'extension_effect_rejected',
  });
  assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).revision, 0);
  assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).busy, false);
  await executeNamespace(
    db,
    f.scope,
    f.descriptor,
    f.actor,
    { ...f.input, requestKey: 'request-after-refusal-002' },
    {
      executeEffect: async (context) => {
        sequences.push(context.sequence);
        return { applied: true };
      },
    }
  );
  assert.deepEqual(sequences, [1, 2]);
});
test('permission, changed payload, stale revision and tenant isolation are enforced', async () => {
  const f = fixture();
  await assert.rejects(
    executeNamespace(
      db,
      f.scope,
      f.descriptor,
      { ...f.actor, permissions: ['read'] },
      f.input,
      noEffect
    ),
    { code: 'extension_command_forbidden' }
  );
  await executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, noEffect);
  await assert.rejects(
    executeNamespace(
      db,
      f.scope,
      f.descriptor,
      f.actor,
      { ...f.input, command: { type: 'add', description: 'Changed' } },
      noEffect
    ),
    { code: 'extension_request_conflict' }
  );
  await assert.rejects(
    executeNamespace(
      db,
      f.scope,
      f.descriptor,
      f.actor,
      { ...f.input, requestKey: 'request-operation-002' },
      noEffect
    ),
    { code: 'extension_revision_conflict' }
  );
  const other = await readNamespace(
    db,
    { ...f.scope, license: new ObjectId() },
    f.descriptor,
    f.actor
  );
  assert.deepEqual(other.state.records, []);
});

test('recovery retains the original trusted effect permissions rather than caller claims', async () => {
  for (const manage of [false, true]) {
    const f = fixture();
    f.actor.permissions = ['read', 'write', ...(manage ? ['manage'] : [])];
    f.input.command.permissions = ['manage'];
    await assert.rejects(
      executeNamespace(db, f.scope, f.descriptor, f.actor, f.input, {
        executeEffect: async (context) => {
          assert.equal(context.permissions.includes('manage'), manage);
          throw new Error('interrupted effect');
        },
      }),
      /interrupted effect/
    );
    await recoverNamespace(
      db,
      f.scope,
      f.descriptor,
      { userId: String(new ObjectId()), permissions: ['read', 'write', 'manage'] },
      {
        executeEffect: async (context) => {
          assert.equal(context.actorId, f.actor.userId);
          assert.equal(context.permissions.includes('manage'), manage);
          return { applied: true };
        },
      }
    );
    assert.equal((await readNamespace(db, f.scope, f.descriptor, f.actor)).busy, false);
  }
});
