'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { saleContribution, businessDate } = require('../src/services/business-metrics');
const { itemSaleContribution } = require('../src/services/business-item-metrics');
const { registerSaleContribution } = require('../src/services/business-register-metrics');
let mongo, client, db, BaseModel, repository;
before(async () => {
  const replica = process.env.POSNIC_TEST_REPLICA === '1';
  const Server = replica ? MongoMemoryReplSet : MongoMemoryServer;
  mongo = await Server.create({
    ...(replica ? { replSet: { count: 1 } } : {}),
    binary: process.env.MONGOMS_SYSTEM_BINARY
      ? { systemBinary: process.env.MONGOMS_SYSTEM_BINARY }
      : {},
  });
  process.env.MONGODB_URI = mongo.getUri('business_returns');
  client = await MongoClient.connect(process.env.MONGODB_URI);
  db = client.db('business_returns');
  BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = client;
  BaseModel._connectedUri = process.env.MONGODB_URI;
  repository = require('../src/repositories/sale.repository');
});
after(async () => {
  await require('mongoose').disconnect();
  if (BaseModel?.mongoClient && BaseModel.mongoClient !== client)
    await BaseModel.mongoClient.close();
  await client?.close();
  await mongo?.stop();
});
async function returned({
  amount = 100,
  quantity = 2,
  returnedQuantity = 1,
  extra = 0,
  roundOff = false,
  original = amount * quantity,
  storedExtra = {},
  submittedDiscount = extra,
  submittedDiscountType = 'percent',
  branchExtra = {},
  lineExtra = {},
  registerMode,
  expectFailure = false,
  submit = (payload, options) => repository.returnSalesOrder(payload, options),
  unitConversion,
  submittedReturnUnit,
  returnDays,
  interrupted = false,
} = {}) {
  const license = new ObjectId(),
    branchId = new ObjectId(),
    itemId = new ObjectId(),
    saleId = new ObjectId();
  BaseModel.license = license;
  BaseModel.currentBranch = branchId;
  BaseModel.loggedUser = new ObjectId();
  BaseModel.loggedUserName = 'Test manager';
  await db
    .collection('branches')
    .insertOne({ _id: branchId, license, currency: 'INR', time_zone: 'Asia/Kolkata', sales_return_days: returnDays, ...branchExtra });
  await db.collection('items').insertOne({
    _id: itemId,
    license,
    item_name: 'Test item',
    available_quantity: 10,
    company_price: 20,
    track_inventory: !!unitConversion,
  });
  const line = {
    item_id: String(itemId),
    item_name: 'Test item',
    item_quantity: quantity,
    item_price: amount,
    total_amount: amount * quantity,
    tax: 0,
    tax_type: 'inclusive',
    ...(unitConversion ? { item_unit: unitConversion.unit, unit_conversion: unitConversion } : {}),
    ...lineExtra,
  };
  const invoiceDate = new Date(Date.now() - 7 * 86400000);
  await db.collection('sales').insertOne({
    _id: saleId,
    license,
    branch_id: branchId,
    sale_process: 'Add',
    payment_status: 'Paid',
    payment_mode: 'Cash',
    date: invoiceDate,
    updated_date: invoiceDate,
    sales_total: original,
    extra_discount: extra,
    items: [line],
    items_return: [],
    items_return_total: 0,
    ...storedExtra,
    user_id: BaseModel.loggedUser,
  });
  const registerId = new ObjectId();
  if (registerMode)
    await db.collection('cashregister').insertOne({
      _id: registerId,
      license,
      branch_id: registerMode === 'foreign-branch' ? new ObjectId() : branchId,
      current_user_id: registerMode === 'other-owner' ? new ObjectId() : BaseModel.loggedUser,
      lock_device_id: 'refund-till',
      register_status: registerMode === 'closed' ? 'Closed' : 'Opened',
      register_opendate: new Date(Date.now() - 60000),
    });
  if (registerMode === 'valid')
    await db.collection('cashregister').insertOne({
      license,
      branch_id: branchId,
      register_status: 'Closed',
      closing_expected: original,
      register_sales: [
        { sales_id: saleId, register_paymentmode: 'Cash', register_amount: original },
      ],
    });
  const result = await submit(
    {
      ...(registerMode ? { return_register_id: String(registerId) } : {}),
      sales_id: String(saleId),
      items:
        quantity > returnedQuantity
          ? [
              {
                ...line,
                item_quantity: quantity - returnedQuantity,
                total_amount: amount * (quantity - returnedQuantity),
              },
            ]
          : [],
      items_return: [
        {
          ...line,
          ...(submittedReturnUnit ? { item_unit: submittedReturnUnit } : {}),
          item_quantity: returnedQuantity,
          total_amount: amount * returnedQuantity,
        },
      ],
      extra_discount: submittedDiscount,
      extra_discount_type: submittedDiscountType,
      round_off_check: roundOff,
      print: false,
    },
    { deviceId: registerMode === 'wrong-device' ? 'other-till' : 'refund-till' }
  );
  assert.equal(result.status, !expectFailure && !interrupted && returnDays === undefined && (!registerMode || registerMode === 'valid'), JSON.stringify(result));
  const stored = await db.collection('sales').findOne({ _id: saleId });
  return {
    result,
    stored,
    item: await db.collection('items').findOne({ _id: itemId }),
    registerId: String(registerId),
    branch: {
      id: String(branchId),
      license: String(license),
      currency: 'INR',
      currencyDigits: 2,
      timezone: 'Asia/Kolkata',
    },
  };
}

test('returning the only sold unit records one return and one matching register refund', async () => {
  const { stored, registerId } = await returned({ amount: 125, quantity: 1, registerMode: 'valid' });
  assert.equal(stored.items.length, 0);
  assert.equal(stored.items_return.length, 1);
  const receipt = stored.items_return[0].returnArray;
  assert.equal(receipt.returnValue.length, 1);
  assert.equal(Number(receipt.returnValue[0].item_quantity), 1);
  assert.equal(stored.return_refund_transactions.length, 1);
  const refund = stored.return_refund_transactions[0];
  assert.equal(refund.return_id, receipt.returnId);
  assert.equal(refund.amount, 125);
  const session = await db.collection('cashregister').findOne({ _id: new ObjectId(registerId) });
  assert.equal(session.refund_locks.length, 0);
  assert.equal(session.refund_postings.length, 1);
  assert.equal(session.register_sales.length, 1);
  assert.equal(session.register_sales[0].register_amount, -125);
  assert.equal(session.register_sales[0].refund_id, receipt.returnId);
  assert.equal(session.register_sales[0].register_paymentmode, 'Cash');
  assert.equal(refund.cashregister_id, registerId);
});

