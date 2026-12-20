'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const ItemRepository = require('../src/repositories/item.repository');
const { begin, pending } = require('../src/services/hold-reservation');

test('keyed holds recover inventory on standalone MongoDB', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('holds');
  // Bind only the disposable database, never the default connection.
  const repository = Object.create(ItemRepository.prototype);
  repository.collectionName = 'items';
  repository.getCollection = async name => db.collection(name);
  const items = db.collection('items');
  const commands = db.collection('sale_hold_commands');
  const scope = { license: new ObjectId(), branch_id: new ObjectId() };
  const context = { branchId: scope.branch_id, licenseId: scope.license, userId: new ObjectId() };
  const payload = { idempotencyKey: 'one' };
  const sale = { ...scope, submission_payload_hash: 'first',
    idempotency_key: require('../src/services/desktop-submission').identity(context, String(context.userId), payload) };
  const a = new ObjectId(), b = new ObjectId();
  const plan = new Map([[String(a), { quantity: 1 }], [String(b), { quantity: 2 }]]);
  const read = id => items.findOne({ _id: id });
  await items.insertMany([a, b].map(_id => ({
    _id, ...scope, available_quantity: 1, track_inventory: true,
  })));

  await t.test('a second item runs out after the first acknowledgement was lost', async () => {
    const original = await begin(db, sale, plan);
    await original.deduct(repository, 0);
    assert.equal(await pending(db, context, payload), true);
    assert.equal(await pending(db, { ...context, userId: new ObjectId() }, payload), false);
    assert.equal(await pending(db, { ...context, branchId: new ObjectId() }, payload), false);
    assert.equal((await read(a)).available_quantity, 0);
    await assert.rejects(begin(db, { ...sale, submission_payload_hash: 'changed' }, plan));
    await assert.rejects(begin(db, sale, new Map([[String(a), { quantity: 3 }]])));
    const retry = await begin(db, sale, plan);
    assert.equal((await retry.deduct(repository, 0)).available_quantity, 0);
    assert.equal(await retry.deduct(repository, 1), null);
    await retry.finish(true, 1);
    assert.equal(await pending(db, context, payload), false);
    await assert.rejects(original.finish(true, 1));
    assert.equal((await read(a)).available_quantity, 1);
    assert.equal((await read(b)).available_quantity, 1);
    assert.equal(await commands.countDocuments(), 0);
  });

  await t.test('one insert winner, original closing quantities and no duplicate deductions', async () => {
    await items.updateOne({ _id: b }, { $set: { available_quantity: 2 } });
    const first = await begin(db, sale, plan);
    const second = await begin(db, sale, plan);
    await Promise.allSettled([first.deduct(repository, 0), second.deduct(repository, 0)]);
    assert.equal((await read(a)).available_quantity, 0);
    await items.updateOne({ _id: a }, { $inc: { available_quantity: 5 } });
    assert.equal((await second.deduct(repository, 0)).available_quantity, 0);
    await second.deduct(repository, 1);
    assert.equal((await first.deduct(repository, 1)).available_quantity, 0);
    const claims = await Promise.allSettled([first.lock(), second.lock()]);
    assert.equal(claims.filter(r => r.status === 'fulfilled').length, 1);
    const winner = claims[0].status === 'fulfilled' ? first : second;
    await db.collection('sales').insertOne({ ...sale, _id: winner.saleId });
    await winner.finish(false);
    assert.equal(await pending(db, context, payload), true);
    await assert.rejects(begin(db, sale, plan));
    assert.equal(await commands.countDocuments(), 0);
    for (const id of [a, b]) assert.deepEqual((await read(id)).extension_stock_effects, {});
    assert.equal((await read(a)).available_quantity, 5);
    assert.equal((await read(b)).available_quantity, 0);
  });

  await t.test('missing proof or another branch cannot authorize a deduction', async () => {
    const single = new Map([[String(a), { quantity: 1 }]]);
    const request = { ...sale, idempotency_key: 'two' };
    const foreign = await begin(db, { ...request, branch_id: new ObjectId() }, single);
    assert.equal(await foreign.deduct(repository, 0), null);
    await foreign.finish(true, 0);
    const attempt = await begin(db, request, single);
    await attempt.deduct(repository, 0);
    await items.updateOne({ _id: a }, { $unset: { extension_stock_effects: '' } });
    const retry = await begin(db, request, single);
    await assert.rejects(retry.deduct(repository, 0));
    assert.equal((await read(a)).available_quantity, 4);
  });
});
