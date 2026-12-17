'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ObjectId } = require('mongodb');
const { listDemoPacks } = require('../utils/demoData');

test('switching, clearing and restoring every bundled trade in one shop', async (t) => {
  const binary = path.resolve(__dirname, '../../mongodb/bin/mongod.exe');
  const mongo = await MongoMemoryServer.create({
    binary: fs.existsSync(binary) ? { systemBinary: binary } : {},
  });
  process.env.MONGODB_URI = mongo.getUri('demo_lifecycle');
  const Base = require('../src/models/base.model');
  t.after(async () => {
    await Base.closeConnection();
    await mongo.stop();
  });
  t.mock.method(require('../src/services/demo-dataset'), 'loadDatasetPack', async () => null);
  const Install = require('../src/services/install.service');
  const Items = require('../src/services/item.service');
  const installer = new Install();
  const items = new Items();
  const db = await Base.getDb();
  const branchId = new ObjectId();
  const licenseId = new ObjectId();
  const context = { branchId, licenseId, user: { name: 'Owner', _id: new ObjectId() } };
  await db.collection('branches').insertOne({
    _id: branchId, license: licenseId, branch_name: 'Test shop', country: 'India', business_type: 'textile',
  });
  const merchantItem = new ObjectId();
  await db.collection('items').insertOne({
    _id: merchantItem, branch_access: [{ branch_id: branchId }], license: licenseId, name: 'Shop product',
  });
  const receipt = await db.collection('sales').insertOne({
    sales_id: 'INV-42', branch_id: branchId, license: licenseId, items: [{ item_id: String(merchantItem) }],
  });

  const first = await installer.reseedDemoData(context);
  assert.equal(first.data.pack, 'textile');
  const packs = listDemoPacks();
  for (const { key, products } of packs) {
    const result = await installer.reseedDemoData({ ...context, businessType: key });
    assert.ok(result.status, key + ': ' + result.message);
    assert.equal(result.data.items, products);
    const active = await db.collection('items').find({
      demo_pack: { $exists: true }, del_status: { $nin: [1, '1', true] },
    }).toArray();
    assert.equal(active.length, products);
    assert.ok(active.every(item => item.demo_pack === key));
    const ids = new Set(active.map(item => String(item._id)));
    const services = new Set(active.filter(i => i.item_kind === 'service').map(i => String(i._id)));
    for (const collection of ['sales', 'quotes', 'receivings']) {
      const docs = await db.collection(collection).find({ demo_pack: { $exists: true } }).toArray();
      assert.ok(docs.length > 0);
      for (const doc of docs) {
        assert.equal(doc.demo_pack, key);
        for (const line of doc.items) {
          assert.ok(ids.has(String(line.item_id)));
          if (collection === 'receivings') assert.ok(!services.has(String(line.item_id)));
        }
      }
    }
  }

  const removed = await items.purgeDemoData(context);
  assert.ok(removed.status, removed.message);
  for (const collection of ['sales', 'quotes', 'receivings', 'customers', 'suppliers', 'categories', 'unit']) {
    assert.equal(await db.collection(collection).countDocuments({ demo_pack: { $exists: true } }), 0, collection);
  }
  assert.equal(await db.collection('items').countDocuments({ del_status: { $nin: [1, '1', true] } }), 1);
  assert.ok(await db.collection('items').findOne({ _id: merchantItem }));
  assert.ok(await db.collection('sales').findOne({ _id: receipt.insertedId }));
  const restored = await installer.reseedDemoData(context);
  assert.ok(restored.status, restored.message);
  assert.equal(restored.data.pack, packs.at(-1).key);
});