test('receipt, ledger, till and equal-value tax rows share the refund reference', async () => {
  const { stored, registerId } = await returned({
    registerMode: 'valid',
    branchExtra: { indian_gst: 'gst_on' },
    storedExtra: { gst: 'enable', customer_gst_type: 'regular' },
  });
  const receipt = stored.items_return[0].returnArray;
  const session = await db.collection('cashregister').findOne({ _id: new ObjectId(registerId) });
  assert.deepEqual(session.refund_postings.map((row) => row.refund_id), [receipt.returnId]);
  assert.deepEqual(session.register_sales.map((row) => row.refund_id), [receipt.returnId]);
  assert.deepEqual(stored.return_refund_transactions.map((row) => row.return_id), [receipt.returnId]);
  assert.equal(receipt.returnValue[0].return_id, receipt.returnId);

  // Exercise historical line references and identical tax amounts without changing the live journal.
  const lines = 'items_return.0.returnArray.returnValue';
  const legacy = { ...receipt.returnValue[0], return_id: 'old-line-id' };
  await db.collection('sales').updateOne({ _id: stored._id }, { $set: { [lines]: [legacy, legacy] } });
  const { runWithTenant } = require('../src/db/tenant-context');
  const report = await runWithTenant({ db, connection: db }, () => repository.gstOneReportPage({
    branch_id: stored.branch_id,
    license: stored.license,
    starting_date: stored.date,
    ending_date: new Date(),
  }));
  assert.equal(report.status, true, report.message);
  assert.deepEqual(report.data.returns_data.map((row) => row.return_id), [receipt.returnId, receipt.returnId]);
});

test('refund preview leaves sale, stock, till and logs unchanged before one confirmed return', async () => {
  const f = await returned({
    quantity: 1,
    amount: 125,
    registerMode: 'valid',
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 1, price: 125 },
    async submit(body, options) {
      const snapshot = () => Promise.all(['sales', 'items', 'cashregister', 'stocklogs'].map(
        (name) => db.collection(name).find().sort({ _id: 1 }).toArray()
      ));
      const before = await snapshot();
      const request = { ...body, expected_return_count: 0 };
      const preview = await repository.returnSalesOrder(request, { ...options, preview: true });
      assert.deepEqual(await snapshot(), before);
      assert.equal(preview.status, true);
      assert.equal(preview.data.return_amount, 125);
      assert.equal(preview.data.expected_return_count, 0);
      assert.match(preview.data.receipt_version, /^[a-f0-9]{64}$/);
      assert.equal(preview.data.stock_effects[0].restock, 1);
      const again = await repository.returnSalesOrder({ ...request, preview: true }, options);
      assert.deepEqual(again.data, preview.data);
      assert.deepEqual(await snapshot(), before);
      const result = await repository.returnSalesOrder(request, options);
      assert.equal(result.status, true);
      const after = await snapshot();
      assert.equal(after[3].length, before[3].length + 1);
      assert.equal((await repository.returnSalesOrder(request, options)).statusCode, 409);
      assert.deepEqual(await snapshot(), after);
      return result;
    },
  });
  assert.equal(f.item.available_quantity, 11);
  assert.equal(f.stored.return_refund_transactions.length, 1);
  const drawer = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
  assert.deepEqual(drawer.register_sales.map((row) => row.register_amount), [-125]);
  assert.equal(drawer.refund_postings.length, 1);
});

for (const [label, extra, fields, paid, shares] of [
  ['recorded price', 0, {}, 250, [125, 125]],
  ['three decimals', 0.003, { currencyCode: 'KWD', currencyDigits: 3, extra_discount_type: 'fixed' }, 249.997, [124.998, 124.999]],
  ['zero decimals', 3, { currencyCode: 'JPY', currencyDigits: 0, extra_discount_type: 'fixed' }, 247, [123, 124]],
  ['fixed discount', 5.01, { extra_discount_type: 'amount' }, 244.99, [122.49, 122.5]],
  ['percentage', 10, { extra_discount_type: 'percent' }, 225, [112.5, 112.5]],
  ['receipt rounding', 0, { sales_round_off: -0.01 }, 249.99, [125, 124.99]],
]) {
  test('partial refund allocates ' + label + ' from the saved receipt across visits', async () => {
    const f = await returned({
      quantity: 2,
      amount: 125,
      original: paid,
      extra,
      storedExtra: fields,
      lineExtra: { tax_amount: 20, cgst_tax: 10, sgst_tax: 10 },
      registerMode: 'valid',
      unitConversion: { unit: 'box', base_unit: 'piece', factor: 1, price: 125 },
      async submit(body, options) {
        let result;
        for (const [count, share] of shares.entries()) {
          const request = {
            ...body,
            items: [],
            items_return: [{ ...body.items_return[0], total_amount: 250, item_price: 999 }],
            expected_return_count: count,
          };
          const preview = await repository.returnSalesOrder(request, { preview: true });
          assert.equal(preview.data.return_amount, share);
          result = await repository.returnSalesOrder(request, options);
          assert.equal(result.status, true, JSON.stringify(result));
          assert.equal(result.data.return_amount, share);
          assert.equal((await repository.returnSalesOrder(request, options)).statusCode, 409);
          const sale = await db.collection('sales').findOne({ _id: new ObjectId(body.sales_id) });
          assert.equal(sale.items_total, count ? 0 : shares[1]);
          if (!count) {
            assert.equal(sale.items[0].total_amount, 125);
            assert.equal(sale.items[0].tax_amount, 10);
          }
          const line = sale.items_return[count].returnArray.returnValue[0];
          assert.equal(line.item_price, 125);
          assert.equal(line.cgst_tax, 5);
          assert.equal(line.sgst_tax, 5);
        }
        return result;
      },
    });
    assert.equal(f.stored.items_return_total, paid);
    assert.equal(f.stored.return_refund_transactions.length, 2);
    assert.equal(f.item.available_quantity, 12);
    assert.equal(
      await db.collection('stocklogs').countDocuments({ view_item_id: f.item._id, process: 'Return Sale' }),
      2
    );
    const drawer = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
    assert.equal(drawer.refund_postings.length, 2);
    assert.deepEqual(drawer.register_sales.map((row) => row.register_amount), shares.map((v) => -v));
  });
}

