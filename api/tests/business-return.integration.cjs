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
  registerMode,
  expectFailure = false,
  submit = (payload, options) => repository.returnSalesOrder(payload, options),
  unitConversion,
  stockUnit = unitConversion?.base_unit,
  submittedReturnUnit,
  returnDays,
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
    .insertOne({ _id: branchId, license, currency: 'INR', time_zone: 'Asia/Kolkata', sales_return_days: returnDays });
  await db.collection('items').insertOne({
    _id: itemId,
    license,
    item_name: 'Test item',
    available_quantity: 10,
    company_price: 20,
    track_inventory: !!unitConversion,
    ...(stockUnit && { unit: stockUnit }),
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
  assert.equal(result.status, !expectFailure && returnDays === undefined && (!registerMode || registerMode === 'valid'), JSON.stringify(result));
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

test('unfinished exchanges cannot be refunded from either receipt', async () => {
  for (const storedExtra of [
    { exchange_origin: { completed: false } },
    { items_return: [{ returnArray: { exchange: { replacement_id: String(new ObjectId()) } } }] },
  ]) {
    const { result, stored, item } = await returned({ storedExtra, expectFailure: true });
    assert.equal(result.statusCode, 409);
    assert.equal(stored.items_return_total, 0);
    assert.equal(stored.return_refund_lock, undefined);
    assert.equal(stored.return_refund_transactions, undefined);
    assert.equal(item.available_quantity, 10);
  }
});

for (const stage of [1, 2]) {
  test('late exchange blocks refund at access check ' + stage, async () => {
    let checks = 0;
    const { stored, item, result } = await returned({
      expectFailure: true,
      async submit(payload, options) {
        const review = await repository.returnSalesOrder(payload, { ...options, preview: true });
        assert.equal(review.status, true);
        return repository.returnSalesOrder(payload, {
          ...options,
          expectedVersion: review.data.receipt_version,
          expectedRefund: review.data.return_amount,
          async beforeRefund() {
            if (++checks !== stage) return;
            const changed = await db.collection('sales').updateOne(
              { _id: new ObjectId(payload.sales_id), return_refund_lock: { $exists: stage === 2 } },
              { $set: { exchange_origin: { completed: false } } }
            );
            assert.equal(changed.modifiedCount, 1);
          },
        });
      },
    });
    assert.equal(checks, stage);
    assert.equal(result.statusCode, 409);
    assert.equal(stored.exchange_origin.completed, false);
    assert.equal(stored.return_refund_lock, undefined);
    assert.deepEqual(stored.items_return, []);
    assert.equal(stored.return_refund_transactions, undefined);
    assert.equal(item.available_quantity, 10);
  });
}

for (const [sameDrawer, quantity] of [
  [false, 2],
  [true, 2],
  [true, 1],
]) {
  test(
    'native cash exchange records one stock and drawer movement after a lost response, same drawer ' +
      sameDrawer +
      ', units ' +
      quantity,
    async () => {
      const replacement = new ObjectId();
      const request = String(new ObjectId());
      const money = { currencyCode: 'INR', currencyDigits: 2 };
      const amounts = { credit: 100, price: 125, direction: 'collect', difference: 25 };
      let exchange, post;
      const f = await returned({
        registerMode: 'valid',
        quantity,
        unitConversion: { unit: 'kg', base_unit: 'kg', factor: 1 },
        storedExtra: { sales_id: 'EX-001', ...money, multi_payment: { Cash: quantity * 100 } },
        async submit(payload, options) {
          const source = new ObjectId(payload.sales_id);
          const sale = await db.collection('sales').findOne({ _id: source });
          // The fixture sets the authenticated user when it opens the drawer.
          await db
            .collection('sales')
            .updateOne({ _id: source }, { $set: { user_id: BaseModel.loggedUser } });
          if (sameDrawer) {
            await db.collection('cashregister').updateOne(
              { _id: new ObjectId(payload.return_register_id) },
              {
                $set: {
                  register_sales: [
                    {
                      sales_id: source,
                      register_paymentmode: 'Cash',
                      register_amount: quantity * 100,
                    },
                  ],
                },
              },
            );
          }
          const service = require('../src/services/sale.service');
          const review = await service.returnSalesOrder(payload, { ...options, preview: true });
          assert.equal(review.status, true);
          const { receipt_version: version, expected_return_count: count } = review.data;
          exchange = {
            license: sale.license,
            branch_id: sale.branch_id,
            source,
            actor: BaseModel.loggedUser,
            register: payload.return_register_id,
            replacement,
            request,
            ...money,
            ...amounts,
            version,
            count,
          };
          post = (changes = {}) =>
            service.returnSalesOrder(
              { ...payload, expected_return_count: count },
              {
                ...options,
                expectedVersion: version,
                expectedRefund: 100,
                beforeRefund: async () => {},
                tillReturnRequestId: changes.request || request,
                cashExchange: { ...exchange, ...changes },
              },
            );
          for (const bad of [
            { source: replacement },
            { actor: new ObjectId() },
            { currencyDigits: 3 },
            { price: 124 },
            { count: 1 },
            { register: String(new ObjectId()) },
            { version: 'stale' },
            { branch_id: new ObjectId() },
            { replacement: source },
          ]) {
            const denied = await post(bad);
            assert.equal(denied.statusCode, 409, JSON.stringify(bad));
          }
          let checks = 0;
          const raced = await service.returnSalesOrder(
            { ...payload, expected_return_count: count },
            {
              ...options,
              expectedVersion: version,
              expectedRefund: 100,
              tillReturnRequestId: request,
              cashExchange: exchange,
              async beforeRefund() {
                if (++checks === 2)
                  await db
                    .collection('sales')
                    .updateOne({ _id: source }, { $set: { user_id: new ObjectId() } });
              },
            },
          );
          assert.equal(checks, 2);
          assert.equal(raced.statusCode, 409);
          await db
            .collection('sales')
            .updateOne({ _id: source }, { $set: { user_id: BaseModel.loggedUser } });
          const attempts = await Promise.all([post(), post()]);
          assert.equal(attempts.filter((a) => a.status).length, 1, JSON.stringify(attempts));
          assert.equal(attempts.find((a) => !a.status).statusCode, 409);
          const saved = await db.collection('sales').findOne({ _id: source });
          assert.equal(
            saved.items_return[0].returnArray.exchange?.replacement_id,
            String(replacement),
          );
          // Discard response data. Retry only from the saved identity.
          return { status: true };
        },
      });
      assert.equal(f.item.available_quantity, 11);
      const register = db.collection('cashregister');
      const active = { _id: new ObjectId(f.registerId) };
      const drawer = await register.findOne(active);
      assert.equal(drawer.refund_postings.length, 1);
      assert.equal(drawer.register_sales.length, 1);
      assert.equal(
        drawer.register_sales[0].register_amount,
        sameDrawer ? (quantity - 1) * 100 : -100,
      );
      const movements = () =>
        db.collection('stocklogs').find({ view_item_id: f.item._id }).toArray();
      const logs = await movements();
      assert.equal(logs.length, 1);
      assert.equal(logs[0].process, 'Return Sale');
      const { readCashReturn } = require('../src/services/till-exchange-links');
      const recover = (changes) => readCashReturn(db, { ...exchange, ...changes });
      const recovered = await Promise.all([recover(), recover(), recover()]);
      const row = f.stored.items_return[0].returnArray;
      const origin = {
        sale_id: String(f.stored._id),
        number: 'EX-001',
        return_id: row.returnId,
        return_object_id: String(row.returnObjId),
        ...amounts,
        completed: false,
      };
      for (const value of recovered) assert.deepEqual(value, origin);
      for (const changes of [
        { actor: new ObjectId() },
        { request: String(new ObjectId()) },
        { license: new ObjectId() },
        { branch_id: new ObjectId() },
        { register: String(new ObjectId()) },
        { replacement: new ObjectId() },
        { version: 'different' },
        { count: 1 },
        { difference: 24 },
        { currencyCode: 'USD' },
      ]) {
        assert.equal(await recover(changes), null);
      }
      for (const attempt of await Promise.all([
        post(),
        post({ request: String(new ObjectId()), replacement: new ObjectId() }),
      ])) {
        assert.equal(attempt.status, false);
        assert.equal(attempt.statusCode, 409);
      }
      assert.deepEqual(await db.collection('sales').findOne({ _id: f.stored._id }), f.stored);
      assert.deepEqual(await db.collection('items').findOne({ _id: f.item._id }), f.item);
      assert.deepEqual(await register.findOne(active), drawer);
      assert.deepEqual(await movements(), logs);
      const bills = db.collection('sales');
      for (const fields of [
        { 'return_refund_transactions.0.drawer_settlement.id': new ObjectId() },
        { 'items_return.0.returnArray.exchange.completed': true },
        { 'items_return.0.returnArray.exchange.replacement_id': String(new ObjectId()) },
        { refund_reconciliation_pending: { return_id: row.returnId } },
        { register_review_required: true },
      ]) {
        await bills.updateOne({ _id: f.stored._id }, { $set: fields });
        assert.equal(await recover(), null);
        await bills.replaceOne({ _id: f.stored._id }, f.stored);
      }
      assert.deepEqual(await recover(), origin);
      await register.updateOne(active, { $set: { 'register_sales.0.register_amount': 99 } });
      assert.equal(await recover(), null);
      await register.updateOne(active, {
        $set: { register_sales: drawer.register_sales, 'refund_postings.0.amount': 99 },
      });
      assert.equal(await recover(), null);
    },
  );
}

test('wallet refund refuses a changed drawer tender before reserving the register', async () => {
  const { reserveRefund } = require('../src/services/business-return-register');
  const invoice = { _id: new ObjectId(), license: new ObjectId(), branch_id: new ObjectId(),
    sales_total: 40, items_return_total: 0, payment_status: 'Paid', payment_mode: 'Wallet, Cash',
    wallet_amount: 25, multi_payment: { Wallet: 25, Cash: 15 } };
  const id = new ObjectId(), actor = new ObjectId();
  const registers = db.collection('cashregister');
  const session = { _id: id, license: invoice.license, branch_id: invoice.branch_id, register_status: 'Opened',
    current_user_id: actor, lock_device_id: 'test', register_sales: [{ sales_id: invoice._id,
      register_amount: 40, register_paymentmode: 'Wallet, Cash', multi_payment: { Wallet: 15, Cash: 25 } }] };
  await registers.insertOne(session);
  await assert.rejects(reserveRefund(db, { id, invoice, actor, device: 'test', amount: 20,
    digits: 2, returnId: 'R1', at: new Date() }), { status: 409 });
  assert.deepEqual(await registers.findOne({ _id: id }), session);
});

test('wallet allocation conserves each tender at every supported decimal precision', () => {
  const { registerRefundAllocation } = require('../src/services/register-return-balance');
  const { toMinor, fromMinor } = require('../src/utils/currency');
  for (const digits of [0, 1, 2, 3, 4]) {
    const money = { currencyDigits: digits };
    const major = units => fromMinor(units, money);
    const minor = value => toMinor(value, money);
    for (const wallet of [1, 33, 50, 99, 100]) {
      const invoice = { sales_total: major(100), payment_status: 'Paid',
        wallet_amount: major(wallet), multi_payment: wallet === 100
          ? { Wallet: major(100) } : { Wallet: major(wallet), Cash: major(100 - wallet) } };
      let remaining = wallet;
      for (let prior = 0; prior < 100; prior++) {
        invoice.items_return_total = major(prior);
        const { allocation, after } = registerRefundAllocation(invoice, major(1), digits);
        assert.equal(minor(allocation.Wallet) + minor(allocation.Cash ?? 0), 1);
        assert.ok(allocation.Wallet >= 0 && (allocation.Cash ?? 0) >= 0);
        remaining -= minor(allocation.Wallet);
        assert.equal(minor(after.multi_payment.Wallet), remaining);
        assert.equal(minor(after.register_amount), 99 - prior);
      }
      assert.equal(remaining, 0);
    }
  }
});

test('wallet split returns reconcile across three visits on original and later shifts', async () => {
  const { reserveRefund } = require('../src/services/business-return-register');
  const { registerRefundAllocation } = require('../src/services/register-return-balance');
  const { tally } = require('../src/helpers/register-tally');
  const registers = db.collection('cashregister');
  for (const sameShift of [true, false]) {
    const invoice = { _id: new ObjectId(), license: new ObjectId(), branch_id: new ObjectId(),
      sales_total: 10.01, items_return_total: 0, payment_status: 'Paid', payment_mode: 'Wallet, Cash',
      wallet_amount: 6.25, multi_payment: { Wallet: 6.25, Cash: 3.76 } };
    const id = new ObjectId(), actor = new ObjectId();
    const original = { sales_id: invoice._id, register_amount: invoice.sales_total,
      register_paymentmode: invoice.payment_mode, multi_payment: invoice.multi_payment };
    await registers.insertOne({ _id: id, license: invoice.license, branch_id: invoice.branch_id,
      register_status: 'Opened', current_user_id: actor, lock_device_id: 'test',
      opening_float: 100, register_sales: sameShift ? [original] : [] });
    const visits = [
      [3.33, 3.33, 2.08, 1.25],
      [3.33, 6.66, 2.08, 1.25],
      [3.35, 10.01, 2.09, 1.26],
    ];
    let cash = sameShift ? 10376 : 10000;
    let wallet = sameShift ? 625 : 0;
    for (const [amount, cumulative, credit, payout] of visits) {
      const { allocation } = registerRefundAllocation(invoice, amount, 2);
      assert.deepEqual(allocation, { Wallet: credit, Cash: payout });
      const drawer = await reserveRefund(db, { id, invoice, actor, device: 'test', amount,
        digits: 2, returnId: 'R' + cumulative, at: new Date() });
      await drawer.finish({ items_return_total: cumulative,
        sale_process: cumulative === 10.01 ? 'FullReturn' : 'PartialReturn' });
      invoice.items_return_total = cumulative;
      const session = await registers.findOne({ _id: id });
      const totals = tally(session, { currencyDigits: 2 });
      cash -= Math.round(payout * 100);
      wallet -= Math.round(credit * 100);
      assert.equal(totals.get('cash'), cash);
      assert.equal(totals.get('wallet'), wallet);
      assert.deepEqual(session.refund_locks, []);
    }
    assert.equal((await registers.findOne({ _id: id })).refund_postings.length, 3);
  }
});

test('reviewed refund stops if the wallet debit changes after the return lock', async () => {
  let checks = 0;
  const { stored, item, result } = await returned({
    expectFailure: true,
    storedExtra: { wallet_amount: 0, payment_pending: 0, multi_payment: { Cash: 200 } },
    async submit(payload, options) {
      const review = await repository.returnSalesOrder(payload, { ...options, preview: true });
      assert.equal(review.status, true);
      return repository.returnSalesOrder(payload, {
        ...options,
        expectedVersion: review.data.receipt_version,
        expectedRefund: review.data.return_amount,
        async beforeRefund() {
          if (++checks !== 2) return;
          const changed = await db.collection('sales').updateOne(
            { _id: new ObjectId(payload.sales_id), return_refund_lock: { $exists: true } },
            { $set: { wallet_amount: 25 } }
          );
          assert.equal(changed.modifiedCount, 1);
        },
      });
    },
  });
  assert.equal(checks, 2);
  assert.equal(result.statusCode, 409);
  assert.equal(stored.wallet_amount, 25);
  assert.deepEqual(stored.items_return, []);
  assert.equal(stored.return_refund_transactions, undefined);
  assert.equal(stored.return_refund_lock, undefined);
  assert.equal(item.available_quantity, 10);
});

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
  assert.equal(refund.cashregister_id, registerId);
});

