'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { applyStockEffect } = require('../src/services/extension-stock-effects');
let mongo, client, db;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('extension_effects');
});
after(async () => {
  await client?.close();
  await mongo?.stop();
});
async function fixture(quantity = 3) {
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const item = {
    _id: new ObjectId(),
    license: scope.license,
    branch_id: scope.branchId,
    branch_access: [{ branch_id: scope.branchId }],
    track_inventory: true,
    item_status: 'regular',
    available_quantity: quantity,
  };
  await db.collection('items').insertOne(item);
  const effect = {
    itemId: String(item._id),
    operationId: 'stock-operation-0001',
    deltaMilli: -1000,
  };
  const read = () => db.collection('items').findOne({ _id: item._id });
  return { scope, item, effect, read };
}
test('competing retries and lost acknowledgement deduct exactly once on standalone Mongo', async () => {
  const f = await fixture();
  const results = await Promise.all(
    Array.from({ length: 20 }, () => applyStockEffect(db, f.scope, f.effect))
  );
  assert.ok(results.every((r) => r.applied));
  assert.equal((await f.read()).available_quantity, 2);
  const secondClient = await MongoClient.connect(mongo.getUri());
  try {
    await applyStockEffect(secondClient.db('extension_effects'), f.scope, f.effect);
  } finally {
    await secondClient.close();
  }
  assert.equal((await f.read()).available_quantity, 2);
});
test('refused effect remains refused after restock; different operation may succeed', async () => {
  const f = await fixture(0);
  assert.equal((await applyStockEffect(db, f.scope, f.effect)).applied, false);
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { available_quantity: 3 } });
  assert.equal((await applyStockEffect(db, f.scope, f.effect)).applied, false);
  assert.equal(
    (await applyStockEffect(db, f.scope, { ...f.effect, operationId: 'stock-operation-0002' }))
      .applied,
    true
  );
  assert.equal((await f.read()).available_quantity, 2);
});
test('changed retry payload, wrong scope and shared stock fail closed', async () => {
  const f = await fixture();
  await applyStockEffect(db, f.scope, f.effect);
  await assert.rejects(applyStockEffect(db, f.scope, { ...f.effect, deltaMilli: -2000 }), {
    code: 'stock_operation_conflict',
  });
  await assert.rejects(applyStockEffect(db, { ...f.scope, license: new ObjectId() }, f.effect), {
    code: 'stock_effect_unavailable',
  });
  const g = await fixture();
  await db
    .collection('items')
    .updateOne({ _id: g.item._id }, { $push: { branch_access: { branch_id: new ObjectId() } } });
  await assert.rejects(applyStockEffect(db, g.scope, g.effect), {
    code: 'stock_effect_unavailable',
  });
  assert.equal((await g.read()).available_quantity, 3);
});
test('fractional units and compensating operation restore exactly once', async () => {
  const f = await fixture(0.3);
  await applyStockEffect(db, f.scope, { ...f.effect, deltaMilli: -100 });
  assert.equal((await f.read()).available_quantity, 0.2);
  const reverse = { ...f.effect, operationId: 'stock-operation-0001:reverse', deltaMilli: 100 };
  await applyStockEffect(db, f.scope, reverse);
  await applyStockEffect(db, f.scope, reverse);
  assert.equal((await f.read()).available_quantity, 0.3);
});

test('stock progress advances once per accepted effect and never for a refusal', async () => {
  const prior = process.env.POSNIC_EXTENSION_STOCK_V1;
  process.env.POSNIC_EXTENSION_STOCK_V1 = '1';
  try {
    const f = await fixture(1);
    const stock = { sequence: 4, total: 250, acknowledged: 4, base: 750 };
    await db.collection('items').updateOne({ _id: f.item._id }, { $set: { '_syncMeta.stock': stock } });
    await Promise.all([1, 2, 3].map(() => applyStockEffect(db, f.scope, f.effect)));
    const refused = { ...f.effect, operationId: 'stock-operation-0002' };
    assert.equal((await applyStockEffect(db, f.scope, refused)).applied, false);
    const row = await f.read();
    assert.equal(row.available_quantity, 0);
    const { trail, ...progress } = row._syncMeta.stock;
    assert.deepEqual(progress, { ...stock, total: -750, sequence: 5, pending: true });
    assert.equal(trail.length, 1);
    assert.match(trail[0], /^[0-9a-f-]{36}$/);
    const restock = { ...f.effect, deltaMilli: 1 };
    for (let i = 0; i < 70; i++) {
      await applyStockEffect(db, f.scope, { ...restock, operationId: 'synthetic-restock-' + i });
    }
    const latest = (await f.read())._syncMeta.stock;
    assert.equal(latest.sequence, 75);
    assert.equal(latest.total, -680);
    assert.equal(latest.trail.length, 64);
    assert.equal(new Set(latest.trail).size, 64);
    assert.equal(latest.trail.includes(trail[0]), false);
  } finally {
    if (prior === undefined) delete process.env.POSNIC_EXTENSION_STOCK_V1;
    else process.env.POSNIC_EXTENSION_STOCK_V1 = prior;
  }
});