test('mobile confirmation binds the claimed review, rechecks access and recovers a lost reply', async () => {
  const service = require('../src/services/sale.service');
  const f = await returned({
    amount: 125,
    quantity: 2,
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 1, price: 125 },
    async submit(body) {
      const payload = {
        sales_id: body.sales_id,
        items_return: [{ ...body.items_return[0], total_amount: 250 }],
        expected_return_count: 0,
        reason: 'Wrong size',
      };
      const post = (input, options) => service.returnSalesOrder(input, options);
      const preview = await post(payload, { preview: true });
      assert.equal(preview.data.return_amount, 125);
      const review = new ObjectId();
      const expires = new Date(Date.now() + 60000);
      const sale = db.collection('sales');
      const key = { _id: new ObjectId(payload.sales_id) };
      const before = await sale.findOne(key);
      const device = 'synthetic-handset';
      const reviews = db.collection('mobile_return_reviews');
      await reviews.insertOne({
        _id: review,
        state: 'processing',
        license: before.license,
        branchId: before.branch_id,
        userId: before.user_id,
        device,
        payload,
        expires,
        amount: 125,
        version: preview.data.receipt_version,
      });
      const opts = {
        mobileReviewId: String(review),
        reviewDevice: device,
        expectedRefund: 125,
        expectedVersion: preview.data.receipt_version,
        reviewExpires: expires,
        beforeRefund: async () => {},
      };
      for (const [changes, context] of [
        [{}, { expectedRefund: 250 }],
        [{}, { expectedVersion: '0'.repeat(64) }],
        [{}, { reviewExpires: new Date(0) }],
        [{}, { reviewDevice: 'other-handset' }],
        [{}, { mobileReviewId: String(new ObjectId()) }],
        [{}, { beforeRefund: undefined }],
        [{}, { beforeRefund: async () => false }],
        [{ expected_return_count: undefined }, {}],
        [{ expected_return_count: 1 }, {}],
        [{ reason: 'changed' }, {}],
        [{}, { reviewExpires: new Date(expires.getTime() + 1000) }],
        [{}, { reviewDevice: 'another-handset' }],
        [{ items_return: [{ ...payload.items_return[0], item_name: 'changed' }] }, {}],
        [{ items_return: [{ ...payload.items_return[0], item_quantity: 2 }] }, {}],
      ]) {
        const denied = await post({ ...payload, ...changes }, { ...opts, ...context });
        assert.equal(denied.status, false, JSON.stringify(changes));
        assert.deepEqual(await sale.findOne(key), before);
      }
      for (const field of ['license', 'branchId', 'userId']) {
        const saved = await reviews.findOne({ _id: review });
        await reviews.updateOne({ _id: review }, { $set: { [field]: new ObjectId() } });
        const denied = await post(payload, opts);
        assert.equal(denied.statusCode, 409, field);
        assert.deepEqual(await sale.findOne(key), before);
        await reviews.updateOne({ _id: review }, { $set: { [field]: saved[field] } });
      }
      // Even a claimed review must match the independently recomputed amount.
      await reviews.updateOne({ _id: review }, { $set: { amount: 250 } });
      assert.equal((await post(payload, { ...opts, expectedRefund: 250 })).statusCode, 409);
      await reviews.updateOne({ _id: review }, { $set: { amount: 125 } });
      assert.deepEqual(await sale.findOne(key), before);
      let checks = 0;
      const revoked = await post(payload, {
        ...opts,
        beforeRefund: async () => {
          if (++checks === 2) throw Object.assign(new Error('Access revoked'), { statusCode: 403 });
        },
      });
      assert.equal(revoked.statusCode, 403);
      assert.deepEqual(await sale.findOne(key), before);
      await sale.updateOne(key, { $set: { sales_total: 200 } });
      assert.equal((await post(payload, opts)).statusCode, 409);
      await sale.updateOne(key, { $set: { sales_total: 250 } });
      checks = 0;
      const raced = await post(payload, {
        ...opts,
        beforeRefund: async () => {
          if (++checks === 2) await sale.updateOne(key, { $set: { sales_total: 201 } });
        },
      });
      assert.equal(raced.statusCode, 409);
      await sale.updateOne(key, { $set: { sales_total: 250 } });
      assert.deepEqual(await sale.findOne(key), before);
      // Lose the reply after commit. Recover from the same scoped transaction as the mobile caller.
      await assert.rejects(async () => {
        const committed = await post(payload, opts);
        assert.equal(committed.status, true, JSON.stringify(committed));
        throw new Error('Synthetic lost mobile acknowledgement');
      }, /Synthetic lost mobile acknowledgement/);
      const saved = await sale.findOne({
        ...key,
        license: before.license,
        branch_id: before.branch_id,
        user_id: before.user_id,
        'return_refund_transactions.mobile_review_id': String(review),
        refund_reconciliation_pending: { $exists: false },
        return_refund_lock: { $exists: false },
      });
      assert.ok(saved);
      assert.equal(saved.return_refund_transactions.length, 1);
      const tx = saved.return_refund_transactions[0];
      assert.equal(tx.amount, 125);
      assert.equal(tx.return_id, saved.items_return[0].returnArray.returnId);
      assert.equal((await post(payload, opts)).statusCode, 409);
      assert.deepEqual(await sale.findOne(key), saved);
      return { status: true, data: { return_id: tx.return_id } };
    },
  });
  assert.equal(f.item.available_quantity, 11);
  assert.equal(await db.collection('stocklogs').countDocuments({ view_item_id: f.item._id }), 1);
});

test('return line conflicts use translated 409 without mutating the receipt or drawer', async () => {
  const controller = Object.create(require('../src/controllers/sales.controller'));
  // Loading the controller starts Mongoose index creation. Let it finish
  // before the replica-set fixture begins short-lived refund transactions.
  if (process.env.POSNIC_TEST_REPLICA === '1') {
    const mongoose = require('mongoose');
    if (!mongoose.connection.readyState) await mongoose.connect(process.env.MONGODB_URI);
    await mongoose.connection.asPromise();
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  }
  // The fixture already installed an isolated branch and database.
  controller.ensureContext = async () => {};
  const f = await returned({
    quantity: 1,
    amount: 125,
    registerMode: 'valid',
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 1, price: 125 },
    lineExtra: { line_id: 'saved-key' },
    async submit(body) {
      const headers = { 'x-device-id': 'refund-till' };
      const device = require('../src/utils/device-id.util').getRequestDeviceId({ headers });
      await db.collection('cashregister').updateOne(
        { _id: new ObjectId(body.return_register_id) },
        { $set: { lock_device_id: device } }
      );
      const snapshot = () => Promise.all(
        ['sales', 'items', 'cashregister', 'stocklogs'].map((name) =>
          db.collection(name).find().sort({ _id: 1 }).toArray()
        )
      );
      const before = await snapshot();
      const send = async (payload, write = true) => {
        const res = {
          status(code) { this.code = code; return this; },
          json(data) { this.body = data; return this; },
        };
        await controller.returnSales({
          body: payload,
          headers,
          user: { _id: BaseModel.loggedUser, access: { sales: { write }, pos: { refund: true } } },
        }, res);
        return res;
      };
      const line = body.items_return[0];
      const mismatch = { ...line, item_id: String(new ObjectId()) };
      for (const invalid of [mismatch, { ...line, line_id: 'bad key!' }]) {
        for (const field of ['items_return', 'items']) {
          const request = { ...body, [field]: [invalid] };
          for (let attempt = 0; attempt < 2; attempt++) {
            const result = await send(request);
            assert.equal(result.code, 409);
            assert.equal(result.body.message, 'Invalid item');
            assert.deepEqual(await snapshot(), before);
          }
        }
      }
      assert.equal((await send({ ...body, items_return: [mismatch] }, false)).code, 403);
      assert.equal((await send({ ...body, sales_id: String(new ObjectId()) })).code, 404);
      assert.deepEqual(await snapshot(), before);
      const valid = { ...body, expected_return_count: 0 };
      await require('mongoose').connect(process.env.MONGODB_URI);
      const committed = await send(valid);
      assert.equal(committed.code, 200, JSON.stringify(committed.body));
      assert.equal(committed.body.data.return_amount, 125);
      const after = await snapshot();
      assert.equal((await send(valid)).code, 409);
      assert.deepEqual(await snapshot(), after);
      return { status: committed.body.type === 'success', data: committed.body.data };
    },
  });
  assert.equal(f.item.available_quantity, 11);
  assert.equal(f.stored.return_refund_transactions.length, 1);
  assert.equal(await db.collection('stocklogs').countDocuments({ view_item_id: f.item._id }), 1);
  const drawer = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
  assert.deepEqual(drawer.register_sales.map((row) => row.register_amount), [-125]);
});