test('a changed or missing stock unit refuses a refund without consuming the sale', async () => {
  for (const stockUnit of ['g', null]) {
    const f = await returned({
      unitConversion: { unit: 'kg', base_unit: 'kg', factor: 1 },
      stockUnit,
      expectFailure: true,
    });
    assert.equal(f.result.statusCode, 409);
    assert.equal(f.result.data.measurementChanged, true);
    assert.equal(f.item.available_quantity, 10);
    assert.equal(f.stored.items[0].item_quantity, 2);
    assert.equal(f.stored.return_refund_lock, undefined);
    assert.equal(f.stored.return_refund_transactions?.length || 0, 0);
  }
});

test('a stock unit change after review cannot post a movement in the new unit', async () => {
  const request = new ObjectId().toHexString();
  let checks = 0;
  const f = await returned({
    unitConversion: { unit: 'kg', base_unit: 'kg', factor: 1 },
    expectFailure: true,
    async submit(payload, options) {
      const review = await repository.returnSalesOrder(payload, { ...options, preview: true });
      assert.equal(review.data.items[0].unit, 'kg');
      return repository.returnSalesOrder(payload, {
        ...options,
        expectedVersion: review.data.receipt_version,
        expectedRefund: review.data.return_amount,
        tillReturnRequestId: request,
        async beforeRefund() {
          if (++checks !== 2) return;
          const changed = await db.collection('items').updateOne(
            { _id: new ObjectId(payload.items_return[0].item_id), unit: 'kg' },
            { $set: { unit: 'g' } }
          );
          assert.equal(changed.modifiedCount, 1);
        },
      });
    },
  });
  assert.equal(checks, 2);
  assert.equal(f.item.available_quantity, 10);
  assert.equal(f.item.unit, 'g');
  assert.equal(f.stored.return_refund_lock, undefined);
  if (process.env.POSNIC_TEST_REPLICA === '1') {
    assert.equal(f.result.statusCode, 409);
    assert.equal(f.stored.return_refund_transactions?.length || 0, 0);
    assert.equal(f.stored.refund_reconciliation_pending, undefined);
  } else {
    assert.equal(f.result.statusCode, 503);
    assert.equal(f.stored.return_refund_transactions.length, 1);
    assert.equal(f.stored.return_refund_transactions[0].till_request_id, request);
    assert.ok(f.stored.refund_reconciliation_pending);
  }
});

