'use strict';
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');

(async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('register_report_regression');
    process.env.MONGODB_URI = server.getUri('register_report_regression');
    const BaseModel = require('../src/models/base.model');
    BaseModel.database = db;
    BaseModel.mongoClient = client;
    BaseModel._connectedUri = process.env.MONGODB_URI;
    const RegisterRepository = require('../src/repositories/register.repository');
    const RegisterModel = require('../src/models/register.model');
    const collection = db.collection('cashregister');
    const branchId = new ObjectId(),
      licenseId = new ObjectId(),
      registerId = new ObjectId();
    const model = new RegisterModel();
    model.branchId = branchId;
    model.licenseId = licenseId;
    model.getCollection = async () => collection;
    const repo = new RegisterRepository(model);
    const active = {
      _id: new ObjectId(),
      branch_id: branchId,
      license: licenseId,
      register_id: registerId,
      register_status: 'Opened',
      date: new Date('2026-01-01'),
      opening_float: 25,
      register_sales: [],
      countedAmount: [],
    };
    const closed = {
      ...active,
      _id: new ObjectId(),
      register_status: 'Closed',
      date: new Date('2027-01-01'),
    };
    await collection.insertMany([active, closed]);
    const before = await collection.find({}).toArray();
    let result = await repo.cashRegisterOpenManualModel(String(registerId));
    assert.equal(
      result.status,
      true,
      'an older-dated open shift must remain readable despite a later-dated closed shift'
    );
    assert.equal(result.data._id, String(active._id));
    assert.equal(result.data.paymentTally.Cash, 25);
    await collection.insertMany([
      {
        ...active,
        _id: new ObjectId(),
        branch_id: new ObjectId(),
        date: new Date('2028-01-01'),
        opening_float: 900,
      },
      {
        ...active,
        _id: new ObjectId(),
        license: new ObjectId(),
        date: new Date('2029-01-01'),
        opening_float: 800,
      },
    ]);
    result = await repo.cashRegisterOpenManualModel(String(registerId));
    assert.equal(
      result.data._id,
      String(active._id),
      'other branches and licenses must not replace the current report'
    );
    assert.deepEqual(
      await collection.find({ _id: { $in: before.map((d) => d._id) } }).toArray(),
      before,
      'report is read-only'
    );
    await collection.updateOne({ _id: active._id }, { $set: { register_status: 'Closed' } });
    result = await repo.cashRegisterOpenManualModel(String(registerId));
    assert.equal(result.status, false, 'closed history must not be shown as an active shift');
    const userId = new ObjectId();
    const saleId = new ObjectId();
    const shift = { registerId: active._id, licenseId, branchId, userId, deviceId: 'A' };
    const row = {
      sales_id: saleId, sale_no: 'TEST-1', register_amount: 40, date: new Date(),
      register_paymentmode: '', multi_payment: {}, register_tax: 0, register_discount: 0,
    };
    const paid = { ...row, register_amount: 120, register_paymentmode: 'Cash', multi_payment: { Cash: 120 } };
    const reset = async rows => collection.replaceOne({ _id: active._id }, {
      ...active, register_sales: rows, current_user_id: userId, lock_device_id: 'A',
    }, { upsert: true });
    const snapshot = () => collection.findOne({ _id: active._id });
    const update = (overrides = {}) => repo.updateSaleRegisterEntry({
      ...shift, saleId, registerData: paid, ...overrides,
    });
    await reset([]);
    assert.equal((await repo.addSaleRegisterEntry({ ...shift, registerData: row })).status, true);
    assert.equal((await repo.addSaleRegisterEntry({ ...shift, registerData: row })).status, false);
    const original = await snapshot();
    for (const overrides of [
      { userId: new ObjectId() }, { branchId: new ObjectId() }, { licenseId: new ObjectId() },
      { registerId: closed._id }, { deviceId: 'B' }, { saleId: new ObjectId() },
    ]) {
      assert.equal((await update(overrides)).status, false);
      assert.deepEqual(await snapshot(), original);
    }
    for (const link of [
      { sales_id: saleId }, { sale_id: saleId },
      { sales_id: String(saleId) }, { sale_id: String(saleId) },
    ]) {
      const other = { ...row, sales_id: new ObjectId(), sale_id: saleId };
      await reset([other, link]);
      assert.equal((await update()).status, true);
      assert.equal((await update()).status, true);
      const result = await snapshot();
      assert.deepEqual(result.register_sales[0], other);
      assert.equal(result.register_sales.length, 2);
      assert.equal(result.register_sales[1].register_amount, 120);
      assert.equal(result.register_sales[1].register_paymentmode, 'Cash');
      assert.deepEqual(result.register_sales[1].multi_payment, { Cash: 120 });
      assert.ok(result.updated_date instanceof Date);
    }
    await reset([row]);
    const reviewed = (await snapshot()).register_sales[0];
    const concurrent = { ...row, multi_payment: { Cash: 17 } };
    await reset([concurrent]);
    assert.equal((await update({ expectedRow: reviewed })).status, false);
    assert.deepEqual((await snapshot()).register_sales, [concurrent]);
    await reset([row]);
    assert.equal((await update({ expectedRow: reviewed })).status, true);
    assert.equal((await update({ expectedRow: reviewed })).status, false);
    assert.deepEqual((await snapshot()).register_sales[0].multi_payment, { Cash: 120 });
    console.log('PASS reviewed row guard, concurrent tender edit and stale replay');
    await reset([row, { sale_id: saleId }]);
    assert.equal((await update()).status, false);
    await reset([row]);
    await collection.updateOne({ _id: active._id }, { $set: { register_status: 'Closed' } });
    assert.equal((await update()).status, false);
    assert.deepEqual((await snapshot()).register_sales, [row]);
    console.log('PASS register payment 40 to 120, legacy links, replay, missing, duplicate, closed and foreign shifts');
    console.log(
      'PASS: open shift selection, branch/license isolation, no report writes, closed-only rejection'
    );
  } finally {
    await client.close();
    await server.stop();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
