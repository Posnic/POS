'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../src/models/base.model');
const Quote = require('../src/repositories/quote.repository');
const Invoice = require('../src/repositories/invoice.repository');

test('two registers issuing separate drafts on one API never share a number', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('numbering');
  t.mock.method(BaseModel.prototype, 'initializeDB', async () => db);
  t.mock.method(BaseModel.prototype, 'getCollection', async (name) => db.collection(name));
  const license = new ObjectId();
  const branch_id = new ObjectId();
  const ctx = { licenseId: license, branchId: branch_id };
  const items = [{ item_id: String(new ObjectId()), item_name: 'Bread', qty: 1, unit_price: 10 }];
  await db.collection('branches').insertOne({
    _id: branch_id,
    license,
    invoice_prefix: 'BILL-',
    quote_default_bank_details: 'Synthetic shop only',
  });
  await db
    .collection('counters')
    .createIndex(
      { kind: 1, branch_key: 1, license_key: 1 },
      { unique: true, name: 'one_counter_per_scope' }
    );
  for (const [kind, Repo, method, prefix] of [
    ['quote', Quote, 'upsertQuote', 'QUO-'],
    ['invoice', Invoice, 'upsertInvoice', 'BILL-'],
  ])
    await t.test(kind, async (subtest) => {
      const collection = db.collection(kind + 's');
      const field = kind + '_id';
      const legacy = kind === 'quote' ? 'QUO-' : 'INV-';
      await collection.insertMany(
        ['000003', '000008', '000008', 'invalid'].map((n) => ({
          license,
          branch_id,
          [field]: legacy + n,
        }))
      );
      const save = async (scope = ctx) => {
        const result = await new Repo()[method]({ items }, '', scope);
        assert.equal(result.status, true, result.message);
        return result.data[field];
      };
      const batch = await Promise.all(Array.from({ length: 16 }, () => save()));
      const distinct = new Set(batch);
      subtest.diagnostic('16 simultaneous saves, distinct numbers ' + distinct.size);
      assert.equal(distinct.size, 16);
      assert.ok(distinct.has(prefix + '000009'));
      assert.ok(distinct.has(prefix + '000024'));
      assert.equal(await collection.countDocuments({ [field]: legacy + '000008' }), 2);
      await collection.deleteOne({ [field]: prefix + '000024' });
      assert.equal(await save(), prefix + '000025');
      assert.equal(await save({ ...ctx, branchId: new ObjectId() }), legacy + '000001');
      assert.equal(await collection.countDocuments({ branch_id, license }), 20);
      // Legacy restores can bring back a document at the next candidate.
      await collection.insertMany(
        [26, 41].map((n) => ({ license, branch_id, [field]: prefix + String(n).padStart(6, '0') }))
      );
      assert.equal(await save(), prefix + '000042');
      const otherLicense = new ObjectId();
      assert.equal(await save({ ...ctx, licenseId: otherLicense }), legacy + '000001');
      const independent = await collection.findOne({ license: otherLicense });
      assert.ok(!independent.bank_details);
      if (kind === 'invoice') {
        await db
          .collection('branches')
          .updateOne({ _id: branch_id }, { $set: { invoice_prefix: 'FY26-' } });
        assert.equal(await save(), 'FY26-000043');
      }
      const persisted = await collection.find({ branch_id, license }).toArray();
      const issued = persisted.filter((r) => r.items).map((r) => r[field]);
      assert.equal(new Set(issued).size, issued.length);
      // A crash between reservation and insertion must leave a gap, not
      // allow the next caller to reuse a potentially disclosed reference.
      const { nextDocumentNumber } = require('../src/services/document-number');
      const abandoned = await nextDocumentNumber(
        db.collection('counters'),
        collection,
        { license, branch_id },
        field,
        prefix
      );
      const resumed = await save();
      assert.equal(Number(resumed.slice(-6)), Number(abandoned.slice(-6)) + 1);
      subtest.diagnostic(
        'existing duplicates retained, deletion, restore, scope and abandoned number checked'
      );
    });
  for (const name of ['sales', 'transaction', 'stocklogs', 'items'])
    assert.equal(await db.collection(name).countDocuments(), 0);
});