test('partial return restores base stock and preserves the selling-unit snapshot', async () => {
  const conversion = { unit: 'ft', base_unit: 'm', factor: 0.3048, price: 32 };
  const f = await returned({
    amount: 32,
    quantity: 10,
    returnedQuantity: 2,
    unitConversion: conversion,
    submittedReturnUnit: 'm',
  });
  assert.equal(f.item.available_quantity, 10.6096);
  assert.equal(f.stored.items_return_total, 64);
  assert.equal(f.stored.items[0].item_quantity, 8);
  assert.deepEqual(f.stored.items[0].unit_conversion, conversion);
  assert.equal(f.stored.items_return[0].returnArray.returnValue[0].item_unit, 'ft');
});
test('a retry during refund processing leaves the original writer in control', async (t) => {
  const registerService = require('../src/services/business-return-register');
  const verify = registerService.verifiedReturnRegister;
  let enter, resume;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const resumed = new Promise((resolve) => {
    resume = resolve;
  });
  let first = true;
  t.mock.method(registerService, 'verifiedReturnRegister', async (...args) => {
    if (first) {
      first = false;
      enter();
      await resumed;
    }
    return verify(...args);
  });
  const f = await returned({
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
    registerMode: 'valid',
    async submit(payload, options) {
      const original = repository.returnSalesOrder(payload, options);
      try {
        await Promise.race([
          entered,
          original.then(() => {
            throw Error('Refund ended before register validation');
          }),
        ]);
        const duplicate = await repository.returnSalesOrder(payload, options);
        assert.equal(duplicate.statusCode, 409);
      } finally {
        resume();
        await original;
      }
      const replay = await repository.returnSalesOrder(payload, options);
      assert.equal(replay.statusCode, 409);
      return original;
    },
  });
  assert.equal(f.stored.return_refund_transactions.length, 1);
  assert.equal(f.stored.items_return.length, 1);
  assert.equal(f.stored.items_return_total, 100);
  assert.equal(f.stored.items[0].item_quantity, 1);
  assert.equal(f.item.available_quantity, 15);
  assert.equal(f.stored.return_refund_lock, undefined);
});

test('separate visits can return identical units while retries preserve balances', async () => {
  const f = await returned({
    quantity: 3,
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
    async submit(payload, options) {
      const first = await repository.returnSalesOrder(
        { ...payload, expected_return_count: 0 },
        options
      );
      assert.equal(first.status, true);
      const second = {
        ...payload,
        expected_return_count: 1,
        items: [{ ...payload.items[0], item_quantity: 1, total_amount: 100 }],
      };
      const stale = await repository.returnSalesOrder(
        { ...second, expected_return_count: 0 },
        options
      );
      assert.equal(stale.statusCode, 409);
      const result = await repository.returnSalesOrder(second, options);
      assert.equal(result.status, true);
      assert.notEqual(result.data.sale_id, first.data.sale_id);
      const replay = await repository.returnSalesOrder(second, options);
      assert.equal(replay.statusCode, 409);
      return result;
    },
  });
  assert.equal(f.stored.items_return.length, 2);
  assert.equal(f.stored.return_refund_transactions.length, 2);
  assert.equal(f.stored.items_return_total, 200);
  assert.equal(f.stored.items[0].item_quantity, 1);
  assert.equal(f.item.available_quantity, 20);
});

test('actual partial/full return writes reconcile with Business and preserve the original invoice day', async () => {
  for (const returnedQuantity of [1, 2]) {
    const f = await returned({ returnedQuantity });
    assert.equal(f.stored.sales_total, 200);
    const remaining = 200 - returnedQuantity * 100;
    const display = require('../src/helpers/sales.helper').formatSaleListEntry(f.stored);
    assert.equal(Number(display.sales_total), remaining);
    const detail = await repository.getLegacyDetails(String(f.stored._id));
    assert.equal(detail.status, true, detail.message);
    assert.equal(Number(detail.data.sales_total), remaining);
    const { reportSaleTotal } = require('../src/helpers/reportable-sales');
    const [report] = await db
      .collection('sales')
      .aggregate([{ $match: { _id: f.stored._id } }, { $project: { amount: reportSaleTotal() } }])
      .toArray();
    assert.equal(report.amount, remaining);
    assert.equal(f.stored.items_return_total, returnedQuantity * 100);
    assert.equal(f.stored.business_item_origin.salesTotal, '200');
    assert.equal(f.stored.business_item_origin.lines[0].quantity, '2');
    assert.equal(f.stored.business_item_origin.lines[0].grossAmount, '200');
    assert.equal(f.stored.business_item_origin.invoiceDate, f.stored.date.toISOString());
    const entries = saleContribution(f.stored, f.branch).entries;
    assert.equal(entries[0].billedSalesMinor, 20000);
    assert.equal(entries[1].businessDate, businessDate(new Date(), f.branch.timezone));
    assert.equal(entries[1].refundsMinor, returnedQuantity * 10000);
    const itemEntries = itemSaleContribution(f.stored, f.branch).entries;
    assert.equal(itemEntries[0].billedSalesMinor, 20000);
    assert.equal(itemEntries[0].quantities[0].soldMilli, 2000);
    assert.equal(itemEntries[1].refundsMinor, returnedQuantity * 10000);
    assert.equal(itemEntries[1].quantities[0].returnedMilli, returnedQuantity * 1000);
  }
});

for (const [savedType, retryType] of [
  ['price', 'percent'],
  ['percent', 'price'],
  [undefined, 'percent'],
  ['price', undefined],
]) {
  test(`legacy zero-discount replay from ${savedType} to ${retryType} preserves stock and till`, async () => {
    const f = await returned({
      quantity: 3,
      registerMode: 'valid',
      unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
      async submit(payload, options) {
        const post = (data) => repository.returnSalesOrder(structuredClone(data), options);
        const first = await post({ ...payload, extra_discount_type: savedType });
        assert.equal(first.status, true);
        const key = { _id: new ObjectId(payload.sales_id) };
        const original = await db.collection('sales').findOne(key);
        const retry = await post({ ...payload, extra_discount: '0.00', extra_discount_type: retryType });
        assert.equal(retry.statusCode, 409);
        assert.deepEqual(await db.collection('sales').findOne(key), original);
        const item = new ObjectId(payload.items[0].item_id);
        assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 15);
        const till = await db.collection('cashregister').findOne({ _id: new ObjectId(payload.return_register_id) });
        assert.equal(till.refund_postings.length, 1);
        assert.deepEqual(till.register_sales.map((row) => row.register_amount), [-100]);
        assert.equal(till.refund_locks.length, 0);
        assert.equal(await db.collection('stocklogs').countDocuments({ view_item_id: item, process: 'Return Sale' }), 1);

        // Returning both remaining units is a different legacy operation.
        const next = await post({
          ...payload,
          items: [],
          items_return: payload.items,
          extra_discount_type: retryType,
        });
        assert.equal(next.status, true, JSON.stringify(next));
        return next;
      },
    });
    assert.equal(f.stored.items_return_total, 300);
    assert.equal(f.stored.return_refund_transactions.length, 2);
    assert.equal(f.stored.items.length, 0);
    assert.equal(f.item.available_quantity, 25);
    const till = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
    assert.deepEqual(till.register_sales.map((row) => row.register_amount), [-100, -200]);
  });
}

