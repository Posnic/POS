'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../../../src/models/base.model');
const CustomerRepository = require('../../../src/repositories/customer.repository');

test('receipt contact lookup preserves historical punctuation, tenant and deletion rules at scale', async () => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  const prior = BaseModel.license;
  try {
    const customers = client.db('receipt_contact').collection('customers');
    const license = new ObjectId();
    BaseModel.license = license;
    const buyer = new ObjectId();
    const digits = '447700900123';
    const canonical = '+' + digits;
    // Inject the isolated collection without starting the application connection.
    const repository = Object.create(CustomerRepository.prototype);
    let query;
    repository.getCollection = async () => ({
      dbName: customers.dbName,
      createIndex: (...args) => customers.createIndex(...args),
      findOne(filter, options) {
        query = customers.find(filter, options).limit(1);
        return customers.findOne(filter, options);
      },
    });
    const check = () => repository.hasOtherReceiptRecipient(digits, buyer);
    await assert.rejects(repository.hasOtherReceiptRecipient('07700', buyer));
    await customers.insertMany([
      { _id: buyer, license, phone: canonical },
      { license, phone: canonical, is_deleted: true },
      { license: new ObjectId(), phone: canonical },
      { license, phone: canonical + '4' },
      { license, phone: digits },
    ]);
    const large = process.env.POSNIC_CONTACT_BENCH === '1';
    for (let batch = 0; batch < (large ? 20 : 1); batch++) {
      await customers.insertMany(Array.from({ length: 5000 }, (_, i) => ({
        license, name: 'Synthetic buyer ' + i, is_deleted: false,
        phone: (i % 10 ? '+44' : '+44 ') + (7000000000 + 5000 * batch + i),
        notes: 'x'.repeat(160),
      })));
    }
    async function measure(label, lookup) {
      const times = [];
      for (let i = 0; i < (large ? 21 : 2); i++) {
        const start = performance.now();
        assert.equal(await lookup(), false);
        times.push(performance.now() - start);
      }
      const cold = times.shift();
      times.sort((a, b) => a - b);
      console.log(label, 'first ms', cold.toFixed(2), 'median ms', times[Math.floor(times.length / 2)].toFixed(2),
        'p95 ms', times[Math.ceil(times.length * 0.95) - 1].toFixed(2));
    }
    if (large) {
      const legacy = new RegExp('^[ ()-]*\\+[ ()-]*' + digits.split('').join('[ ()-]*') + '[ ()-]*$');
      await measure('previous', async () => !!(await customers.findOne({
        license, phone: legacy, _id: { $ne: buyer }, is_deleted: { $ne: true },
      })));
    }
    await measure('bounded', check);
    const { executionStats: stats } = await query.explain('executionStats');
    console.log('documents', stats.totalDocsExamined, 'keys', stats.totalKeysExamined);
    assert.ok(stats.totalDocsExamined < 20);
    assert.ok(stats.totalKeysExamined < (large ? 11000 : 650));
    const other = new ObjectId();
    await customers.insertOne({ _id: other, branch_id: new ObjectId(), license, phone: canonical });
    assert.equal(await check(), true);
    for (let i = 0; i <= canonical.length; i++) {
      for (const punctuation of [' ', '(', ')', '-', ' ( - ) ']) {
        const phone = canonical.slice(0, i) + punctuation + canonical.slice(i);
        await customers.updateOne({ _id: other }, { $set: { phone } });
        assert.equal(await check(), true, 'separator position ' + i);
      }
    }
    await customers.updateOne({ _id: other }, { $set: { phone: '+44 (7700) 900-123' } });
    assert.equal(await check(), true);
    await customers.updateOne({ _id: other }, { $set: { is_deleted: true } });
    assert.equal(await check(), false);
  } finally {
    BaseModel.license = prior;
    await client.close();
    await mongo.stop();
  }
});
