'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BackupManager = require('../src/backup-manager');
const { runStockBatch } = require('../api/src/services/extension-stock-journal');
const { applyStockEffect } = require('../api/src/services/extension-stock-effects');

let mongo, client;
before(async () => {
  mongo = await MongoMemoryServer.create({ binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY } });
  client = await MongoClient.connect(mongo.getUri());
});
after(async () => {
  await client?.close();
  await mongo?.stop();
});

const localOnly = ['extension_desktop_grants', 'extension_transport_grants', 'extension_checkout_origins',
  'extension_device_assignments', 'extension_till_inventory', 'extension_till_status',
  'extension_till_choices', 'extension_release_pins'];
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-restore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = client.db('source_' + new ObjectId());
  const target = client.db('target_' + new ObjectId());
  function manager(db, server = mongo) {
    const m = new BackupManager({ userDataPath: root, dbName: db.databaseName, getMongoUri: () => server.getUri() });
    m.grantBackupPath(root);
    m.saveConfig({ path: root });
    return m;
  }
  const scope = { license: new ObjectId(), branchId: new ObjectId(), actorId: new ObjectId() };
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: 'example.orders' };
  const grant = { packageDigest: 'a'.repeat(64), revision: 4, permissions: ['orders.read'] };
  const installation = { ...key, packageDigest: grant.packageDigest, version: '1.0.0', enabled: true,
    accessRevision: 4, accessConsent: grant, pendingAccessConsent: grant, accessHistory: [grant],
    quarantinedDigests: ['b'.repeat(64)] };
  await source.collection('branches').insertOne({ _id: scope.branchId, license: scope.license });
  await source.collection('extension_installations').insertOne(installation);
  const sale = { ...key, _id: new ObjectId(), valueMinor: 1999, taxMinor: 129, currency: 'USD' };
  await source.collection('sales').insertOne(sale);
  return { source, target, manager, installation, sale, scope, key };
}

test('interrupted extension restore resumes without replacing data or restoring live grants', async t => {
  const { source, target, manager, installation, sale, key } = await fixture(t);
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const first = manager(target);
  const publish = first._publishStage.bind(first);
  let interrupted = false;
  first._publishStage = async (db, stage, replace) => {
    await publish(db, stage, replace);
    if (stage.target === 'sales') {
      interrupted = true;
      throw Error('Lost acknowledgement after sales became visible');
    }
  };
  const result = await first.restoreBackup(saved.path, { dropExisting: true });
  assert.equal(result.success, false);
  assert.equal(interrupted, true);
  assert.equal(JSON.parse(fs.readFileSync(first.restorePlan, 'utf8')).replace, false);
  assert.deepEqual(await target.collection('sales').findOne(), sale);
  const restarted = manager(target);
  let cleared = 0;
  await restarted.recoverPublication(() => { cleared++; });
  assert.equal(await restarted.recoverPublication(() => { cleared++; }), undefined);
  assert.equal(cleared, 1);
  assert.equal(fs.existsSync(first.restorePlan), false);
  assert.deepEqual(await target.collection('sales').find({}).toArray(), [sale]);
  const restored = await target.collection('extension_installations').findOne(key);
  assert.equal(restored.enabled, false);
  assert.equal(restored.accessConsent, undefined);
  assert.equal(restored.pendingAccessConsent, undefined);
  assert.deepEqual(restored.accessHistory, installation.accessHistory);
  assert.deepEqual(await source.collection('extension_installations').findOne(key), installation);
});