test('stale receipt cannot refund again but a new visit can return an identical unit', async () => {
  const f = await returned({
    quantity: 3,
    registerMode: 'valid',
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
    async submit(payload, options) {
      const post = (body) => repository.returnSalesOrder(body, options);
      const read = async () => {
        const sale = await db.collection('sales').findOne({ _id: new ObjectId(payload.sales_id) });
        const item = await db.collection('items').findOne({ _id: new ObjectId(payload.items[0].item_id) });
        const till = await db.collection('cashregister').findOne({ _id: new ObjectId(payload.return_register_id) });
        return [sale.items_return.length, sale.return_refund_transactions.length, sale.items_return_total,
          sale.items[0].item_quantity, item.available_quantity, till.refund_postings.length,
          till.register_sales.map((row) => row.register_amount), till.refund_locks.length];
      };
      const first = await post({ ...payload, expected_return_count: 0 });
      assert.equal(first.status, true);
      const second = {
        ...payload,
        items: [{ ...payload.items[0], item_quantity: 1, total_amount: 100 }],
        expected_return_count: 1,
      };
      for (const count of [0, 2, -1, null, '1', 1.5]) {
        const stale = await post({ ...second, expected_return_count: count, extra_discount_type: 'price' });
        assert.equal(stale.statusCode, 409, JSON.stringify(stale));
      }
      assert.equal((await post(payload)).statusCode, 409);
      assert.deepEqual(await read(), [1, 1, 100, 2, 15, 1, [-100], 0]);
      const fresh = await post(second);
      assert.equal(fresh.status, true, JSON.stringify(fresh));
      assert.notEqual(first.data.sale_id, fresh.data.sale_id);
      assert.equal((await post(second)).statusCode, 409);
      assert.deepEqual(await read(), [2, 2, 200, 1, 20, 2, [-100, -100], 0]);
      return fresh;
    },
  });
  assert.equal(f.stored.return_refund_lock, undefined);
  assert.equal(f.stored.refund_reconciliation_pending, undefined);
});

async function competingRefund(t, versioned) {
  const proto = require('mongodb').Collection.prototype;
  const write = proto.updateOne;
  t.after(() => { proto.updateOne = write; });
  const f = await returned({
    quantity: 3,
    registerMode: 'valid',
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
    async submit(payload, options) {
      const request = versioned ? { ...payload, expected_return_count: 0 } : payload;
      let winner;
      proto.updateOne = async function (filter, update, ...args) {
        if (this.collectionName === 'sales' && update.$set?.return_refund_lock) {
          proto.updateOne = write;
          winner = await repository.returnSalesOrder({ ...request, extra_discount_type: 'price' }, options);
        }
        return write.call(this, filter, update, ...args);
      };
      const loser = await repository.returnSalesOrder(request, options);
      assert.equal(winner.status, true);
      assert.equal(loser.statusCode, 409);
      return winner;
    },
  });
  assert.equal(f.item.available_quantity, 15);
  assert.equal(f.stored.items_return_total, 100);
  assert.equal(f.stored.return_refund_transactions.length, 1);
  assert.equal(f.stored.return_refund_lock, undefined);
  const till = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
  assert.deepEqual(till.register_sales.map((row) => row.register_amount), [-100]);
  assert.equal(till.refund_locks.length, 0);
}

test('a competing refund between reading the receipt and locking it wins only once', (t) =>
  competingRefund(t, true));

test('a legacy zero-discount retry cannot win the lock after a competing format posts', (t) =>
  competingRefund(t, false));

for (const versioned of [false, true]) {
  test(`a ${versioned ? 'versioned' : 'legacy'} refund rechecks history after locking`, async (t) => {
    const proto = require('mongodb').Collection.prototype;
    const write = proto.updateOne;
    t.after(() => {
      proto.updateOne = write;
    });
    let competing;
    const f = await returned({
      quantity: 3,
      registerMode: 'valid',
      expectFailure: true,
      async submit(payload, options) {
        // Obtain the other till's price-format signature without posting its refund.
        let signature;
        proto.updateOne = async function (filter, update, ...args) {
          if (this.collectionName === 'sales' && update.$set?.return_refund_lock) {
            signature = update.$set.return_refund_lock.signature;
            return { modifiedCount: 0 };
          }
          return write.call(this, filter, update, ...args);
        };
        const price = await repository.returnSalesOrder(
          { ...payload, extra_discount_type: 'price' },
          options
        );
        assert.equal(price.statusCode, 409);
        assert.ok(signature);

        // A receipt update arrives between the local lock and the final write.
        proto.updateOne = async function (filter, update, ...args) {
          const result = await write.call(this, filter, update, ...args);
          const lock = update.$set?.return_refund_lock;
          if (this.collectionName === 'sales' && lock && result.modifiedCount) {
            proto.updateOne = write;
            assert.notEqual(lock.signature, signature);
            const key = { _id: filter._id, 'return_refund_lock.token': lock.token };
            const entry = { signature, return_id: 'other-till' };
            const change = await write.call(this, key, {
              $push: {
                items_return: { returnArray: { returnId: entry.return_id } },
                return_refund_transactions: entry,
              },
            });
            assert.equal(change.modifiedCount, 1);
            competing = await this.findOne(key);
            delete competing.return_refund_lock;
          }
          return result;
        };
        return repository.returnSalesOrder(
          versioned ? { ...payload, expected_return_count: 0 } : payload,
          options
        );
      },
    });
    assert.equal(f.result.statusCode, 409);
    assert.deepEqual(f.stored, competing);
    assert.equal(f.item.available_quantity, 10);
    assert.equal(await db.collection('stocklogs').countDocuments({ view_item_id: f.item._id }), 0);
    const till = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
    assert.equal(till.refund_locks?.length ?? 0, 0);
    assert.equal(till.refund_postings?.length ?? 0, 0);
    assert.equal(till.register_sales?.length ?? 0, 0);
  });
}

test('the actual refund writer persists only verified register attribution and rejects foreign or stale sessions', async () => {
  const f = await returned({ registerMode: 'valid' });
  const old = await db
    .collection('cashregister')
    .findOne({ license: f.stored.license, register_status: 'Closed' });
  assert.equal(old.register_sales[0].register_amount, 200);
  const active = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
  assert.equal(active.register_sales.length, 1);
  assert.equal(active.register_sales[0].register_amount, -100);
  assert.equal(active.refund_locks.length, 0);
  const refund = f.stored.items_return[0].returnArray;
  assert.equal(refund.cashregister_id, f.registerId);
  assert.equal(f.stored.return_refund_transactions[0].cashregister_id, f.registerId);
  const at = refund.returnDate.getTime();
  assert.deepEqual(
    registerSaleContribution(f.stored, f.branch, {
      branchId: f.branch.id,
      sessionId: f.registerId,
      openedAt: new Date(at - 60000).toISOString(),
      closedAt: new Date(at + 60000).toISOString(),
    }),
    { billedSalesMinor: 0, refundsMinor: 10000, completedSales: 0 }
  );
  for (const registerMode of ['wrong-device', 'other-owner', 'foreign-branch', 'closed']) {
    const denied = await returned({ registerMode });
    assert.equal(denied.result.statusCode, 409);
    assert.equal(denied.stored.items_return.length, 0);
    assert.equal(denied.stored.return_refund_transactions, undefined);
    assert.equal(denied.stored.return_refund_lock, undefined);
    assert.equal(denied.stored.items_return_total, 0);
  }
  const legacy = await returned();
  assert.equal(legacy.stored.items_return[0].returnArray.cashregister_id, undefined);
});

