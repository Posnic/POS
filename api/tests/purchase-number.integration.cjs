'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { nextPurchaseNumber } = require('../src/services/purchase-number');
let mongo, client;
before(async () => {
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
});
after(async () => {
  await client?.close();
  await mongo?.stop();
});

test('parallel purchases allocate unique numbers and independent offline tills cannot reuse them', async () => {
  const branch = new ObjectId(),
    license = new ObjectId();
  const tills = [client.db('till_one'), client.db('till_two')];
  for (const [index, db] of tills.entries()) {
    await db.collection('branches').insertOne({ _id: branch, license });
    await db.collection('device_meta').insertOne({ _id: 'device_code', code: `D${index + 1}` });
    await db.collection('receivings').insertMany([
      { branch_id: branch, license, receiving_id: 'RID000014' },
      { branch_id: branch, license, receiving_id: 'RID000009' },
      { branch_id: branch, license: new ObjectId(), receiving_id: 'RID999999' },
      { branch_id: branch, license, receiving_id: 'RID000002-123ABC123ABC123ABC123456' },
    ]);
  }
  const numbers = await Promise.all(
    tills.flatMap((db) => Array.from({ length: 25 }, () => nextPurchaseNumber(db, branch, license)))
  );
  assert.equal(new Set(numbers).size, 50);
  for (const number of numbers) assert.match(number, /^RIDB1D[12]-0000(1[5-9]|[23][0-9])$/);
  // A restored database with no local counter must seed from the largest saved sequence.
  await tills[0]
    .collection('receivings')
    .insertMany(
      numbers.slice(0, 25).map((receiving_id) => ({ receiving_id, branch_id: branch, license }))
    );
  await tills[0].collection('counters').deleteMany({});
  assert.equal(await nextPurchaseNumber(tills[0], branch, license), 'RIDB1D1-000040');
});

test('unpaired installation keeps its own stable till tag before the gateway assigns a code', async () => {
  const db = client.db('unpaired'),
    branch = new ObjectId(),
    license = new ObjectId();
  const first = await nextPurchaseNumber(db, branch, license);
  const second = await nextPurchaseNumber(db, branch, license);
  assert.notEqual(first, second);
  assert.equal(first.slice(0, -6), second.slice(0, -6));
  assert.match(first, /000001$/);
  assert.match(second, /000002$/);
});


test('purchase numbering rejects operator objects before querying tenant data', async () => {
  const db = client.db('invalid_scope');
  await assert.rejects(nextPurchaseNumber(db, { $ne: null }, new ObjectId()));
  await assert.rejects(nextPurchaseNumber(db, new ObjectId(), { $ne: null }));
  assert.equal(await db.collection('counters').countDocuments(), 0);
});