test('separate restore preserves a lost stock acknowledgement, payment evidence and exact sales', async t => {
  const { source, target, manager, installation, sale, scope, key } = await fixture(t);
  const item = { _id: new ObjectId(), license: key.license, branch_id: key.branch_id,
    track_inventory: true, item_status: 'regular', available_quantity: 4 };
  await source.collection('items').insertOne(item);
  const command = { extensionId: key.extensionId, operationId: 'basket-restore-0001',
    lines: [{ itemId: String(item._id), quantityMilli: 1000 }] };
  await assert.rejects(runStockBatch(source, scope, command, {
    async applyEffect(...args) {
      await applyStockEffect(...args);
      throw Error('lost stock acknowledgement');
    },
  }), /lost stock acknowledgement/);
  const payment = { ...key, _id: 'synthetic-payment', valueMinor: 1999, saleId: sale._id,
    status: 'submitting', provider: { name: 'dojo' } };
  await source.collection('extension_payments').insertOne(payment);
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const subsequent = { ...command, operationId: 'basket-restore-0002' };
  await runStockBatch(source, scope, command);
  await runStockBatch(source, scope, subsequent);
  const result = await manager(target).restoreBackup(saved.path, { dropExisting: true });
  assert.equal(result.success, true, result.error);
  assert.deepEqual(await target.collection('sales').find().toArray(), [sale]);
  assert.deepEqual(await target.collection('extension_payments').find().toArray(), [payment]);
  const quantity = async db => (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  assert.equal(await quantity(target), 3);
  for (const event of [command, command, subsequent, command, subsequent])
    assert.equal((await runStockBatch(target, scope, event)).status, 'committed');
  assert.equal(await quantity(target), 2);
  assert.equal(await quantity(source), 2);
  assert.equal(await target.collection('extension_stock_commands').countDocuments(), 2);
  assert.deepEqual(await source.collection('extension_installations').findOne(key), installation);
  const restored = await target.collection('extension_installations').findOne(key);
  assert.deepEqual(restored.accessHistory, installation.accessHistory);
  assert.deepEqual(restored.quarantinedDigests, installation.quarantinedDigests);
  assert.equal(restored.enabled, false);
  assert.equal(restored.accessConsent, undefined);
  assert.equal(restored.pendingAccessConsent, undefined);
});

test('restore and restart expose unfinished stock work without granting access or replaying it', async t => {
  const { source, target, manager, installation, sale, scope, key } = await fixture(t);
  const namespace = require('../api/src/services/extension-namespace');
  const recovery = require('../api/src/services/extension-recovery');
  const access = require('../api/src/services/extension-access');
  const actor = { userId: String(scope.actorId), permissions: ['read', 'write', 'manage'] };
  const descriptor = {
    id: key.extensionId, version: installation.version, packageDigest: installation.packageDigest,
    initialState: { version: 1, records: [] }, commands: { add: ['write'] },
    plan: async ({ command, operationId }) => ({
      state: { version: 1, records: [command.description] },
      effects: [{ kind: 'stock.debit', reference: operationId }],
      result: { recordId: operationId },
    }),
  };
  const input = { requestKey: 'restore-lost-stock-ack', expectedRevision: 0,
    command: { type: 'add', description: 'Private synthetic order' } };
  const item = { _id: new ObjectId(), license: key.license, branch_id: key.branch_id,
    track_inventory: true, item_status: 'regular', available_quantity: 5 };
  await source.collection('items').insertOne(item);
  const debit = (db, { operationId, sequence }) => applyStockEffect(db, scope, {
    itemId: String(item._id), operationId, deltaMilli: -1000, stream: { id: descriptor.id, sequence },
  });
  await assert.rejects(namespace.executeNamespace(source, scope, descriptor, actor, input, {
    async executeEffect(context) {
      await debit(source, context);
      throw Error('lost stock acknowledgement');
    },
  }), /lost stock acknowledgement/);
  await source.collection('extension_installations').insertOne({
    ...key, extensionId: 'example.idle', enabled: true, version: '1.0.0',
  });
  const original = await source.collection('extension_namespaces').findOne(key);
  assert.equal(original.pending.phase, 'planned');
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);

  // Only restart the independent, disposable destination. Keep the source online.
  const server = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  t.after(() => server.stop());
  const restore = manager(target, server);
  const write = restore._writeRestore.bind(restore);
  restore._writeRestore = async (db, ...args) => {
    assert.equal(db.collection('extension_namespaces').writeConcern.j, true);
    return write(db, ...args);
  };
  const result = await restore.restoreBackup(saved.path, { dropExisting: true });
  assert.equal(result.success, true, result.error);
  const dbPath = server.instanceInfo.dbPath;
  assert.equal(await server.stop({ doCleanup: false }), true);
  await server.start();
  assert.equal(server.instanceInfo.dbPath, dbPath);
  const reopened = await MongoClient.connect(server.getUri());
  try {
    const db = reopened.db(target.databaseName);
    const quantity = async () => (await db.collection('items').findOne({ _id: item._id })).available_quantity;
    assert.equal(await quantity(), 4);
    assert.deepEqual(await db.collection('sales').find().toArray(), [sale]);
    assert.deepEqual(await db.collection('extension_namespaces').findOne(key), original);
    const restored = await db.collection('extension_installations').findOne(key);
    assert.equal(restored.enabled, false);
    assert.equal(restored.accessConsent, undefined);
    const guarded = access.guardedExecutor({ executeEffect: assert.fail }, db, {
      scope, descriptor: { ...descriptor, accessPolicy: { commands: { add: ['stock.write'] } } },
    });
    await assert.rejects(namespace.recoverNamespace(db, scope, descriptor, actor, guarded),
      { code: 'extension_access_revoked' });
    await assert.rejects(recovery.recover(db, scope, actor.userId, { id: descriptor.id, action: 'previous' }),
      { code: 'extension_recovery_unavailable' });
    assert.deepEqual(await recovery.list(db, { ...scope, branchId: new ObjectId() }), []);
    assert.deepEqual(await recovery.list(db, scope, actor.userId), [{
      id: descriptor.id, version: descriptor.version, enabled: false, busy: true,
      requiredPackage: { version: descriptor.version, packageDigest: descriptor.packageDigest, mismatch: false },
    }]);
    assert.deepEqual(await db.collection('extension_namespaces').findOne(key), original);
    assert.equal(await quantity(), 4);
    assert.equal(await db.collection('extension_command_receipts').countDocuments(), 0);
  } finally {
    await reopened.close();
  }
});

