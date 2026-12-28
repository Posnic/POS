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
