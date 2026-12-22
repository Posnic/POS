'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');

test('credit reports merge local debits and visible receipts once before filtering and pagination', async () => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  try {
    const db = client.db('credit_report');
    const license = new ObjectId(), branch = new ObjectId(), buyer = new ObjectId();
    const Base = require('../src/models/base.model');
    Base.database = db;
    Base.mongoClient = client;
    Base.license = license;
    const service = new (require('../src/services/credit.service'))();
    const repository = new (require('../src/repositories/customer.repository'))();
    const receipt = {
      branch_id: branch, license, customer_id: buyer, customer_name: 'A',
      sale_process: 'Add', payment_status: 'Unpaid', partial_check: 'true',
      sales_total: 12, partial_balance: 0, payment_pending: 12,
    };
    const local = new ObjectId(), remote = new ObjectId();
    await db.collection('customers').insertOne({ _id: buyer, branch_id: branch, license, name: 'A', creditLimit: 40 });
    await db.collection('sales').insertMany([
      { ...receipt, _id: local }, { ...receipt, _id: remote, customer_name: 'B' },
      { ...receipt, sale_process: 'Hold' }, { ...receipt, sale_process: 'KOT' },
      { ...receipt, payment_status: 'Paid' }, { ...receipt, is_deleted: true },
      { ...receipt, license: new ObjectId() }, { ...receipt, branch_id: new ObjectId() },
    ]);
    const row = { license, branch_id: branch, customer_id: buyer, customer_name: 'Old name' };
    await db.collection('transaction').insertMany([
      { ...row, type: 'out', amount: 4, pending: 12, sale_id: String(local) },
      { ...row, type: 'in', amount: 14, pending: 0 },
      { ...row, type: 'in', amount: 0, pending: 0, sale_id: remote },
      { ...row, type: 'out', amount: 0, pending: 75, branch_id: new ObjectId() },
    ]);
    const report = options => repository.getCustomerOutstandingReport({ branchIds: [String(branch)], ...options });
    const check = async (due, readOnly) => {
      const result = await report({ customerId: String(buyer) });
      assert.equal(result.data.total, 1);
      const account = result.data.list[0];
      assert.equal(account.id, String(buyer));
      assert.equal(account.due, due);
      assert.equal(account.wallet, 10);
      assert.equal(account.receipt_only_due || 0, readOnly);
      assert.equal((await service.checkCreditLimit(buyer, 17, branch)).allowed, due + 17 <= 40);
    };
    await check(24, 12);
    assert.equal((await service.outstanding(branch, { minDue: 24 })).data.length, 0);
    await db.collection('sales').updateOne({ _id: remote }, { $set: { is_deleted: true } });
    await check(12, 0);
    await db.collection('sales').updateOne({ _id: remote }, { $set: { is_deleted: false } });
    await db.collection('transaction').insertOne({ ...row, type: 'out', amount: 0, pending: 12, sale_id: remote });
    await check(24, 0);
    await db.collection('transaction').updateOne({ sale_id: remote, type: 'out' }, { $set: { pending: 0 } });
    await check(12, 0);
    const others = Array.from({ length: 200 }, (_, i) => ({
      ...receipt, customer_id: new ObjectId(), payment_pending: 100 + i, sales_total: 100 + i,
    }));
    await db.collection('sales').insertMany(others);
    const start = performance.now();
    const last = await report({ page: 21, limit: 10 });
    assert.equal(last.data.total, 201);
    assert.equal(last.data.list.length, 1);
    assert.equal(last.data.list[0].id, String(buyer));
    console.log('PASS 201 customers, page 21 and count ms', Math.round(performance.now() - start));
    await check(12, 0);
    assert.equal(await db.collection('transaction').countDocuments(), 5);
    assert.equal(await db.collection('reminder_sends').countDocuments(), 0);
  } finally {
    await client.close();
    await mongo.stop();
  }
});