for (const interruptedBeforeInsert of [false, true])
test('restored final receipt releases only its own approved package without dispatching again, before insert=' +
  interruptedBeforeInsert, async t => {
  const { source, target, manager, scope, key, sale } = await fixture(t);
  const { id, publicKey, zip } = require('./helpers/extension-github-fixture.cjs');
  const { stageExtensionArchive } = require('../api/src/services/extension-installation');
  const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
  const queue = require('../api/src/services/extension-install-queue');
  const review = require('../api/src/services/extension-release-review');
  const access = require('../api/src/services/extension-access');
  const { executeNamespace } = require('../api/src/services/extension-namespace');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-receipt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const version = '1.0.0';
  const { sha256, packageDigest } = await stageExtensionArchive(await zip(version), { root, publicKey });
  const approval = { id, version, sha256, packageDigest, execution: 'trusted-node-v1', status: 'approved' };
  t.mock.method(review, 'approvals', () => [approval]);
  const verified = loadVerifiedDirectory(path.join(root, id, 'versions', version), publicKey);
  const descriptor = { ...verified.descriptor, packageDigest, readContext: undefined, finalize: undefined,
    plan: async () => ({ state: { count: 1 }, effects: [], result: { saved: true } }) };
  const actor = { userId: String(scope.actorId), permissions: ['read', 'manage'] };
  const input = { requestKey: 'lost-after-final-receipt', expectedRevision: 0, command: { type: 'read' } };
  await source.collection('extension_installations').updateOne(key, { $set: { packageDigest } });
  const interrupted = { collection(name, options) {
    const col = source.collection(name, options);
    const update = col.updateOne.bind(col);
    col.updateOne = async (filter, change, opts) => {
      if (interruptedBeforeInsert && name === 'extension_command_receipts')
        throw Error('interrupted before receipt');
      if (change.$unset?.pending !== undefined) throw Error('interrupted after receipt');
      return update(filter, change, opts);
    };
    return col;
  } };
  await assert.rejects(executeNamespace(interrupted, scope, descriptor, actor, input, {}),
    interruptedBeforeInsert ? /interrupted before receipt/ : /interrupted after receipt/);
  // Exercise an older indexed receipt as well as a new, not-yet-indexed one.
  if (!interruptedBeforeInsert)
    await source.collection('extension_namespaces').updateOne(key, { $unset: { 'pending.receipt': '' } });
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const restored = await manager(target).restoreBackup(saved.path);
  assert.equal(restored.success, true, restored.error);
  queue.queue({ root, publicKey, id, version, scope });
  const activate = () => queue.apply({ root, publicKey, db: target });
  const states = target.collection('extension_namespaces');
  const before = await states.findOne(key);
  assert.equal(before.pending.phase, 'applied');
  await assert.rejects(activate(), { code: 'extension_access_approval_required' });
  await access.save(target, scope, descriptor, actor, {
    packageDigest, expectedRevision: 4, permissions: ['orders.read'],
    policyDigest: require('../src/extension-access-policy').digest(descriptor.accessPolicy),
  }, { pending: true, archiveReview: { sha256, status: 'approved' } });
  const receipts = target.collection('extension_command_receipts');
  const stored = await receipts.findOne({ _id: before.pending.operationId });
  const blocked = { code: 'extension_activation_operation_pending' };
  // A restored decision and receipt cannot vouch for different business records.
  await states.updateOne(key, { $set: { 'data.count': 91 } });
  await assert.rejects(activate(), blocked);
  assert.equal((await states.findOne(key)).data.count, 91);
  assert.deepEqual((await states.findOne(key)).pending, before.pending);
  assert.deepEqual(await receipts.findOne({ _id: before.pending.operationId }), stored);
  await states.replaceOne(key, before);
  if (interruptedBeforeInsert) {
    assert.equal(stored, null);
    assert.ok(before.pending.receipt, 'terminal decision was not saved alongside the new state');
    await states.updateOne(key, { $unset: { 'pending.receipt': '' } });
    await assert.rejects(activate(), blocked);
    await states.updateOne(key, { $set: {
      'pending.receipt': { ...before.pending.receipt, result: { saved: false, revision: 1 } },
    } });
    await assert.rejects(activate(), blocked);
    assert.equal(await receipts.countDocuments(), 0);
    await states.replaceOne(key, before);
  }
  const receipt = stored || { _id: before.pending.operationId, ...before.pending.receipt };
  for (const change of [{ namespaceId: 'other' }, { digest: 'wrong' }, { status: 'rejected' },
    { result: { ...receipt.result, revision: 2 } }, { result: { ...receipt.result, saved: false } }]) {
    await receipts.replaceOne({ _id: receipt._id }, { ...receipt, ...change }, { upsert: true });
    await assert.rejects(activate(), blocked);
    assert.deepEqual(await states.findOne(key), before);
  }
  if (interruptedBeforeInsert) await receipts.deleteOne({ _id: receipt._id });
  else await receipts.replaceOne({ _id: receipt._id }, receipt);
  for (const change of [{ phase: 'planned' }, { packageDigest: 'f'.repeat(64) },
    { command: { type: 'read', changed: true } }]) {
    await states.updateOne(key, { $set: { pending: { ...before.pending, ...change } } });
    await assert.rejects(activate(), blocked);
  }
  await states.replaceOne(key, before);
  approval.status = 'blocked';
  await assert.rejects(activate(), { code: 'extension_release_withdrawn' });
  approval.status = 'approved';
  const payments = target.collection('extension_payments');
  await payments.insertOne({ ...key, _id: 'pending-checkout', status: 'submitting' });
  await assert.rejects(activate(), blocked);
  await payments.updateOne({ _id: 'pending-checkout' }, { $set: { status: 'cancelled' } });
  assert.deepEqual(await states.findOne(key), before);
  assert.equal(await receipts.countDocuments(), interruptedBeforeInsert ? 0 : 1);
  assert.equal(queue.read(root).packageDigest, packageDigest);
  assert.equal((await target.collection('extension_installations').findOne(key)).enabled, false);
  // Older indexed backups have neither digest. Preserve their original checks.
  if (!interruptedBeforeInsert)
    await states.updateOne(key, { $unset: {
      'pending.originalStateDigest': '', 'pending.committedStateDigest': '',
    } });
  assert.equal((await activate()).packageDigest, packageDigest);
  assert.equal(queue.read(root), null);
  const expected = { ...before };
  delete expected.pending;
  assert.deepEqual(await states.findOne(key), expected);
  assert.deepEqual(await receipts.find().toArray(), [receipt]);
  assert.deepEqual(await target.collection('sales').find().toArray(), [sale]);
  assert.equal((await target.collection('extension_installations').findOne(key)).enabled, true);
  descriptor.plan = () => assert.fail('replanned a completed request');
  assert.deepEqual(await executeNamespace(target, scope, descriptor, actor, input, {}), receipt.result);
});