test('a later return retains the original snapshot and pre-existing ambiguous history is not fabricated', async () => {
  const f = await returned({ quantity: 3 });
  const origin = f.stored.business_item_origin;
  const result = await repository.returnSalesOrder({
    sales_id: String(f.stored._id),
    items: [],
    items_return: f.stored.items,
    extra_discount: 0,
    extra_discount_type: 'percent',
    round_off_check: false,
    print: false,
  });
  assert.equal(result.status, true, JSON.stringify(result));
  const stored = await db.collection('sales').findOne({ _id: f.stored._id });
  assert.deepEqual(stored.business_item_origin, origin);
  assert.equal(stored.items.length, 0);
  const itemEntries = itemSaleContribution(stored, f.branch).entries;
  assert.equal(itemEntries[0].billedSalesMinor, 30000);
  assert.equal(itemEntries[1].refundsMinor, 30000);
  assert.equal(itemEntries[1].quantities[0].returnedMilli, 3000);
  const ambiguous = await returned({ storedExtra: { sale_process: 'PartialReturn' } });
  assert.equal(ambiguous.result.status, true);
  assert.equal(Object.hasOwn(ambiguous.stored, 'business_item_origin'), false);
  assert.throws(
    () => itemSaleContribution(ambiguous.stored, ambiguous.branch),
    /unavailable_original_items/
  );
});
test('a partial refund uses the percentage on the paid invoice when the client sends a stale discount', async () => {
  const f = await returned({
    amount: 45,
    quantity: 3,
    returnedQuantity: 1,
    original: 121.5,
    extra: 10,
    storedExtra: { extra_discount_type: 'percent' },
    submittedDiscount: 0,
    submittedDiscountType: 'price',
  });
  assert.equal(f.result.data.return_amount, 40.5);
  assert.equal(f.stored.items_return_total, 40.5);
  assert.equal(f.stored.items_return[0].returnArray.extraDiscount, 4.5);
  assert.equal(f.stored.sale_extra_discount, 9);
  assert.equal(f.stored.items[0].item_quantity, 2);
  assert.equal(saleContribution(f.stored, f.branch).entries[1].refundsMinor, 4050);
});

test('actual return rounding reconciles, including a fully discounted zero-value return', async () => {
  const rounded = await returned({ amount: 18.75, roundOff: true });
  assert.equal(rounded.result.data.return_amount, 18.75);
  assert.equal(saleContribution(rounded.stored, rounded.branch).entries[1].refundsMinor, 1875);
  assert.equal(itemSaleContribution(rounded.stored, rounded.branch).entries[1].refundsMinor, 1875);
  const free = await returned({ quantity: 1, returnedQuantity: 1, extra: 100, original: 0 });
  assert.equal(free.result.data.return_amount, 0);
  assert.equal(free.stored.items_return_total, 0);
  assert.equal(saleContribution(free.stored, free.branch).entries[1].refundsMinor, 0);
  assert.equal(
    itemSaleContribution(free.stored, free.branch).entries[1].quantities[0].returnedMilli,
    1000
  );
});

test('returning feet from a mixed pipe bill preserves the full length and restores metres exactly once', async () => {
  const license = new ObjectId(),
    branch = new ObjectId(),
    item = new ObjectId(),
    sale = new ObjectId();
  BaseModel.license = license;
  BaseModel.currentBranch = branch;
  BaseModel.loggedUser = new ObjectId();
  await db.collection('branches').insertOne({ _id: branch, license, currency: 'INR' });
  await db.collection('items').insertOne({
    _id: item,
    license,
    available_quantity: 10,
    company_price: 70,
    track_inventory: true,
  });
  const full = {
    line_id: 'full',
    item_id: String(item),
    item_name: 'Pipe',
    item_unit: 'length',
    item_quantity: 1,
    item_price: 550,
    total_amount: 550,
    tax: 0,
    tax_type: 'inclusive',
    unit_conversion: { unit: 'length', base_unit: 'm', factor: 6, whole_units: true },
  };
  const feet = {
    ...full,
    line_id: 'cut',
    item_unit: 'ft',
    item_quantity: 10,
    item_price: 32,
    total_amount: 320,
    unit_conversion: { unit: 'ft', base_unit: 'm', factor: 0.3048 },
  };
  await db.collection('sales').insertOne({
    _id: sale,
    license,
    branch_id: branch,
    date: new Date(),
    sale_process: 'Add',
    payment_status: 'Paid',
    sales_total: 870,
    items: [full, feet],
    items_return: [],
    items_return_total: 0,
  });
  const payload = {
    sales_id: String(sale),
    items: [full, { ...feet, item_quantity: 8, total_amount: 256 }],
    items_return: [{ ...feet, item_quantity: 2, total_amount: 64 }],
    print: false,
  };
  const result = await repository.returnSalesOrder(payload, {});
  assert.equal(result.status, true, JSON.stringify(result));
  const updated = await db.collection('sales').findOne({ _id: sale });
  assert.deepEqual(
    updated.items.map((x) => [x.line_id, x.item_unit, x.item_quantity]),
    [
      ['full', 'length', 1],
      ['cut', 'ft', 8],
    ]
  );
  assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 10.6096);
  await repository.returnSalesOrder(payload, {});
  assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 10.6096);
});


test('configured return cutoff refuses an old invoice before stock or refund writes', async () => {
  const outcome = await returned({ returnDays: 1 });
  assert.equal(outcome.result.status, false);
  assert.match(outcome.result.message, /outside this branch/);
  assert.equal(outcome.item.available_quantity, 10);
  assert.equal(outcome.stored.return_refund_lock, undefined);
  assert.equal(outcome.stored.return_refund_transactions, undefined);
});

