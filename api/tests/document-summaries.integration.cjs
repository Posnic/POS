'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const express = require('express');
const { reconcile } = require('../src/services/document-summaries');
const root = process.env.POSNIC_GATEWAY_ROOT;
const name = 'document_summaries';
const branch = new ObjectId(),
  license = new ObjectId();
const quote = (i) => ({
  _id: new ObjectId(),
  branch_id: branch,
  license,
  quote_id: 'Q-' + i,
  total: 42,
  status: 'open',
  created_date: new Date(),
  share: { key: 'private' },
  customer: 'private',
  items: [{ product: 'private' }],
});
async function fixture(t) {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  return client;
}
async function sweep(db, kind) {
  let after = '';
  do {
    after = await reconcile(db, kind, after, 3);
  } while (after);
}

test('bounded reconciliation preserves scope, masks commands and finds hard deletes', async (t) => {
  const db = (await fixture(t)).db('local');
  const source = db.collection('quotes'),
    rows = db.collection(name);
  const docs = Array.from({ length: 10 }, (_, i) => quote(i));
  await source.insertMany([
    ...docs,
    { ...quote(11), demo_pack: 'x' },
    { ...quote(12), quote_id: 'QUO-DEMO-2' },
    { ...quote(13), license: null },
    { ...quote(14), branch_id: null },
  ]);
  await Promise.all([sweep(db, 'quotes'), sweep(db, 'quotes')]);
  assert.equal(await rows.countDocuments(), 10);
  const before = await rows.find().sort({ _id: 1 }).toArray();
  assert.doesNotMatch(JSON.stringify(before), /private/);
  await sweep(db, 'quotes');
  assert.deepEqual(await rows.find().sort({ _id: 1 }).toArray(), before);
  await source.deleteMany({ _id: { $in: docs.slice(1, 7).map((x) => x._id) } });
  await source.updateOne({ _id: docs[8]._id }, { $set: { sale_pending: { token: 'private' } } });
  await source.insertMany([quote(15), quote(16)]);
  await sweep(db, 'quotes');
  assert.equal(
    await rows.countDocuments({ deleted: true, number: { $exists: false }, revision: 2 }),
    6
  );
  assert.equal(await rows.countDocuments({ status: 'open' }), 5);
  assert.equal(await rows.countDocuments({ status: 'processing', revision: 2 }), 1);
  assert.doesNotMatch(JSON.stringify(await rows.find().toArray()), /private/);
});