test('restoring an unbound deduction preserves its evidence but requires reconciliation', async t => {
  const { source, target, manager, scope } = await fixture(t);
  const item = { _id: new ObjectId(), license: scope.license, branch_id: scope.branchId,
    available_quantity: 8, _syncMeta: { src: 'remote', stock: {
      pending: true, unbound: true, cleanStart: true, sequence: 1, total: -2000,
      base: 10000, acknowledged: 0, mark: null, trail: [require('node:crypto').randomUUID()],
    } } };
  await source.collection('items').insertOne(item);
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const result = await manager(target).restoreBackup(saved.path, { dropExisting: true });
  assert.equal(result.success, true, result.error);
  assert.deepEqual(await source.collection('items').findOne({}), item);
  const restored = await target.collection('items').findOne({});
  assert.deepEqual(restored, { ...item, _syncMeta: { ...item._syncMeta,
    stock: { ...item._syncMeta.stock, cleanStart: false } } });
});

test('device grants and private delivery state stay out of new backups', async t => {
  const { source, manager } = await fixture(t);
  for (const name of localOnly) await source.collection(name).insertOne({ fixture: true });
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const manifest = JSON.parse(fs.readFileSync(path.join(saved.path, 'manifest.json')));
  for (const name of localOnly) {
    assert.ok(!manifest.collections.some(c => c.name === name), name);
    assert.ok(!fs.existsSync(path.join(saved.path, name + '.json.gz')), name);
  }
});

