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
    const linked = await sales.findOne({ customer_id, branch_id: home, currencyCode: 'KWD' });
    await db.collection('transaction').insertOne({ customer_id, branch_id: home, license,
      sale_id: linked._id, pending: 100.001, currencyCode: 'USD', currencyDigits: 2 });
    assert.equal((await service.sendReminder(customer_id, { branchId: home, dryRun: true })).data.status,
      'skipped_unverified');
    const person = new ObjectId();
    const contact = { _id: person, license, name: 'Test', phone: 'synthetic' };
    await db.collection('customers').insertOne(contact);
    const ledger = db.collection('transaction');
    const row = { customer_id: person, license, branch_id: home, currencyCode: 'KWD', currencyDigits: 3 };
    await ledger.insertMany([{ ...row, pending: 1.001 },
      { ...row, pending: 12, currencyCode: 'USD', currencyDigits: 2 }]);
    await db.collection('credit_settings').insertOne({ license, branch_id: home,
      reminder_enabled: true, currency: 'USD', reminder_template: '{currency}{due}' });
    service._send = async () => { throw new Error('Messaging disabled in tests'); };
    const preview = () => service.sendReminder(person, { branchId: home, dryRun: true });
    const list = async () => (await service.outstanding(home)).data.find(c => c.customer_id.equals(person));
    const refused = await preview();
    console.log('mixed preview', refused, await list());
    assert.equal(refused.data.status, 'skipped_currency');
    assert.equal((await list()).due, null);
    assert.equal((await list()).canRemind, false);
    assert.equal((await service.runReminders(home, { dryRun: true })).data.sent, 0);
    assert.equal(await db.collection('reminder_sends').countDocuments(), 0);
    await ledger.updateOne({ customer_id: person, currencyCode: 'USD' }, { $unset: { currencyCode: 1 } });
    assert.equal((await preview()).data.status, 'skipped_currency');
    await ledger.updateOne({ customer_id: person, pending: 12 }, { $set: { pending: 0 } });
    assert.equal((await list()).due, 1.001);
    assert.equal((await preview()).data.status, 'dry_run');
    const log = await db.collection('reminder_sends').findOne({ customer_id: person });
    assert.equal(log.message, 'KWD 1.001');
    assert.equal(log.due, 1.001);
    console.log('PASS mixed and unknown balances withheld, KWD precision and original currency preserved');
  } finally {
    await client.close();
    await server.stop();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
