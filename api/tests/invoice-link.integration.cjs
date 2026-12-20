'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Repository = require('../src/repositories/invoice.repository');

test('invoice links race payments, revision updates and branch isolation', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('invoice_links');
  t.mock.method(Base, 'getDb', async () => db);
  t.mock.method(Base.prototype, 'initializeDB', async () => db);
  t.mock.method(Base.prototype, 'getCollection', async name => db.collection(name));
  const branch_id = new ObjectId(), license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userName: 'test', invoiceSummary: true };
  const repo = new Repository();
  const docs = db.collection('invoices');

  const storage = require('../src/utils/s3');
  const { publish } = require('../src/services/invoice-link');
  const uploaded = [], removed = [];
  t.mock.method(storage, 's3Config', () => ({ bucket: 'test' }));
  t.mock.method(storage, 'uploadObject', async ({ key }) => {
    uploaded.push(key);
    return { Location: 'https://example.test/' + key };
  });
  t.mock.method(storage, 'deleteObject', async key => removed.push(key));
  const pdf = Buffer.from('%PDF-1.4 synthetic').toString('base64');
  const run = async (snapshot, scope = ctx) => {
    const res = {
      code: 200,
      status(code) { this.code = code; return this; },
      json(body) { return { code: this.code, body }; },
    };
    return publish(repo, scope, snapshot, pdf, res);
  };
  const id = new ObjectId();
  const read = () => docs.findOne({ _id: id });
  await docs.insertOne({
    _id: id, branch_id, license, status: 'partial', total: 80, paid_amount: 30, balance: 50,
    invoice_id: 'INV-001', sale_id: new ObjectId(), updated_date: new Date(),
  });
  const before = await read();
  const raced = await Promise.all([run(before), run(before)]);
  assert.deepEqual(raced.map(x => x.code).sort(), [200, 409]);
  const first = await read();
  assert.equal(first.share.rev, 1);
  assert.equal(first.share.url, raced.find(x => x.code === 200).body.data.url);
  assert.notEqual(first.share.key, removed[0]);
  assert.equal(removed.length, 1);
  assert.equal((await run(first)).code, 200);
  const second = await read();
  assert.equal(second.share.rev, 2);
  assert.deepEqual(second.sent_date, first.sent_date);
  assert.ok(second.updated_date > first.updated_date);
  assert.equal((await run(second, { ...ctx, branchId: new ObjectId() })).code, 409);
  assert.equal((await run(second, { ...ctx, licenseId: new ObjectId() })).code, 409);
  await docs.updateOne({ _id: id }, { $set: { pending_receipt: { amount: 5 } } });
  assert.equal((await run(second)).code, 409);
  assert.equal((await run(await read())).code, 409);
  await docs.updateOne({ _id: id }, { $unset: { pending_receipt: '' }, $set: { paid_amount: 35, balance: 45 } });
  assert.equal((await run(second)).code, 409);
  assert.deepEqual((await read()).share, second.share);
  assert.deepEqual(uploaded.filter(key => !removed.includes(key)), [first.share.key, second.share.key]);
  // If the write committed but its response was lost, cleanup must not
  // delete the active document.
  const original = repo.recordShare.bind(repo);
  t.mock.method(repo, 'recordShare', async (...args) => {
    await original(...args);
    throw Error('simulated lost acknowledgement');
  });
  assert.equal((await run(await read())).code, 503);
  const latest = await read();
  assert.equal(latest.share.rev, 3);
  assert.ok(!removed.includes(latest.share.key));
  assert.equal(latest.balance, 45);
  assert.equal(latest.status, 'partial');
  assert.deepEqual(latest.sent_date, first.sent_date);
});