test('a full pack cannot be split by a refund, even without a stock movement', async () => {
  const unitConversion = { unit: 'box', base_unit: 'piece', factor: 5, whole_units: true };
  for (const mode of ['tracked', 'untracked', 'damaged']) {
    const f = await returned({
      unitConversion,
      returnedQuantity: 0.5,
      expectFailure: true,
      async submit(payload, options) {
        const [line] = payload.items_return;
        line.unit_conversion = { ...unitConversion, whole_units: false };
        if (mode === 'untracked') {
          await db.collection('items').updateOne(
            { _id: new ObjectId(line.item_id) }, { $set: { track_inventory: false } }
          );
        }
        if (mode === 'damaged') line.refund_condition = 'damaged';
        const preview = await repository.returnSalesOrder(payload, { ...options, preview: true });
        assert.equal(preview.statusCode, 400);
        assert.equal(preview.data.whole, true);
        return repository.returnSalesOrder(payload, options);
      },
    });
    assert.equal(f.result.statusCode, 400);
    assert.equal(f.item.available_quantity, 10);
    assert.equal(f.stored.items[0].item_quantity, 2);
    assert.equal(f.stored.return_refund_lock, undefined);
    assert.equal(f.stored.return_refund_transactions?.length || 0, 0);
  }
});

