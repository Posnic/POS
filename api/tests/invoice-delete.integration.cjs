'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Repository = require('../src/repositories/invoice.repository');

test('only a reviewed, standalone, unpaid and visible draft may be removed', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('invoice_delete');
  t.mock.method(Base, 'getDb', async () => db);
  t.mock.method(Base.prototype, 'initializeDB', async () => db);
  t.mock.method(Base.prototype, 'getCollection', async name => name === 'invoices' ? docs : db.collection(name));
  const branch_id = new ObjectId(), license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userName: 'test', invoiceSummary: true };
  const docs = db.collection('invoices');

  const repo = new Repository();
  const _id = new ObjectId(), updated_date = new Date();
  const draft = { _id, license, branch_id, status: 'draft', paid_amount: 0, updated_date };
  const scope = { ...ctx, reviewedAt: updated_date };
  const remove = async (options = scope) => (await repo.deleteInvoice(_id, options)).status;
  for (const fields of [
    { status: 'cancelled' }, { sale_id: new ObjectId() }, { source_quote_id: new ObjectId() },
    { updated_date: new Date(+updated_date + 1) }, { issue_pending: new ObjectId() },
    { pending_receipt: { _id: new ObjectId() } }, { payments: [{ amount: 1 }] }, { paid_amount: 1 },
    { branch_id: new ObjectId() }, { license: new ObjectId() },
  ]) {
    const doc = { ...draft, ...fields };
    await docs.replaceOne({}, doc, { upsert: true });
    assert.equal(await remove(), false);
    assert.deepEqual(await docs.findOne(), doc);
  }
  await docs.replaceOne({}, draft);
  assert.equal(await remove({ ...scope, invoiceVisibility: { hidden: false } }), false);
  for (const ref of [_id, String(_id)]) {
    const quotes = db.collection('quotes'), sales = db.collection('sales');
    const quote = await quotes.insertOne({ branch_id, license, invoice_id: ref });
    assert.equal(await remove(), false);
    await quotes.deleteOne({ _id: quote.insertedId });
    const sale = await sales.insertOne({ branch_id, license, source_invoice_id: ref });
    assert.equal(await remove(), false);
    assert.equal((await repo.reserveIssue(draft, scope)).existing._id.toString(), String(sale.insertedId));
    await sales.deleteOne({ _id: sale.insertedId });
  }
  const write = docs.deleteOne.bind(docs);
  t.mock.method(docs, 'deleteOne', async filter => {
    await docs.updateOne({}, { $set: { issue_pending: new ObjectId() } });
    return write(filter);
  }, { times: 1 });
  assert.equal(await remove(), false);
  assert.ok((await docs.findOne()).issue_pending);
  await docs.replaceOne({}, draft);
  const attempts = await Promise.all([remove(), remove()]);
  assert.equal(attempts.filter(Boolean).length, 1);
  assert.equal(await docs.countDocuments(), 0);
});
