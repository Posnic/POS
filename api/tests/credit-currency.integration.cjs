'use strict';

// Run standalone with node api/tests/credit-currency.integration.cjs
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Credit = require('../src/services/credit.service');

async function run() {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('credit_test');
    const license = new ObjectId(), customer_id = new ObjectId();
    const home = new ObjectId(), away = new ObjectId();
    Base.getDb = async () => db;
    Base.license = license;
    const service = new Credit();
    const check = (amount = 200) => service.checkCreditLimit(customer_id, amount, home);
    const held = async () => {
      const result = await check();
      assert.equal(result.allowed, false);
      assert.equal(result.code, 'CREDIT_CURRENCY_REVIEW');
      assert.equal(result.outstanding, undefined);
    };
    await db.collection('branches').insertMany([home, away].map(_id => ({ _id, license, currency: 'INR' })));
    await db.collection('customers').insertOne({ _id: customer_id, license, creditLimit: 500 });
    const sales = db.collection('sales');
    const base = { customer_id, license, branch_id: home, currencyCode: 'INR', currencyDigits: 2,
      payment_pending: 100, payment_status: 'Unpaid', sale_process: 'Add' };
    const remote = { _id: new ObjectId(), ...base, branch_id: away, payment_pending: 150, currencyCode: 'USD' };
    await sales.insertMany([{ ...base }, remote, { ...base, license: new ObjectId() },
      { ...base, customer_id: new ObjectId() }, { ...base, status: 'void' }]);
    await held();
    const key = { _id: remote._id };
    await sales.updateOne(key, { $unset: { currencyCode: 1 } });
    await held();
    await sales.updateOne(key, { $set: { currencyCode: 'INR', currencyDigits: 0 } });
    await held();
    await sales.updateOne(key, { $set: { currencyDigits: 2 } });
    await db.collection('transaction').insertOne({ license, customer_id, branch_id: away,
      sale_id: String(remote._id), pending: 150 });
    assert.equal((await check()).outstanding, 250);
    assert.equal((await check(250)).allowed, true);
    assert.equal((await check(250.01)).allowed, false);
    await sales.updateOne(key, { $set: { payment_status: 'Paid', payment_pending: 0 } });
    assert.equal((await check()).outstanding, 100);
    await db.collection('branches').updateOne({ _id: home }, { $set: { currency: 'KWD', currencyDigits: 3 } });
    await held();
    await sales.updateOne({ license, branch_id: home, customer_id, status: { $exists: false } },
      { $set: { currencyCode: 'KWD', currencyDigits: 3, payment_pending: 100.001 } });
    assert.equal((await check(400)).allowed, false);
    assert.equal((await check(399.999)).allowed, true);
    console.log('PASS credit currency, precision, tenant isolation, receipt and ledger reconciliation');
  } finally {
    await client.close();
    await server.stop();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
