'use strict';
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
(async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('demo_clean_start_test');
    process.env.MONGODB_URI = server.getUri('demo_clean_start_test');
    const BaseModel = require('../src/models/base.model');
    BaseModel.database = db; BaseModel.mongoClient = client;
    BaseModel._connectedUri = process.env.MONGODB_URI;
    const branch = new ObjectId(), license = new ObjectId(), otherBranch = new ObjectId();
    BaseModel.currentBranch = branch; BaseModel.license = license;
    BaseModel.loggedUser = new ObjectId(); BaseModel.loggedUserName = 'Test Owner';
    await db.collection('branches').insertOne({ _id: branch, license, module_recyclebin_enable: true });
    const demoId = new ObjectId(), realId = new ObjectId(), mixedId = new ObjectId(), realSaleId = new ObjectId();
    const customer = new ObjectId();
    const now = new Date();
    await db.collection('items').insertMany([
      { _id: demoId, name: 'Edited demo', demo_pack: 'sample', demo_seeded_at: new Date(0), updated_date: now, license, branch_access: [{ branch_id: branch }], track_inventory: true, available_quantity: 8 },
      { _id: realId, name: 'Own product', license, branch_access: [{ branch_id: branch }], track_inventory: true, available_quantity: 7 },
    ]);
    const mixed = { _id: mixedId, branch_id: branch, license, sales_id: 'S-1', sale_process: 'Completed', customer_id: customer, partial_check: true, updated_date: now,
      items: [{ item_id: String(demoId), item_quantity: 2 }, { item_id: String(realId), item_quantity: 3 }] };
    await db.collection('sales').insertMany([
      mixed,
      { _id: realSaleId, branch_id: branch, license, sales_id: 'S-2', items: [{ item_id: realId, item_quantity: 1 }] },
      { branch_id: otherBranch, license, sales_id: 'S-3', items: [{ item_id: demoId, item_quantity: 1 }] },
      { branch_id: branch, license, sales_id: 'S-DEMO-1', demo_pack: 'sample', items: [{ item_id: demoId }] },
      { branch_id: String(branch), license: String(license), sales_id: 'S-DEMO-LEGACY', items: [] },
    ]);
    await db.collection('customers').insertOne({ _id: customer, branch_id: branch, license, balance: 5 });
    await db.collection('transaction').insertMany([
      { sale_id: mixedId, customer_id: customer, branch_id: branch, license, type: 'in', amount: 5 },
      { sale_id: realSaleId, customer_id: customer, branch_id: branch, license, type: 'in', amount: 7 },
    ]);
    await db.collection('cashregister').insertOne({ branch_id: branch, license, register_sales: [{ sales_id: mixedId }, { sales_id: realSaleId }] });
    const ItemRepository = require('../src/repositories/item.repository');
    const repo = new ItemRepository(); repo.getCollection = async name => db.collection(name);
    const result = await repo.purgeDemoData({ branchId: branch, licenseId: license, user: { name: 'Test Owner' }, clearRelatedSales: true });
    assert.equal(result.status, true, result.message);
    assert.equal(await db.collection('sales').countDocuments({ branch_id: branch }), 1);
    assert.ok(await db.collection('sales').findOne({ _id: realSaleId }));
    assert.equal(await db.collection('sales').countDocuments({ branch_id: otherBranch }), 1);
    assert.equal((await db.collection('items').findOne({ _id: demoId })).del_status, 1);
    assert.equal((await db.collection('items').findOne({ _id: realId })).available_quantity, 10);
    assert.equal((await db.collection('customers').findOne({ _id: customer })).balance, 7);
    assert.equal(await db.collection('transaction').countDocuments({ sale_id: mixedId }), 0);
    assert.equal((await db.collection('cashregister').findOne({ branch_id: branch })).register_sales.length, 1);
    assert.ok(await db.collection('recycle_bin').findOne({ _id: mixedId, document_name: 'sales' }));
    const again = await repo.purgeDemoData({ branchId: branch, licenseId: license, clearRelatedSales: true });
    assert.equal(again.status, true);
    assert.equal((await db.collection('items').findOne({ _id: realId })).available_quantity, 10);
    console.log('PASS: mixed sale removed, real sale/other branch retained, stock/wallet/register cleanup, tombstone and repeat safety');
    // A failure after register cleanup must retain the sale and prevent a blind
    // retry from restoring stock twice. Exercise the actual deletion path.
    const failedId = new ObjectId();
    await db.collection('sales').insertOne({ ...mixed, _id: failedId, partial_check: false });
    const { Collection } = require('mongodb');
    const findOneAndUpdate = Collection.prototype.findOneAndUpdate;
    Collection.prototype.findOneAndUpdate = function(filter, update, ...args) {
      if (this.collectionName === 'items' && String(filter._id?.$eq) === String(realId)) throw new Error('Injected stock write failure');
      return findOneAndUpdate.call(this, filter, update, ...args);
    };
    try {
      await assert.rejects(repo.purgeDemoData({ branchId: branch, licenseId: license, clearRelatedSales: true }), /interrupted/);
    } finally { Collection.prototype.findOneAndUpdate = findOneAndUpdate; }
    assert.equal((await db.collection('sales').findOne({ _id: failedId })).demo_cleanup_pending, true);
    await assert.rejects(repo.purgeDemoData({ branchId: branch, licenseId: license, clearRelatedSales: true }), /interrupted/);
    assert.equal((await db.collection('items').findOne({ _id: realId })).available_quantity, 10);
    console.log('PASS: interrupted cleanup is not reported as success and cannot repeat stock restoration');
  } finally { await client.close(); await server.stop(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