test('an older copy cannot overwrite a later sale or a pending extension operation', async t => {
  const { source, target, manager, sale, key } = await fixture(t);
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const later = { ...sale, _id: new ObjectId(), valueMinor: 2450 };
  await target.collection('sales').insertOne(later);
  const pending = { ...key, pending: { operationId: 'pending-restore-0001' } };
  await target.collection('extension_namespaces').insertOne(pending);
  for (const dropExisting of [true, false]) {
    const result = await manager(target).restoreBackup(saved.path, { dropExisting });
    assert.equal(result.success, false);
    assert.match(result.error, /separate empty/i);
    assert.deepEqual(await target.collection('sales').find().toArray(), [later]);
    assert.deepEqual(await target.collection('extension_namespaces').findOne(key), pending);
    assert.equal(await target.collection('extension_installations').countDocuments(), 0);
  }
});

test('an older export containing device authority restores only the historical records', async t => {
  const { source, target, manager, key } = await fixture(t);
  for (const name of localOnly) await source.collection(name).insertOne({ fixture: true });
  const legacy = manager(source);
  legacy._includedCollection = c => c.type === 'collection';
  const saved = await legacy.runBackup();
  assert.equal(saved.success, true, saved.error);
  for (const name of localOnly) assert.ok(fs.existsSync(path.join(saved.path, name + '.json.gz')));
  const result = await manager(target).restoreBackup(saved.path);
  assert.equal(result.success, true, result.error);
  for (const name of localOnly) assert.equal(await target.collection(name).countDocuments(), 0);
  assert.equal((await target.collection('extension_installations').findOne(key)).enabled, false);
});

for (const direction of ['incoming', 'existing', 'neither']) {
  test('restore with extension records on ' + direction + ' side', async t => {
    const { source, target, manager, sale, key } = await fixture(t);
    if (direction !== 'incoming') await source.collection('extension_installations').drop();
    const saved = await manager(source).runBackup();
    assert.equal(saved.success, true, saved.error);
    const name = direction === 'existing' ? 'extension_stock_commands' : 'sales';
    const row = { ...key, _id: new ObjectId(), valueMinor: 3050 };
    await target.collection(name).insertOne(row);
    const result = await manager(target).restoreBackup(saved.path, { dropExisting: true });
    if (direction === 'neither') {
      assert.equal(result.success, true, result.error);
      assert.deepEqual(await target.collection('sales').find().toArray(), [sale]);
    } else {
      assert.equal(result.success, false);
      assert.match(result.error, /separate empty/i);
      assert.deepEqual(await target.collection(name).find().toArray(), [row]);
      assert.equal(await target.collection('branches').countDocuments(), 0);
    }
  });
}

test('a concurrent sale change prevents acknowledgement of an inconsistent extension backup', async t => {
  const { source, manager, sale } = await fixture(t);
  const backup = manager(source);
  const check = backup._checkCopySource.bind(backup);
  backup._checkCopySource = async (db, collections) => {
    await source.collection('sales').updateOne({ _id: sale._id }, { $inc: { valueMinor: 1 } });
    await check(db, collections);
  };
  const result = await backup.runBackup();
  assert.equal(result.success, false);
  assert.match(result.error, /changed during the backup/i);
  assert.equal((await source.collection('sales').findOne()).valueMinor, 2000);
});

test('an empty destination keeps its unique indexes even with replace selected', async t => {
  const { source, target, manager } = await fixture(t);
  const saved = await manager(source).runBackup();
  assert.equal(saved.success, true, saved.error);
  const index = await target.collection('sales').createIndex({ reference: 1 }, { unique: true });
  const result = await manager(target).restoreBackup(saved.path, { dropExisting: true });
  assert.equal(result.success, true, result.error);
  assert.equal(await target.collection('sales').indexExists(index), true);
});
