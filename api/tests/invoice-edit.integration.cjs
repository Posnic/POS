'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Repository = require('../src/repositories/invoice.repository');

test('calendar days, branch midnight and competing invoice editors', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => { await client.close(); await mongo.stop(); });
  const db = client.db('invoice_edit');
  t.mock.method(Base, 'getDb', async () => db);
  t.mock.method(Base.prototype, 'initializeDB', async () => db);
  t.mock.method(Base.prototype, 'getCollection', async name => db.collection(name));
  const branch_id = new ObjectId(), license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userName: 'test', invoiceSummary: true };
  const repo = new Repository();
  const docs = db.collection('invoices');
  const branch = { _id: branch_id, license, time_zone: 'America/Los_Angeles', invoice_due_days: 0 };
  await db.collection('branches').insertOne(branch);
  const due_date = new Date('2028-03-12');
  const owed = { branch_id, license, status: 'unpaid', total: 80, balance: 80, due_date };
  const now = new Date('2028-03-13T06:59:59.999Z');
  assert.equal(Repository.isOverdue(owed, new Date('2028-03-12T23:00:00Z')), false);
  await docs.insertOne(owed);
  const clock = t.mock.method(Date, 'now', () => now.getTime());
  for (const expected of [false,true]) {
    const summary = await repo.summary(ctx);
    assert.equal(summary.data.overdue_total, expected ? 80 : 0);
    assert.equal((await repo.listInvoices({status:'overdue'},ctx)).data.length, Number(expected));
    assert.equal((await repo.getInvoice(String(owed._id),ctx)).data.is_overdue,expected);
    now.setTime(now.getTime()+1);
  }
  clock.mock.restore();
  const items = [{item_id:new ObjectId(),item_name:'Tea',qty:2,unit_price:40}];
  const created = await repo.upsertInvoice({items,notes:'Original',due_date:'2028-02-29'},'',ctx);
  assert.equal(created.status,true,created.message);
  const id = created.data.id;
  const read = async () => (await repo.getInvoice(id,ctx)).data;
  const original = await read();
  const patch = {reviewedAt:original.updated_date.toISOString(),due_date:'2028-03-12',reference:'PO-10',terms:'Net 10',notes:'Door 2'};
  for (const invalid of ['2027-02-29','2028-04-31','2028-03-01T00:00:00Z','bad'])
    assert.equal((await repo.editDetails(id,{...patch,due_date:invalid},ctx)).status,false);
  assert.equal((await repo.editDetails(id,patch,{...ctx,branchId:new ObjectId()})).status,false);
  const results = await Promise.all(['A','B'].map(notes=>repo.editDetails(id,{...patch,notes},ctx)));
  assert.equal(results.filter(r=>r.status).length,1);
  const saved = await read();
  assert.deepEqual(saved.items,original.items);
  assert.equal(saved.total,80);
  assert.equal(saved.due_date.toISOString().slice(0,10),'2028-03-12');
  assert.equal((await repo.upsertInvoice({items,reviewedAt:patch.reviewedAt},id,ctx)).status,false);
  assert.equal((await repo.editDetails(id,patch,ctx)).status,false);
  assert.equal((await repo.editDetails(id,{...patch,notes:saved.notes},ctx)).status,true);
  assert.deepEqual(await read(),saved);
  for(const update of [{issue_pending:new ObjectId()},{issue_pending:null,status:'unpaid',sale_id:new ObjectId()}]){
    await docs.updateOne({_id:saved._id},{$set:update});
    assert.equal((await repo.editDetails(id,{...patch,reviewedAt:saved.updated_date.toISOString()},ctx)).status,false);
  }
});
