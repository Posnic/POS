'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const sync = require('../src/services/invoice-sync');

test('refresh mirrors only the reviewed invoice and its reciprocal, in-scope sale', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('invoice_refresh');
  t.mock.method(Base, 'getDb', async () => db);
  t.mock.method(Base.prototype, 'initializeDB', async () => db);
  t.mock.method(Base.prototype, 'getCollection', async name => db.collection(name));
  const branch_id = new ObjectId(), license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userName: 'test', invoiceSummary: true };
  const docs = db.collection('invoices');

  const sales = db.collection('sales');
  const _id = new ObjectId(), sale_id = new ObjectId();
  const invoice = { _id, sale_id, license, branch_id, updated_date: new Date(),
    total: 99.95, status: 'unpaid', paid_amount: 0, balance: 99.95 };
  const sale = { _id: sale_id, source_invoice_id: String(_id), license, branch_id,
    sale_process: 'Add', sales_id: 'S-12', sales_total: 100, payment_status: 'Partialy Paid',
    partial_balance: 30, payment_pending: 70 };
  await docs.insertOne(invoice);
  const run = async (doc = invoice) => (await sync.refreshInvoice(doc, ctx)).synced;
  assert.equal(await run(), false);
  for (const invalid of [
    { license: new ObjectId() }, { branch_id: new ObjectId() }, { source_invoice_id: new ObjectId() },
    { source_invoice_id: null }, { is_deleted: true }, { sale_process: 'Hold' },
    { payment_status: 'unknown' }, { payment_pending: null }, { payment_pending: 101 }, { sales_total: null },
  ]) {
    await sales.replaceOne({}, { ...sale, ...invalid }, { upsert: true });
    assert.equal(await run(), false);
  }
  await sales.replaceOne({}, sale);
  for (const invalid of [{ license: new ObjectId() }, { branch_id: new ObjectId() },
    { pending_receipt: { _id: new ObjectId() } }, { issue_pending: sale_id }, { status: 'draft' }]) {
    assert.equal(await run({ ...invoice, ...invalid }), false);
  }
  assert.deepEqual(await docs.findOne(), invoice);
  await docs.updateOne({}, { $set: { balance: 50 } });
  assert.equal(await run(), false);
  assert.equal((await docs.findOne()).balance, 50);
  await docs.replaceOne({}, invoice);
  assert.equal(await run(), true);
  const partial = await docs.findOne();
  assert.deepEqual([partial.status, partial.paid_amount, partial.balance, partial.sale_total, partial.sale_number],
    ['partial', 30, 70, 100, 'S-12']);
  assert.deepEqual(await sales.findOne(), sale);
  await sales.updateOne({}, { $set: { source_invoice_id: _id, payment_status: 'Paid', payment_pending: 0 } });
  assert.equal(await run(partial), true);
  assert.equal(await run(partial), false);
  const paid = await docs.findOne();
  assert.deepEqual([paid.status, paid.balance, paid.paid_amount], ['paid', 0, 100]);
  assert.ok(paid.updated_date > partial.updated_date);
  assert.equal(await db.collection('transaction').countDocuments(), 0);
});