for (const sameShift of [false, true]) {
  test(`refund interruption before drawer posting, same shift ${sameShift}`, async (t) => {
    const service = require('../src/services/business-return-register');
    const reserve = service.reserveRefund;
    let interrupted = false;
    t.mock.method(service, 'reserveRefund', async (...args) => {
      const drawer = await reserve(...args);
      if (!interrupted) drawer.finish = async () => {
        interrupted = true;
        throw new Error('Injected loss before refund posting');
      };
      return drawer;
    });
    const rows = db.collection('cashregister');
    const result = await returned({
      registerMode: 'valid',
      unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
      storedExtra: { payment_mode: 'Multi', multi_payment: { Cash: 80, Card: 120 } },
      async submit(payload, options) {
        const where = { _id: new ObjectId(payload.return_register_id) };
        const sale = { _id: new ObjectId(payload.sales_id) };
        const entry = { sales_id: sale._id, register_amount: 200, register_paymentmode: 'Multi', multi_payment: { Cash: 80, Card: 120 } };
        await rows.updateOne(where, { $set: { opening_float: 100, register_sales: sameShift ? [entry] : [] } });
        const first = await repository.returnSalesOrder(payload, options);
        assert.equal(interrupted, true);
        assert.equal(first.status, false);
        if (process.env.POSNIC_TEST_REPLICA !== '1') assert.match(first.message, /Do not refund again/);
        const retry = () => repository.returnSalesOrder(payload, options);
        const read = () => rows.findOne(where);
        const replica = process.env.POSNIC_TEST_REPLICA === '1';
        const RegisterRepository = require('../src/repositories/register.repository');
        const till = new RegisterRepository({
          branchId: BaseModel.currentBranch, licenseId: BaseModel.license,
          user: { _id: BaseModel.loggedUser, usertype: 'cashier' },
          getCollection: async (name) => db.collection(name),
          getSelectFields: () => ({}),
        });
        const close = (device = 'refund-till') => till.registercloseUpdate({
          cash_register_id: payload.return_register_id, lock_device_id: device,
        });
        if (replica) {
          assert.equal((await db.collection('sales').findOne(sale)).items_return.length, 0);
          assert.equal((await read()).refund_locks, undefined);
          assert.equal((await retry()).status, true);
        } else {
          assert.equal((await close('another-device')).statusCode, 409);
          assert.equal((await read()).refund_locks.length, 1);
          const sales = db.collection('sales');
          await sales.updateOne(sale, { $set: { refund_reconciliation_pending: { return_id: 'pending' } } });
          assert.equal((await close()).statusCode, 409);
          assert.equal((await read()).refund_locks.length, 1);
          await sales.updateOne(sale, { $unset: { refund_reconciliation_pending: '' } });
          const transaction = 'return_refund_transactions.0.cashregister_id';
          await sales.updateOne(sale, { $set: { [transaction]: String(new ObjectId()) } });
          assert.equal((await close()).statusCode, 409);
          assert.equal((await read()).refund_locks.length, 1);
          await sales.updateOne(sale, { $set: { [transaction]: payload.return_register_id } });
          if (sameShift) {
            await rows.updateOne(where, { $set: { 'register_sales.0.register_amount': 190 } });
            assert.equal((await close()).statusCode, 409);
            assert.equal((await read()).refund_locks.length, 1);
            await rows.updateOne(where, { $set: { 'register_sales.0.register_amount': 200 } });
          }
          const review = await close();
          assert.equal(review.statusCode, 409);
          assert.match(review.message, /refresh/i);
          assert.equal((await read()).register_status, 'Opened');
          assert.deepEqual((await read()).refund_postings[0].recovered_by, BaseModel.loggedUser);
        }
        assert.equal((await retry()).status, false);
        const saved = await read();
        assert.equal(saved.refund_locks.length, 0);
        assert.equal(saved.refund_postings.length, 1);
        assert.equal(saved.register_sales.length, 1);
        assert.deepEqual(saved.register_sales[0].multi_payment, sameShift ? { Cash: 40, Card: 60 } : { Cash: -40, Card: -60 });
        assert.equal((await db.collection('sales').findOne(sale)).items_return.length, 1);
        const closed = await close();
        assert.equal(closed.data.closing_expected, sameShift ? 140 : 60);
        return closed;
      },
    });
    assert.equal(result.item.available_quantity, 15);
  });
}

test('a refund writer overlaps close and loses its reply after publication', async (t) => {
  const service = require('../src/services/business-return-register');
  const reserve = service.reserveRefund;
  let review;
  const replica = process.env.POSNIC_TEST_REPLICA === '1';
  t.mock.method(service, 'reserveRefund', async (...args) => {
    const drawer = await reserve(...args);
    const finish = drawer.finish;
    drawer.finish = async (totals) => {
      if (!replica) {
        const RegisterRepository = require('../src/repositories/register.repository');
        const till = new RegisterRepository({
          branchId: BaseModel.currentBranch, licenseId: BaseModel.license,
          user: { _id: new ObjectId(), usertype: 'manager' },
          getCollection: async (name) => db.collection(name),
          getSelectFields: () => ({}),
        });
        const data = { cash_register_id: args[1].id, lock_device_id: 'manager' };
        const denied = await till.registercloseUpdate(data);
        if (denied.statusCode !== 409) throw new Error('manager reason required');
        review = await till.registercloseUpdate({ ...data, closing_reason: 'Review refund' });
      }
      await finish(totals);
      await finish(totals);
      if (!replica) throw new Error('Injected loss after publication');
    };
    return drawer;
  });
  const f = await returned({
    registerMode: 'valid',
    expectFailure: !replica,
    unitConversion: { unit: 'box', base_unit: 'piece', factor: 5, price: 100 },
    async submit(payload, options) {
      const first = await repository.returnSalesOrder(payload, options);
      if (!replica) {
        assert.equal(review?.statusCode, 409);
        assert.equal(first.statusCode, 409);
        assert.match(first.message, /Do not refund again/);
      }
      assert.equal((await repository.returnSalesOrder(payload, options)).statusCode, 409);
      return first;
    },
  });
  const saved = await db.collection('cashregister').findOne({ _id: new ObjectId(f.registerId) });
  assert.equal(saved.register_status, 'Opened');
  assert.equal(saved.refund_postings.length, 1);
  assert.equal(saved.register_sales.length, 1);
  if (!replica) assert.equal(saved.refund_postings[0].recovery_reason, 'Review refund');
  assert.equal(f.item.available_quantity, 15);
  assert.equal(f.stored.return_refund_transactions.length, 1);
});

test('coupon returns use the receipt and reconcile across visits down to the last cent', async () => {
  const original = await returned({
    amount: 100,
    quantity: 3,
    returnedQuantity: 1,
    original: 280,
    storedExtra: {
      coupon_code: 'QA25',
      coupon_discount_value: 20,
      coupon_discount: 20,
      coupon_pricing: { version: 1, currencyDigits: 2, discountMinor: 2000, lineDiscountMinor: [2000] },
    },
  });
  assert.equal(original.result.data.return_amount, 93.33);
  assert.equal(original.stored.items_total, 186.67);
  assert.equal(original.stored.items_return_total, 93.33);
  const finish = await repository.returnSalesOrder({
    sales_id: String(original.stored._id),
    items: [],
    items_return: [{ ...original.stored.items[0], item_quantity: 2, total_amount: 200 }],
    print: false,
  }, { deviceId: 'refund-till' });
  assert.equal(finish.status, true, finish.message);
  assert.equal(finish.data.return_amount, 186.67);
  const final = await db.collection('sales').findOne({ _id: original.stored._id });
  assert.equal(final.items_total, 0);
  assert.equal(final.items_return_total, 280);
  assert.equal(final.items_return.length, 2);
  assert.equal(final.coupon_pricing.paidMinor, 28000);
});

