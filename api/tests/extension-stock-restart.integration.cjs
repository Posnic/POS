'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const outbox = require('../src/sync/outbox');

// Run in a separate Node process so an abrupt exit loses all host memory.
// The parent owns the disposable mongod and supplies only synthetic identifiers.
async function runWriter() {
  const { MongoClient } = require('mongodb');
  const { applyStockEffect } = require('./src/services/extension-stock-effects');
  const sync = require('./src/sync/outbox');
  const [uri, input, phase] = process.argv.slice(1);
  const { scope, effect } = JSON.parse(input);
  const client = await MongoClient.connect(uri);
  if (client.db().databaseName !== 'stock_restart') throw Error('unexpected database');
  if (phase === 'interrupt') sync.enqueueInventory = () => process.exit(73);
  const result = await applyStockEffect(client.db(), scope, effect);
  if (!result.applied) throw Error('stock refused');
  if (phase === 'lost-reply') process.exit(74);
  await client.close();
}

test('stock survives process exits and stale acknowledgements cannot clear a newer revision', async t => {
  assert.ok(process.env.MONGOMS_SYSTEM_BINARY);
  const mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  const previous = process.env.SYNC_OUTBOX_ENABLED;
  process.env.SYNC_OUTBOX_ENABLED = 'true';
  t.after(async () => {
    if (previous === undefined) delete process.env.SYNC_OUTBOX_ENABLED;
    else process.env.SYNC_OUTBOX_ENABLED = previous;
    await mongoose.disconnect();
    await mongo.stop();
  });
  const uri = () => mongo.getUri('stock_restart');
  const license = new ObjectId(), branchId = new ObjectId(), item = new ObjectId();
  const scope = { license, branchId };
  const debit = {
    itemId: String(item), operationId: 'operation-forward-001', deltaMilli: -1000,
    stream: { id: 'posnic.example', sequence: 1 },
  };
  const reverse = {
    ...debit, deltaMilli: 1000, reverseOf: debit.operationId, operationId: debit.operationId + ':reverse',
  };
  function write(effect, phase, expected) {
    const child = spawnSync(process.execPath, [
      '-e', '(' + runWriter.toString() + ')().catch(e => { console.error(e); process.exit(1); })',
      uri(), JSON.stringify({ scope, effect }), phase,
    ], { cwd: require('node:path').resolve(__dirname, '..'), encoding: 'utf8', timeout: 20000 });
    assert.ifError(child.error);
    assert.equal(child.status, expected, child.stderr);
  }
  const collection = name => mongoose.connection.db.collection(name);
  const stock = () => collection('items').findOne({ _id: item });
  const marker = () => collection(outbox.COLLECTION).findOne({ documentId: item });
  async function restart() {
    await mongoose.disconnect();
    await mongo.stop({ doCleanup: false });
    await mongo.start();
    await mongoose.connect(uri());
  }
  await mongoose.connect(uri());
  await collection('items').insertOne({
    _id: item, license, branch_id: branchId, item_status: 'regular',
    track_inventory: true, available_quantity: 10,
  });
  write(debit, 'interrupt', 73);
  assert.equal((await stock()).available_quantity, 9, 'before restarting MongoDB');
  await restart();
  const changed = await stock();
  assert.equal(changed.available_quantity, 9);
  assert.ok(changed.updated_date instanceof Date);
  assert.equal(await marker(), null);
  write(debit, 'lost-reply', 74);
  await restart();
  const old = await marker();
  assert.equal(old.revision, 1);
  assert.deepEqual(await stock(), changed);
  write(reverse, 'lost-reply', 74);
  await restart();
  const restored = await stock();
  assert.equal(restored.available_quantity, 10);
  const newer = await marker();
  assert.deepEqual(newer._id, old._id);
  assert.equal(newer.revision, 2);
  assert.equal(await outbox.resolve([old._id]), 0, 'an ID alone cannot acknowledge changing state');
  assert.equal(await outbox.resolve([old]), 0);
  assert.equal(await outbox.resolve([{ ...newer, revision: { $gte: 1 } }]), 0);
  assert.equal(await outbox.resolve([{ _id: newer._id }]), 0);
  assert.equal(await outbox.enqueue({
    collection: 'sales', documentId: new ObjectId(), reason: outbox.REASONS.SALE,
  }), true);
  const sale = await collection(outbox.COLLECTION).findOne({ collection: 'sales' });
  assert.equal(await outbox.resolve([sale._id, old]), 1);
  assert.equal(await collection(outbox.COLLECTION).findOne({ _id: sale._id }), null);
  assert.deepEqual(await marker(), newer);
  write(reverse, 'retry', 0);
  assert.deepEqual(await stock(), restored);
  assert.equal(await outbox.resolve([newer]), 0);
  const current = await marker();
  assert.equal(current.revision, 3);
  assert.equal((await outbox.pending()).count, 1);
  assert.equal(await outbox.resolve([current]), 1);
  assert.equal(await outbox.resolve([current]), 0);
  await restart();
  assert.equal(await marker(), null);
  assert.deepEqual(await stock(), restored);
});