test('an integer purchase by weight still allows a fractional return', async () => {
  const f = await returned({
    unitConversion: { unit: 'kg', base_unit: 'kg', factor: 1 },
    quantity: 2, returnedQuantity: 0.125,
  });
  assert.equal(f.item.available_quantity, 10.125);
  assert.equal(f.stored.items[0].item_quantity, 1.875);
  assert.equal(f.stored.items_return_total, 12.5);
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

test('item refunds preserve a staff tip collected on the original bill without refunding it twice', async () => {
  const registers = db.collection('cashregister');
  const RegisterRepository = require('../src/repositories/register.repository');
  for (const returnedQuantity of [1, 2]) {
    for (const sameShift of [true, false]) {
      const original = { payment_mode: 'Cash', tip_amount: 15, tip_in_total: true,
        cash_received: 250, change_due: 35, multi_payment: { Cash: 215 } };
      const f = await returned({
        registerMode: 'valid', returnedQuantity, storedExtra: original,
        async submit(payload, options) {
          const entry = { sales_id: new ObjectId(payload.sales_id), register_amount: 215,
            register_paymentmode: 'Cash', multi_payment: original.multi_payment };
          await registers.updateOne({ _id: new ObjectId(payload.return_register_id) },
            { $set: { opening_float: 300, register_sales: sameShift ? [entry] : [] } });
          return repository.returnSalesOrder(payload, options);
        },
      });
      const journal = await registers.findOne({ _id: new ObjectId(f.registerId) });
      const refund = returnedQuantity * 100;
      assert.equal(f.stored.items_return_total, refund);
      assert.equal(f.stored.tip_amount, 15);
      assert.equal(journal.register_sales.length, 1);
      const balance = (sameShift ? 215 : 0) - refund;
      assert.equal(journal.register_sales[0].register_amount, balance);
      assert.deepEqual(journal.register_sales[0].multi_payment, { Cash: balance });
      const till = new RegisterRepository({
        branchId: BaseModel.currentBranch, licenseId: BaseModel.license,
        user: { _id: BaseModel.loggedUser, usertype: 'cashier' },
        getCollection: async (name) => db.collection(name),
        getSelectFields: () => ({}),
      });
      const closed = await till.registercloseUpdate({
        cash_register_id: f.registerId, lock_device_id: 'refund-till',
      });
      assert.equal(closed.data.closing_expected, 300 + balance);
    }
  }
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
    unit: 'm',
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

test('wallet return credits only the original share and rolls back an interrupted refund', async () => {
  const replica = process.env.POSNIC_TEST_REPLICA === '1';
  const customer_id = new ObjectId();
  const unit = { currencyCode: 'INR', currencyDigits: 2 };
  const share = { Wallet: 62.5, Cash: 37.5 };
  const { stored, result } = await returned({
    registerMode: 'valid',
    expectFailure: !replica,
    storedExtra: { ...unit, customer_id, wallet_amount: 125, payment_mode: 'Wallet, Cash',
      multi_payment: { Wallet: 125, Cash: 75 } },
    async submit(payload, options) {
      const license = BaseModel.license, branch_id = BaseModel.currentBranch;
      const sale_id = new ObjectId(payload.sales_id);
      const ledger = db.collection('transaction');
      const customers = db.collection('customers');
      const scope = { license, branch_id, customer_id, ...unit, wallet_unit_v1: true };
      await db.collection('branches').updateOne({ _id: branch_id }, { $set: { module_credit_enable: true } });
      await customers.insertOne({ _id: customer_id, license, branch_id, balance: 0 });
      const deposit = await ledger.insertOne({ ...scope, type: 'in', amount: 125 });
      await ledger.insertOne({ ...scope, type: 'out', sale_id, amount: 125, pending: 0, sale_total: 200 });
      const preview = await repository.returnSalesOrder(payload, { ...options, preview: true });
      assert.equal(preview.status, true);
      const reviewed = { ...options, expectedVersion: preview.data.receipt_version,
        expectedRefund: 100, beforeRefund: async () => {}, walletReview: share };
      const submit = overrides => repository.returnSalesOrder(payload, { ...reviewed, ...overrides });
      async function verifyZero() {
        assert.equal((await customers.findOne({ _id: customer_id })).balance, 0);
        assert.equal(await ledger.countDocuments({ sale_id }), 1);
        const sale = await db.collection('sales').findOne({ _id: sale_id });
        assert.equal(sale.items_return.length, 0);
        assert.ok(!sale.return_refund_lock);
        assert.equal((await db.collection('items').findOne({ license })).available_quantity, 10);
        const drawer = await db.collection('cashregister').findOne({ license, register_status: 'Opened' });
        assert.equal(drawer.refund_postings?.length || 0, 0);
      }
      if (!replica) {
        const failed = await submit();
        assert.equal(failed.statusCode, 409);
        await verifyZero();
        return failed;
      }
      for (const overrides of [{ walletReview: { Wallet: 100, Cash: 0 } }, { beforeRefund: undefined }]) {
        assert.equal((await submit(overrides)).statusCode, 409);
        await verifyZero();
      }
      for (const currencyCode of [null, 'USD']) {
        await ledger.updateOne({ _id: deposit.insertedId }, { $set: { currencyCode } });
        assert.equal((await submit()).statusCode, 409);
        await verifyZero();
      }
      await ledger.updateOne({ _id: deposit.insertedId }, { $set: unit });
      let staged;
      const failed = await submit({ async recordRefundAudit(data, { session }) {
        staged = (await customers.findOne({ _id: customer_id }, { session })).balance;
        throw new Error('Interrupted before audit');
      } });
      assert.equal(staged, 62.5, JSON.stringify(failed));
      assert.equal(failed.statusCode, 503);
      await verifyZero();
      const posted = await submit();
      assert.equal(posted.status, true, JSON.stringify(posted));
      assert.equal((await submit()).status, false);
      assert.equal((await customers.findOne({ _id: customer_id })).balance, 62.5);
      assert.equal(await ledger.countDocuments({ sale_id, type: 'in' }), 1);
      const next = { ...payload, items: [], expected_return_count: 1 };
      const second = await repository.returnSalesOrder(next, { ...options, preview: true });
      assert.equal(second.status, true, JSON.stringify(second));
      const finish = () => repository.returnSalesOrder(next, {
        ...reviewed, expectedVersion: second.data.receipt_version,
      });
      const credit = { sale_id, type: 'in' };
      await ledger.updateOne(credit, { $set: { return_id: 'wrong' } });
      assert.equal((await finish()).statusCode, 409);
      await ledger.updateOne(credit, { $set: { return_id: posted.data.return_id } });
      const attempts = await Promise.all([finish(), finish()]);
      assert.equal(attempts.filter(x => x.status).length, 1, JSON.stringify(attempts));
      assert.equal(attempts.find(x => !x.status).statusCode, 409);
      assert.equal((await customers.findOne({ _id: customer_id })).balance, 125);
      assert.equal(await ledger.countDocuments(credit), 2);
      return posted;
    },
  });
  if (replica) {
    assert.deepEqual(stored.items_return[0].returnArray.refund_allocation, share);
    assert.deepEqual(stored.return_refund_transactions[0].refund_allocation, share);
    assert.deepEqual(result.data.refund_allocation, share);
  }
});

for (const failure of ['none', 'before-drawer', 'before-credit', 'before-closed', 'after-credit', 'after-balance']) {
  test('standalone wallet and drawer recovery ' + failure, {
    skip: process.env.POSNIC_TEST_REPLICA === '1',
  }, async t => {
    const customer_id = new ObjectId();
    const unit = { currencyCode: 'INR', currencyDigits: 2 };
    const share = { Wallet: 62.5, Cash: 37.5 };
    const { stored } = await returned({
      registerMode: 'valid', expectFailure: failure !== 'none',
      storedExtra: { ...unit, customer_id, wallet_amount: 125, payment_mode: 'Wallet, Cash',
        multi_payment: { Wallet: 125, Cash: 75 } },
      async submit(payload, options) {
        const license = BaseModel.license, branch_id = BaseModel.currentBranch;
        const sale_id = new ObjectId(payload.sales_id);
        const ledger = db.collection('transaction');
        const customers = db.collection('customers');
        const scope = { license, branch_id, customer_id, ...unit, wallet_unit_v1: true };
        await db.collection('branches').updateOne({ _id: branch_id }, { $set: { module_credit_enable: true } });
        await customers.insertOne({ _id: customer_id, license, branch_id, balance: 0 });
        await ledger.insertOne({ ...scope, type: 'in', amount: 125 });
        await ledger.insertOne({ ...scope, type: 'out', sale_id, amount: 125, pending: 0, sale_total: 200 });
        const preview = await repository.returnSalesOrder(payload, { ...options, preview: true });
        assert.equal(preview.status, true);
        const requestId = new ObjectId().toHexString();
        const params = { saleId: sale_id, license, branchId: branch_id, actor: BaseModel.loggedUser,
          registerId: payload.return_register_id, requestId };
        const method = ['after-balance', 'before-drawer'].includes(failure) ? 'updateOne' : 'insertOne';
        const proto = Object.getPrototypeOf(ledger);
        const native = proto[method];
        let interrupted = false;
        const hook = t.mock.method(proto, method, async function(...args) {
          if (failure !== 'none' && !interrupted && (method === 'insertOne'
              ? this.collectionName === 'transaction' && args[0].type === 'in'
              : failure === 'before-drawer'
                ? this.collectionName === 'cashregister' && args[1].$push?.refund_postings
                : this.collectionName === 'customers' && args[1].$set?.balance === 62.5)) {
            interrupted = true;
            if (!failure.startsWith('before-')) await native.apply(this, args);
            throw Error('Simulated interrupted wallet return');
          }
          return native.apply(this, args);
        });
        const result = await repository.returnSalesOrder(payload, {
          ...options, expectedVersion: preview.data.receipt_version, expectedRefund: 100,
          beforeRefund: async () => {}, walletReview: share, tillReturnRequestId: requestId,
        });
        hook.mock.restore();
        const close = (manager = false, device = 'refund-till') => {
          const RegisterRepository = require('../src/repositories/register.repository');
          const till = new RegisterRepository({
            branchId: branch_id, licenseId: license,
            user: manager ? { _id: new ObjectId(), usertype: 'manager' } : { _id: params.actor, usertype: 'cashier' },
            getCollection: async name => db.collection(name), getSelectFields: () => ({}),
          });
          return till.registercloseUpdate({ cash_register_id: params.registerId, lock_device_id: device,
            closing_reason: 'Shift end' });
        };
        const recover = overrides => require('../src/services/credit-return').finishReturn(db, { ...params, ...overrides });
        if (failure !== 'none') {
          assert.equal(interrupted, true, JSON.stringify(result));
          assert.equal(result.status, false);
          const pending = await db.collection('sales').findOne({ _id: sale_id });
          assert.equal(pending.refund_reconciliation_pending.wallet_ready, true);
          assert.equal(await ledger.countDocuments({ sale_id, type: 'in' }), failure.startsWith('before-') ? 0 : 1);
          assert.equal((await customers.findOne({ _id: customer_id })).balance, failure === 'after-balance' ? 62.5 : 0);
          for (const invalid of [{ actor: new ObjectId() }, { requestId: 'different' },
            { registerId: null }, { branchId: new ObjectId() }, { license: new ObjectId() }])
            await assert.rejects(recover(invalid), { status: 409 });
          if (failure === 'before-drawer') {
            await assert.rejects(recover(), { status: 409 });
            const registers = db.collection('cashregister');
            const session = await registers.findOne({ _id: new ObjectId(params.registerId) });
            const { recoverRefund } = require('../src/services/business-return-register');
            const publish = () => recoverRefund({ registers, sales: db.collection('sales') },
              session, session.refund_locks[0], params.actor, 'test');
            assert.equal(await publish(), true);
            assert.equal(await publish(), true);
            assert.equal(await ledger.countDocuments({ sale_id, type: 'in' }), 0);
          }
          const foreign = await close(false, 'unrelated-till');
          assert.equal(foreign.statusCode, 409);
          assert.doesNotMatch(foreign.message, /wallet/i);
          for (const manager of [false, true]) {
            const denied = await close(manager);
            assert.equal(denied.statusCode, 409, JSON.stringify(denied));
            assert.match(denied.message, /wallet/i);
          }
          assert.equal((await db.collection('cashregister').findOne({
            _id: new ObjectId(params.registerId),
          })).register_status, 'Opened');
          if (failure === 'after-credit') {
            const sales = db.collection('sales');
            const lock = { token: 'abandoned', signature: pending.return_refund_transactions[0].signature,
              locked_at: new Date(), locked_by: params.actor };
            await sales.updateOne({ _id: sale_id }, { $set: { return_refund_lock: lock } });
            await assert.rejects(recover(), { status: 409 });
            lock.locked_at = new Date(Date.now() - 121000);
            await sales.updateOne({ _id: sale_id }, { $set: { return_refund_lock: {
              ...lock, locked_by: new ObjectId(),
            } } });
            await assert.rejects(recover(), { status: 409 });
            await sales.updateOne({ _id: sale_id }, { $set: { return_refund_lock: lock } });
          }
          if (failure === 'before-closed') {
            // Legacy state: the previous version let the shift close even
            // though its drawer had posted and the customer credit had not.
            const registers = db.collection('cashregister');
            const key = { _id: new ObjectId(params.registerId) };
            const register_id = new ObjectId();
            const common = { register_id, ...unit, current_user_id: params.actor, license, branch_id,
              lock_device_id: 'refund-till' };
            await db.collection('sales').updateOne({ _id: sale_id }, { $set: { user_id: params.actor } });
            await registers.updateOne(key, { $set: { ...common, register_status: 'Closed',
              register_closedate: new Date(), closing_expected: -37.5 } });
            const previous = await registers.findOne(key);
            const current = { ...common, _id: new ObjectId(), register_status: 'Opened',
              register_opendate: new Date(), opening_float: 100 };
            await registers.insertOne(current);
            const fromNext = { registerId: current._id, earlierDevice: 'refund-till' };
            await assert.rejects(recover(), { status: 409 });
            await assert.rejects(recover({ ...fromNext, earlierDevice: 'other-device' }), { status: 409 });
            for (const patch of [{ register_status: 'Opened' }, { register_id: new ObjectId() },
              { currencyCode: 'USD' }, { current_user_id: new ObjectId() }, { _syncMeta: { src: 'remote' } },
              { register_closedate: new Date(0) }, { refund_postings: [] }]) {
              await registers.updateOne(key, { $set: patch });
              await assert.rejects(recover(fromNext), { status: 409 });
              await registers.replaceOne(key, previous);
            }
            assert.equal(await ledger.countDocuments({ sale_id, type: 'in' }), 0);
            const finished = await recover(fromNext);
            assert.equal(finished.earlierShift, true);
            assert.deepEqual(finished.refund_allocation, share);
            await assert.rejects(recover(fromNext), { status: 409 });
            assert.deepEqual(await registers.findOne(key), previous);
            assert.deepEqual(await registers.findOne({ _id: current._id }), current);
            assert.equal(await ledger.countDocuments({ sale_id, type: 'in' }), 1);
            assert.equal((await customers.findOne({ _id: customer_id })).balance, 62.5);
            return result;
          }
          const recovered = await recover();
          assert.deepEqual(recovered.refund_allocation, share);
        } else assert.equal(result.status, true, JSON.stringify(result));
        await assert.rejects(recover(), { status: 409 });
        assert.equal(await ledger.countDocuments({ sale_id, type: 'in' }), 1);
        assert.equal((await customers.findOne({ _id: customer_id })).balance, 62.5);
        const drawer = await db.collection('cashregister').findOne({ _id: new ObjectId(params.registerId) });
        assert.equal(drawer.refund_postings.length, 1);
        assert.equal(drawer.refund_locks.length, 0);
        const closed = await close();
        assert.equal(closed.status, true, JSON.stringify(closed));
        assert.equal(closed.data.closing_expected, -37.5);
        return result;
      },
    });
    assert.equal(stored.items_return.length, 1);
    assert.equal(stored.return_refund_lock, undefined);
    assert.equal(stored.refund_reconciliation_pending, undefined);
  });
}

test('close refuses a refund posting published after the shift was read', async () => {
  const RegisterRepository = require('../src/repositories/register.repository');
  const branchId = new ObjectId(), licenseId = new ObjectId(), actor = new ObjectId();
  const registers = db.collection('cashregister');
  const { insertedId } = await registers.insertOne({
    branch_id: branchId, license: licenseId, current_user_id: actor, register_status: 'Opened',
    lock_device_id: 'till-journal', opening_float: 50, register_sales: [],
  });
  const scope = { _id: insertedId };
  let reads = 0;
  const till = new RegisterRepository({
    branchId, licenseId, user: { _id: actor, usertype: 'cashier' },
    getCollection: async name => {
      if (name === 'sales') reads++;
      return db.collection(name);
    },
    getSelectFields: () => ({}),
  });
  const post = { invoice_id: new ObjectId(), refund_id: 'RFS' + new ObjectId() };
  let changed = false;
  const getCollection = till.model.getCollection;
  till.model.getCollection = async name => {
    if (name !== 'cashregister') return getCollection(name);
    return {
      findOne: filter => registers.findOne(filter),
      async updateOne(filter, update) {
        if (!changed) {
          changed = true;
          await registers.updateOne(scope, { $push: { refund_postings: post } });
        }
        return registers.updateOne(filter, update);
      },
    };
  };
  const close = () => till.registercloseUpdate({
    cash_register_id: String(insertedId), lock_device_id: 'till-journal',
  });
  assert.equal((await close()).statusCode, 409);
  assert.equal(changed, true);
  assert.equal(reads, 0);
  assert.equal((await registers.findOne(scope)).register_status, 'Opened');
  // A different shift's pending return for the same receipt cannot block this one.
  await db.collection('sales').insertOne({
    _id: post.invoice_id, license: licenseId, branch_id: branchId,
    refund_reconciliation_pending: { return_id: 'RFS' + new ObjectId(), wallet_ready: true },
  });
  assert.equal((await close()).status, true);
  assert.equal(reads, 1);
});