test('interrupted invoice reservation is retired only after its writer exits', async (t) => {
  const transactional = process.env.POSNIC_TEST_REPLICA === '1';
  const service = require('../src/services/business-return-register');
  const registers = db.collection('cashregister');
  const sales = db.collection('sales');
  const proto = require('mongodb').Collection.prototype;
  const write = proto.updateOne;
  let active;
  const recover = (row) => service.recoverRefund(
    { registers, sales }, row, row.refund_locks[0], BaseModel.loggedUser, 'Review invoice'
  );
  t.mock.method(proto, 'updateOne', async function (filter, update, ...args) {
    if (this.collectionName === 'sales' && update.$push?.return_refund_transactions) {
      const row = await registers.findOne({ 'refund_locks.invoice_id': filter._id });
      active = transactional ? row : await recover(row);
      throw new Error('Injected stop before invoice write');
    }
    return write.call(this, filter, update, ...args);
  });
  const f = await returned({ registerMode: 'valid', expectFailure: true });
  assert.equal(active, transactional ? null : false);
  const where = { _id: new ObjectId(f.registerId) };
  const row = await registers.findOne(where);
  if (transactional) {
    // Rollback retires an uncommitted reservation without cancellation.
    assert.equal(row.refund_locks?.length || 0, 0);
    assert.equal(row.refund_postings?.length || 0, 0);
    assert.equal(row.refund_cancellations?.length || 0, 0);
    assert.equal(f.stored.items_return.length, 0);
    assert.equal(f.stored.return_refund_lock, undefined);
    return;
  }
  assert.equal(row.refund_locks.length, 1);
  assert.equal(await recover(row), true);
  assert.equal(await recover(row), false);
  const saved = await registers.findOne(where);
  assert.equal(saved.refund_locks.length, 0);
  assert.equal(saved.refund_postings?.length || 0, 0);
  assert.equal(saved.refund_cancellations.length, 1);
  assert.equal(saved.refund_cancellations[0].recovery_reason, 'Review invoice');
  assert.equal(f.stored.items_return.length, 0);
});
for (const stage of ['invoice', 'invoice reply', 'stock', 'drawer', 'acknowledgement']) {
  const transactional = process.env.POSNIC_TEST_REPLICA === '1';
  test((transactional ? 'transactional' : 'standalone') + ' refund interruption at ' + stage, async (t) => {
    const proto = require('mongodb').Collection.prototype;
    const stockWrite = proto.findOneAndUpdate;
    if (stage === 'stock') t.mock.method(proto, 'findOneAndUpdate', async function (...args) {
      if (this.collectionName === 'items' && !injected) {
        injected = true;
        throw Error('Synthetic interruption at stock');
      }
      return stockWrite.apply(this, args);
    });
    const write = proto.updateOne;
    let injected = false, activeChecked = false;
    t.after(() => { proto.updateOne = write; });
    proto.updateOne = async function (filter, update, ...args) {
      const target = this.collectionName === 'sales' && update.$push?.return_refund_transactions
        ? 'invoice' : this.collectionName === 'items' ? 'stock'
        : this.collectionName === 'cashregister' && update.$push?.refund_postings
          ? 'drawer' : null;
      if (!injected && (stage === target || (stage === 'invoice reply' && target === 'invoice') || (stage === 'acknowledgement' && target === 'drawer'))) {
        injected = true;
        if (target === 'invoice') {
          const registers = db.collection('cashregister');
          const session = await registers.findOne({ 'refund_locks.invoice_id':filter._id });
          if (transactional) {
            // An independent reader cannot see the uncommitted reservation.
            assert.equal(session, null);
          } else {
            const active = await require('../src/services/business-return-register').recoverRefund(
              {registers, sales:this}, session, session.refund_locks[0], BaseModel.loggedUser, 'Writer active');
            assert.equal(active, false);
            assert.equal((await registers.findOne({_id:session._id})).refund_locks.length,1);
          }
          activeChecked = true;
        }
        if (stage === 'acknowledgement' || stage === 'invoice reply') await write.call(this, filter, update, ...args);
        throw Error('Synthetic interruption at ' + stage);
      }
      return write.call(this, filter, update, ...args);
    };
    let retry;
    const f = await returned({ registerMode: 'valid', interrupted: true,
      submit(payload, options) {
        retry = () => repository.returnSalesOrder(payload, options);
        return retry();
      },
      unitConversion: { unit: 'ft', base_unit: 'm', factor: 0.3048, price: 100 } });
    proto.updateOne = write;
    assert.ok(injected);
    if (stage.startsWith('invoice')) assert.ok(activeChecked);
    const registers = db.collection('cashregister');
    const key = { _id: new ObjectId(f.registerId) };
    const read = () => registers.findOne(key);
    const repo = new (require('../src/repositories/register.repository'))({
      branchId: BaseModel.currentBranch, licenseId: BaseModel.license,
      user: { _id: BaseModel.loggedUser, usertype: 'cashier' },
      getCollection: async name => db.collection(name),
    });
    const close = () => repo.registercloseUpdate({
      cash_register_id: f.registerId, lock_device_id: 'refund-till', closing_reason: 'Synthetic recovery'
    });
    if (transactional) {
      assert.equal(f.stored.items_return.length, 0);
      assert.equal(f.stored.return_refund_transactions?.length || 0, 0);
      assert.equal(f.stored.return_refund_lock, undefined);
      assert.equal(f.item.available_quantity, 10);
      const logs = () => db.collection('stocklogs').countDocuments({ view_item_id: f.item._id });
      assert.equal(await logs(), 0);
      const before = await read();
      assert.equal(before.refund_locks?.length || 0, 0);
      assert.equal(before.refund_postings?.length || 0, 0);
      const again = await retry();
      assert.equal(again.status, true, JSON.stringify(again));
      assert.equal((await retry()).statusCode, 409);
      const saved = await db.collection('sales').findOne({ _id: f.stored._id });
      assert.equal(saved.items_return.length, 1);
      assert.equal(saved.return_refund_transactions.length, 1);
      const item = await db.collection('items').findOne({ _id: f.item._id });
      assert.equal(item.available_quantity, 10.3048);
      assert.equal(await logs(), 1);
      const row = await read();
      assert.equal(row.refund_postings.length, 1);
      assert.equal(row.register_sales.length, 1);
      assert.equal(row.register_sales[0].register_amount, -100);
      assert.equal((await close()).data.closing_expected, -100);
      return;
    }
    if (stage === 'invoice') {
      assert.equal(f.stored.items_return.length, 0);
      assert.equal(f.item.available_quantity, 10);
      assert.equal((await close()).status, false);
      const row = await read();
      assert.equal(row.refund_locks.length, 0);
      assert.equal(row.refund_cancellations.length, 1);
      assert.equal(row.register_sales?.length || 0, 0);
      assert.equal((await close()).data.closing_expected, 0);
      return;
    }
    assert.equal(f.stored.items_return.length, 1);
    assert.equal(f.stored.return_refund_transactions.length, 1);
    assert.equal(f.result.statusCode, 409);
    if (stage === 'stock' || stage === 'invoice reply') {
      assert.equal(f.item.available_quantity, 10);
      const repeat = await repository.returnSalesOrder({sales_id:String(f.stored._id), items_return:f.stored.items, return_register_id:f.registerId}, {deviceId:'refund-till'});
      assert.equal(repeat.statusCode,409);
      assert.match(repeat.message,/unfinished refund/);
      assert.ok(f.stored.refund_reconciliation_pending);
      assert.equal((await close()).status, false);
      assert.equal((await read()).register_status, 'Opened');
      assert.equal((await read()).refund_locks.length, 1);
      return;
    }
    assert.equal(f.item.available_quantity, 10.3048);
    if (stage === 'drawer') {
      assert.equal((await close()).status, false);
      assert.equal((await read()).register_status, 'Opened');
    }
    const row = await read();
    assert.equal(row.refund_locks.length, 0);
    assert.equal(row.refund_postings.length, 1);
    assert.equal(row.register_sales.length, 1);
    assert.equal(row.register_sales[0].register_amount, -100);
    assert.equal((await close()).data.closing_expected, -100);
  });
}