test(
  'issuer to cloud and second till with offline changes, replay, scope and tombstones',
  { skip: !root },
  async (t) => {
    const api = await fixture(t);
    const { MongoClient: AgentClient } = require(
      require.resolve('mongodb', { paths: [path.join(root, 'apps/sync-agent')] })
    );
    const client = await AgentClient.connect('mongodb://' + api.options.hosts[0].toString());
    const { pushCollection, pullCollection, callGateway, pendingCount } = require(
      path.join(root, 'apps/sync-agent/src/sync')
    );
    const { SyncState } = require(path.join(root, 'apps/sync-agent/src/state'));
    const { createSyncRouter } = require(path.join(root, 'apps/sync-gateway/src/routes/sync'));
    const cloud = api.db('cloud'),
      a = api.db('a'),
      b = api.db('b');
    const other = new ObjectId();
    await cloud.collection('branches').insertMany([
      { _id: branch, license },
      { _id: other, license },
    ]);
    const app = express();
    app.use(express.json({ limit: '25mb' })); // Match the Gateway for full 500-row batches.
    app.use((req, res, next) => {
      const id = req.get('authorization')?.slice(7);
      if (!['a', 'b', 'other'].includes(id)) return res.sendStatus(401);
      req.device = {
        tenantDb: 'cloud',
        deviceId: id,
        branches: [String(id === 'other' ? other : branch)],
      };
      next();
    });
    app.use('/v1/sync', createSyncRouter(client));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(async () => {
      await client.close();
      server.close();
    });
    const cfg = (id) => ({
      gatewayUrl: 'http://127.0.0.1:' + server.address().port,
      deviceToken: id,
    });
    const args = (id) => [client.db(id), new SyncState(client.db(id)), cfg(id), name];
    const remote = b.collection(name);
    const doc = quote(1);
    await a.collection('quotes').insertOne(doc);
    await sweep(a, 'quotes');
    const original = await a.collection(name).findOne();
    assert.equal(await pendingCount(...args('a').slice(0, 2), [name]), 1);
    // Drop the acknowledgement after a successful HTTP write.
    const lost = args('a');
    lost[2].gatewayFetch = async (...request) => {
      const response = await fetch(...request);
      assert.equal(response.status, 200);
      await response.json();
      throw Error('reply lost');
    };
    await assert.rejects(pushCollection(...lost), /reply lost/);
    assert.equal(await cloud.collection(name).countDocuments(), 1);
    assert.equal(await pushCollection(...args('a')), 1);
    assert.equal(await pushCollection(...args('a')), 0);
    assert.equal(await pullCollection(...args('b')), 1);
    assert.equal(await pullCollection(...args('other')), 0);
    assert.equal(await pushCollection(...args('b')), 0);
    assert.equal(await pullCollection(...args('a')), 0);
    assert.equal((await remote.findOne()).total, 42);
    const send = (id, row) =>
      callGateway(cfg(id), '/v1/sync/push', { collection: name, docs: [row] });
    // Use the agent driver's BSON values for the real transport.
    const wire = await client.db('a').collection(name).findOne();
    await assert.rejects(send('other', wire), /403/);
    await assert.rejects(send('b', { ...wire, total: 9, revision: 3 }), /409/);
    await assert.rejects(send('a', { ...wire, branch_id: null }), /403/);
    await assert.rejects(send('a', { ...wire, license: wire.branch_id }), /403/);
    await a.collection('quotes').updateOne({}, { $set: { total: 65, updated_date: new Date(1) } });
    await sweep(a, 'quotes');
    assert.equal(await pushCollection(...args('a')), 1);
    assert.equal((await remote.findOne()).total, 42);
    await pullCollection(...args('b'));
    assert.equal((await remote.findOne()).total, 65);
    // A second edit during acknowledgement must remain publishable.
    await a.collection('quotes').updateOne({}, { $set: { total: 66 } });
    await sweep(a, 'quotes');
    const racing = args('a');
    racing[2].gatewayFetch = async (...request) => {
      const response = await fetch(...request);
      await a.collection('quotes').updateOne({}, { $set: { total: 67 } });
      await sweep(a, 'quotes');
      return response;
    };
    await pushCollection(...racing);
    assert.equal(await pendingCount(...args('a').slice(0, 2), [name]), 1);
    await pushCollection(...args('a'));
    await pullCollection(...args('b'));
    assert.equal((await remote.findOne()).total, 67);
    await a.collection('quotes').deleteOne({});
    await sweep(a, 'quotes');
    await pushCollection(...args('a'));
    await send('a', wire);
    await pullCollection(...args('b'));
    assert.equal((await remote.findOne()).deleted, true);
    assert.equal(await remote.countDocuments({ number: { $exists: true } }), 0);
    const invoice = {
      ...quote(2),
      invoice_id: 'I-1',
      status: 'partial',
      pending_receipt: { request_id: 'private' },
    };
    await cloud.collection('invoices').insertOne(invoice);
    await sweep(cloud, 'invoices');
    for (const id of ['a', 'b']) {
      await pullCollection(...args(id));
      await sweep(api.db(id), 'invoices');
      const row = await api.db(id).collection(name).findOne({ number: 'I-1' });
      assert.equal(row.status, 'processing');
      assert.doesNotMatch(JSON.stringify(row), /private|pending_receipt|request_id/);
      assert.equal(await pushCollection(...args(id)), 0);
    }
    await cloud
      .collection('invoices')
      .updateOne({}, { $unset: { pending_receipt: 1 }, $set: { status: 'paid' } });
    await sweep(cloud, 'invoices');
    await pullCollection(...args('b'));
    assert.equal((await remote.findOne({ number: 'I-1' })).status, 'paid');
    await cloud.collection('invoices').deleteOne({});
    await sweep(cloud, 'invoices');
    await pullCollection(...args('b'));
    assert.equal(await remote.countDocuments({ deleted: true }), 2);
    assert.equal(await remote.countDocuments({ _id: original._id }), 1);
    const batch = Array.from({ length: 512 }, (_, i) => quote(i + 20));
    await a.collection('quotes').insertMany(batch);
    const start = Date.now();
    const cursor = await reconcile(a, 'quotes');
    assert.ok(cursor);
    await reconcile(a, 'quotes', cursor);
    assert.equal(await pushCollection(...args('a')), 512);
    assert.equal(await pullCollection(...args('b')), 512);
    assert.equal(await pullCollection(...args('b')), 0);
    assert.equal(await remote.countDocuments({ deleted: { $ne: true } }), 512);
    console.log('512 summaries from source through HTTP, paged pull and replay ms', Date.now() - start);
    const reader = require('../src/services/document-summaries').reader;
    const scope = { branchId: branch, licenseId: license };
    const quotes = await reader(b, 'quotes', scope);
    const invoices = await reader(b, 'invoices', scope);
    assert.equal((await quotes.list({ page: 999 })).meta.page, 43);
    assert.equal((await quotes.list({ page: 1, search: 'Q-531' })).rows.length, 1);
    assert.equal((await invoices.list({ page: 1 })).rows.length, 0);
    assert.equal(await quotes.available(), true);
    assert.equal(await invoices.available(), false);
    assert.equal(await quotes.list({ page: 1, status: 'unpaid' }), null);
    const BaseModel = require('../src/models/base.model');
    t.mock.method(BaseModel.prototype, 'initializeDB', async () => a);
    t.mock.method(BaseModel.prototype, 'getCollection', async function (target) {
      return a.collection(target || this.collectionName);
    });
    const origin = batch[0];
    await a.collection('quotes').updateOne({ _id: origin._id }, { $set: {
      items: [{ item_id: new ObjectId(), item_name: 'Tea', qty: 2, unit_price: 21 }],
      subtotal: 42, updated_date: new Date(),
    } });
    const issueDraft = () => require('../src/controllers/invoices.controller').fromQuote({
      params: { quoteId: String(origin._id) },
      user: { license, branch_id: branch, access: { sale: { write: true } } },
    }, { status() { return this; }, json(body) { return body; } });
    const draft = await issueDraft();
    assert.equal(draft.type, 'success', draft.message);
    assert.equal((await issueDraft()).data.id, draft.data.id);
    await reconcile(a, 'quotes');
    await reconcile(a, 'invoices');
    const quoteId = 'quotes:' + origin._id;
    const invoiceId = 'invoices:' + draft.data.id;
    assert.equal((await quotes.get(quoteId)).status, 'open');
    assert.equal(await invoices.get(invoiceId), null);
    await pushCollection(...args('a'));
    await pullCollection(...args('b'));
    assert.equal((await quotes.get(quoteId)).status, 'invoiced');
    assert.equal(await quotes.get(invoiceId), null);
    assert.equal((await invoices.get(invoiceId)).status, 'draft');
    assert.equal((await invoices.get(invoiceId)).total, 42);
    assert.equal(await a.collection('invoices').countDocuments(), 1);
    assert.equal(await a.collection('sales').countDocuments(), 0);
    console.log('PASS one real draft on issuer, disconnected peer unchanged, read-only quote and invoice after reconnect');
    for (const collection of ['invoices', 'quotes', 'sales', 'stocklogs', 'transactions'])
      assert.equal(await b.collection(collection).countDocuments(), 0);
  }
);
