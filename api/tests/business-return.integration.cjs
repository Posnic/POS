'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { saleContribution, businessDate } = require('../src/services/business-metrics');
const { itemSaleContribution } = require('../src/services/business-item-metrics');
const { registerSaleContribution } = require('../src/services/business-register-metrics');
let mongo, client, db, BaseModel, repository;
before(async () => {
  mongo = await MongoMemoryServer.create({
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
  registerMode,
  linked = false,
  unitConversion,
  submittedReturnUnit,
  returnDays,
  review = {},
  unpaid = false,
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
  const registerId = new ObjectId();
  await db.collection('sales').insertOne({
    _id: saleId,
    ...(linked ? { cashregister_id: String(registerId), multi_payment: { Cash: original } } : {}),
    license,
    branch_id: branchId,
    sale_process: 'Add',
    payment_status: 'Paid',
    date: invoiceDate,
    updated_date: invoiceDate,
    sales_total: original,
    extra_discount: extra,
    items: [line],
    items_return: [],
    items_return_total: 0,
    ...storedExtra,
  });
  if (registerMode)
    await db.collection('cashregister').insertOne({
      _id: registerId,
      license,
      branch_id: registerMode === 'foreign-branch' ? new ObjectId() : branchId,
      current_user_id: registerMode === 'other-owner' ? new ObjectId() : BaseModel.loggedUser,
      lock_device_id: 'refund-till',
      register_sales: linked ? [{
        sales_id: saleId, register_amount: original, register_paymentmode: 'Cash',
        multi_payment: { Cash: original }, registerItems_return_total: 0,
      }] : [],
      register_status: registerMode === 'closed' ? 'Closed' : 'Opened',
      register_opendate: new Date(Date.now() - 60000),
    });
  const result = await repository.returnSalesOrder(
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
      extra_discount: extra,
      extra_discount_type: 'percent',
      round_off_check: roundOff,
      ...review,
      print: false,
    },
    { deviceId: registerMode === 'wrong-device' ? 'other-till' : 'refund-till' }
  );
  assert.equal(result.status, !unpaid && returnDays === undefined && (!registerMode || registerMode === 'valid'), JSON.stringify(result));
  const stored = await db.collection('sales').findOne({ _id: saleId });
  if (unpaid) {
    assert.equal(result.statusCode, 409);
    assert.equal(stored.return_refund_lock, undefined);
    assert.equal(stored.return_refund_transactions, undefined);
    assert.deepEqual(stored.items_return, []);
    assert.equal(stored.items[0].item_quantity, quantity);
    assert.equal(stored.payment_pending, storedExtra.payment_pending);
    assert.equal((await db.collection('items').findOne({ _id: itemId })).available_quantity, 10);
    const drawer = await db.collection('cashregister').findOne({ _id: registerId });
    assert.equal(drawer.register_sales[0].register_amount, original);
    assert.equal(drawer.register_sales[0].registerItems_return_total, 0);
  }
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

test('stale client payment fields cannot refund an outstanding sale', async () => {
  for (const [payment_status, payment_pending] of [
    ['Partialy Paid', 180], ['Unpaid', 200], ['Pending', 0], ['Paid', 1],
  ]) {
    await returned({
      unpaid: true, linked: true, registerMode: 'valid',
      storedExtra: { payment_status, payment_pending, partial_check: 'true',
        partial_balance: 200 - payment_pending, multi_payment: { Cash: 200 - payment_pending } },
      review: { payment_pending: 0, partial_check: 'false' },
    });
  }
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
  await db
    .collection('items')
    .insertOne({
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
  await db
    .collection('sales')
    .insertOne({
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

function oneMore(f) {
  const line = f.stored.items[0];
  const count = line.item_quantity - 1;
  const unit = { ...line, item_quantity: 1, total_amount: line.item_price };
  return {
    sales_id: String(f.stored._id),
    items: count ? [{ ...line, item_quantity: count, total_amount: count * line.item_price }] : [],
    items_return: [unit],
    extra_discount: 0,
    extra_discount_type: 'percent',
    round_off_check: false,
    print: false,
  };
}

async function trackedReturn() {
  return returned({
    amount: 32, quantity: 3, unitConversion: { unit: 'ft', base_unit: 'm', factor: 0.3048, price: 32 },
    storedExtra: { items_subtotal: 96 },
  });
}

test('a replacement item cannot be folded into a refund as retained stock', async () => {
  const f = await trackedReturn();
  const request = oneMore(f);
  request.items.push({ ...request.items[0], item_id: String(new ObjectId()), item_status: 'exchange' });
  const result = await repository.returnSalesOrder(request);
  assert.equal(result.statusCode, 409);
  assert.deepEqual(await db.collection('sales').findOne({ _id: f.stored._id }), f.stored);
  assert.deepEqual(await db.collection('items').findOne({ _id: f.item._id }), f.item);
});

test('two tills submitting the same reviewed return restore stock only once', async () => {
  const f = await trackedReturn();
  const results = await Promise.all(['a', 'b'].map(deviceId =>
    repository.returnSalesOrder(oneMore(f), { deviceId })
  ));
  assert.equal(results.filter(row => row.status).length, 1);
  assert.equal(results.filter(row => row.statusCode === 409).length, 1);
  const bill = await db.collection('sales').findOne({ _id: f.stored._id });
  assert.equal(bill.return_refund_lock, undefined);
  assert.equal(bill.items_return_total, 64);
  assert.equal(bill.return_refund_transactions.length, 2);
  assert.equal((await db.collection('items').findOne({ _id: f.item._id })).available_quantity, 10.6096);
});

for (const [scenario, change] of [
  ['deleted', { is_deleted: true }],
  ['moved to another branch', { branch_id: new ObjectId() }],
  ['reopened for payment', { payment_pending: 10, payment_status: 'Partial' }],
  ['voided', { sale_process: 'Void' }],
  ['switched to card', { multi_payment: { Card: 64 } }],
  ['repriced', { sale_extra_discount: 10 }],
  ['changed to another precision', { currencyDigits: 3 }],
  ['under payment correction', { payment_correction_pending: true }],
]) {
  test('refund refuses a bill ' + scenario + ' between review and save', async t => {
    const f = await trackedReturn();
    const sales = db.collection('sales');
    const prototype = Object.getPrototypeOf(sales);
    const write = prototype.updateOne;
    let interrupted = false;
    // Simulate another writer after pricing without depending on timer scheduling.
    t.mock.method(prototype, 'updateOne', async function (filter, update, ...options) {
      if (this.collectionName === 'sales' && update.$push?.items_return) {
        interrupted = true;
        await write.call(this, { _id: f.stored._id }, { $set: change });
      }
      return write.call(this, filter, update, ...options);
    });
    const result = await repository.returnSalesOrder(oneMore(f));
    assert.ok(interrupted);
    assert.equal(result.statusCode, 409);
    assert.deepEqual(await sales.findOne({ _id: f.stored._id }), { ...f.stored, ...change });
    assert.deepEqual(await db.collection('items').findOne({ _id: f.item._id }), f.item);
  });
}

test('two separate one-unit returns succeed while an old partial receipt cannot restore stock again', async () => {
  const f = await returned({
    amount: 32, quantity: 3, unitConversion: { unit: 'ft', base_unit: 'm', factor: 0.3048, price: 32 },
    storedExtra: { items_subtotal: 96 },
  });
  const second = oneMore(f);
  const items = db.collection('items');
  const sales = db.collection('sales');
  const result = await repository.returnSalesOrder(second);
  assert.equal(result.status, true, JSON.stringify(result));
  const mid = await sales.findOne({ _id: f.stored._id });
  assert.equal(mid.items.length, 1);
  assert.equal(mid.items[0].item_quantity, 1);
  assert.equal(mid.items_subtotal, 32);
  assert.equal(mid.items_return_total, 64);
  assert.equal(mid.return_refund_transactions.length, 2);
  assert.equal(new Set(mid.return_refund_transactions.map(row => row.signature)).size, 2);
  const retry = await repository.returnSalesOrder(second);
  assert.equal(retry.statusCode, 409);
  assert.deepEqual(await sales.findOne({ _id: mid._id }), mid);
  assert.equal((await items.findOne({ _id: f.item._id })).available_quantity, 10.6096);
  const final = await repository.returnSalesOrder(oneMore({ stored: mid }));
  assert.equal(final.status, true, JSON.stringify(final));
  const done = await sales.findOne({ _id: mid._id });
  assert.equal(done.sale_process, 'FullReturn');
  assert.equal(done.items_return_total, 96);
  assert.equal(done.return_refund_transactions.length, 3);
  assert.equal(done.items.length, 0);
  assert.equal((await items.findOne({ _id: f.item._id })).available_quantity, 10.9144);
});

test('an older interrupted return with stale bill totals requires review', async () => {
  const f = await returned({ quantity: 3 });
  const sales = db.collection('sales');
  const filter = { _id: f.stored._id };
  await sales.updateOne(filter, { $set: { items_return_total: 0 } });
  const before = await sales.findOne(filter);
  const result = await repository.returnSalesOrder(oneMore(f));
  assert.equal(result.statusCode, 409);
  assert.match(result.message, /history/);
  assert.deepEqual(await sales.findOne(filter), before);
});

test('the receipt line and its product must still match at submission', async () => {
  const f = await returned({ quantity: 3 });
  const changed = oneMore(f);
  changed.items_return[0].line_id = String(f.item._id);
  changed.items_return[0].item_id = String(new ObjectId());
  const result = await repository.returnSalesOrder(changed);
  assert.equal(result.statusCode, 409);
  assert.deepEqual(await db.collection('sales').findOne({ _id: f.stored._id }), f.stored);
});

for (const [scenario, fields, change] of [
  ['unpaid balance', { payment_status: 'Partialy Paid', payment_pending: 50 }, () => {}],
  ['unpaid status', { payment_status: 'Unpaid', payment_pending: 0 }, () => {}],
  ['stale price', {}, data => { data.items_return[0].item_price = 95; }],
  ['stale total', {}, data => { data.items_return[0].total_amount = 120; }],
  ['changed remainder', {}, data => { data.items[0].total_amount = 10; }],
  ['stale reviewed amount', {}, data => { data.refund_preview = 101; }],
  ['stale reviewed discount', {}, data => { data.refund_discount_amount = 10; }],
  ['changed discount', {}, data => { data.extra_discount = 30; }],
  ['refund above balance', { sales_total: 150 }, () => {}],
]) {
  test('rejects ' + scenario + ' before changing the receipt or stock', async () => {
    const f = await returned({ quantity: 3,
      unitConversion: { unit: 'box', base_unit: 'each', factor: 2, price: 100 } });
    const sales = db.collection('sales');
    const filter = { _id: f.stored._id };
    if (Object.keys(fields).length) await sales.updateOne(filter, { $set: fields });
    const before = await sales.findOne(filter);
    const data = oneMore(f);
    change(data);
    const result = await repository.returnSalesOrder(data);
    assert.equal(result.statusCode, 409, JSON.stringify(result));
    assert.deepEqual(await sales.findOne(filter), before);
    assert.deepEqual(await db.collection('items').findOne({ _id: f.item._id }), f.item);
  });
}

for (const [name, data, discounts, amounts] of [
  ['fixed discount', { extra_discount: 1, sale_extra_discount: 1, extra_discount_type: 'price' },
    [0.33, 0.34, 0.33], [99.67, 99.66, 99.67]],
  ['coupon and loyalty', { coupon_discount_value: 8, loyalty_redeem_value: 2 },
    [3.33, 3.34, 3.33], [96.67, 96.66, 96.67]],
  ['percentage and coupon', { extra_discount: 10, sale_extra_discount: 30,
    extra_discount_type: 'percent', coupon_discount_value: 1 },
    [10.33, 10.34, 10.33], [89.67, 89.66, 89.67]],
  ['zero decimal currency', { money: { currencyCode: 'JPY', currencyDigits: 0 },
    extra_discount: 1, sale_extra_discount: 1 }, [0, 1, 0], [100, 99, 100]],
  ['three decimal currency', { money: { currencyCode: 'KWD', currencyDigits: 3 },
    extra_discount: 1, sale_extra_discount: 1 }, [0.333, 0.334, 0.333], [99.667, 99.666, 99.667]],
  ['rounding once', { sales_round_off: -0.3, extra_discount: 0.7, sale_extra_discount: 0.7 },
    [0.23, 0.24, 0.23], [99.77, 99.76, 99.47]],
]) {
  test('successive returns reconcile to the saved bill for ' + name, async () => {
    const original = Number(amounts.reduce((a, b) => a + b, 0).toFixed(3));
    const review = i => ({ refund_discount_amount: discounts[i], refund_preview: amounts[i] });
    const f = await returned({ quantity: 3, original, storedExtra: data, review: review(0) });
    assert.equal(f.result.data.return_amount, amounts[0]);
    let stored = f.stored;
    for (const i of [1, 2]) {
      const detail = await repository.getLegacyDetails(String(stored._id));
      const preview = require('../src/helpers/refund-allocation').allocate(detail.data, 100);
      assert.equal(preview.amount, amounts[i]);
      assert.equal(preview.discount, discounts[i]);
      const result = await repository.returnSalesOrder({ ...oneMore({ stored }), ...review(i) });
      assert.equal(result.status, true, JSON.stringify(result));
      assert.equal(result.data.return_amount, amounts[i]);
      stored = await db.collection('sales').findOne({ _id: stored._id });
    }
    assert.deepEqual(stored.items_return.map(x => x.returnArray.itemsTotalAmount), amounts);
    assert.equal(stored.items_return_total, original);
    assert.equal(stored.items_total, 0);
    assert.equal(stored.sale_extra_discount, 0);
  });
}

test('a return keeps the receipt tax and ignores a later catalogue tax change', async () => {
  const f = await returned({ quantity: 3 });
  const sales = db.collection('sales');
  const filter = { _id: f.stored._id };
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { tax: 20 } });
  const order = oneMore(f);
  order.items_return[0].tax = 20;
  order.items_return[0].igst_tax = 20;
  const result = await repository.returnSalesOrder(order);
  assert.equal(result.status, true);
  const stored = await sales.findOne(filter);
  assert.equal(stored.items[0].tax, 0);
  assert.equal(stored.items_return[1].returnArray.returnValue[0].igst_tax, 0);
});

test('returning one of two units divides the saved GST between both lines', async () => {
  const f = await returned({ quantity: 3 });
  const sales = db.collection('sales');
  const filter = { _id: f.stored._id };
  await sales.updateOne(filter, { $set: {
    'items.0.tax_amount': 30.51, 'items.0.igst_tax': 30.51, 'items.0.tax': 18,
  } });
  const bill = await sales.findOne(filter);
  const result = await repository.returnSalesOrder(oneMore({ stored: bill }));
  assert.equal(result.status, true);
  const updated = await sales.findOne(filter);
  assert.equal(updated.items[0].tax_amount, 15.25);
  assert.equal(updated.items[0].igst_tax, 15.25);
  assert.equal(updated.items_return[1].returnArray.returnValue[0].tax_amount, 15.26);
});

test('a stale remaining quantity cannot replace the current bill', async () => {
  const f = await returned({ quantity: 5, returnedQuantity: 2 });
  const stale = oneMore(f);
  stale.items[0].item_quantity = 4;
  stale.items[0].total_amount = 400;
  const result = await repository.returnSalesOrder(stale);
  assert.equal(result.statusCode, 409);
  assert.deepEqual(await db.collection('sales').findOne({ _id: f.stored._id }), f.stored);
});

test('an interrupted bill write cannot append a refund or change stock independently', async () => {
  const f = await returned({ quantity: 5, returnedQuantity: 2,
    unitConversion: { unit: 'box', base_unit: 'each', factor: 2, price: 100 } });
  const original = db.collection;
  let interrupted = false;
  db.collection = function (name, ...args) {
    const collection = original.call(this, name, ...args);
    if (name === 'sales') {
      const update = collection.updateOne.bind(collection);
      collection.updateOne = (filter, change, ...rest) => {
        if (change.$set?.sale_process) {
          interrupted = true;
          throw Error('Simulated bill write interruption');
        }
        return update(filter, change, ...rest);
      };
    }
    return collection;
  };
  try {
    const result = await repository.returnSalesOrder(oneMore(f));
    assert.equal(interrupted, true);
    assert.equal(result.status, false);
  } finally {
    db.collection = original;
  }
  assert.deepEqual(await db.collection('sales').findOne({ _id: f.stored._id }), f.stored);
  assert.equal((await db.collection('items').findOne({ _id: f.item._id })).available_quantity, f.item.available_quantity);
});

for (const phase of ['stock', 'register']) {
  test('recorded refund retains a review warning on interrupted ' + phase + ' and never repeats', async () => {
    const f = await returned({ quantity: 5, returnedQuantity: 2, linked: true, registerMode: 'valid',
      unitConversion: { unit: 'box', base_unit: 'each', factor: 2, price: 100 } });
    const next = { ...oneMore(f), return_register_id: f.registerId };
    const original = db.collection;
    db.collection = function (name, ...args) {
      const collection = original.call(this, name, ...args);
      if (name === 'items' && phase === 'stock')
        collection.findOneAndUpdate = async () => { throw Error('Synthetic interruption'); };
      if (name === 'cashregister' && phase === 'register')
        collection.updateOne = async () => { throw Error('Synthetic interruption'); };
      return collection;
    };
    try {
      const result = await repository.returnSalesOrder(next, { deviceId: 'refund-till' });
      assert.equal(result.status, true);
      assert.deepEqual(result.data.review_required, [phase]);
    } finally {
      db.collection = original;
    }
    const replay = await repository.returnSalesOrder(next);
    assert.equal(replay.statusCode, 409);
    const saved = await db.collection('sales').findOne({ _id: f.stored._id });
    assert.equal(saved.return_refund_transactions.length, 2);
    assert.equal(saved.items_return_total, 300);
    assert.deepEqual(saved.items_return[1].returnArray.review_required, [phase]);
    assert.equal(saved.return_refund_lock, undefined);
    const detail = await repository.getLegacyDetails(String(saved._id));
    assert.deepEqual(detail.data.items_return[1].returnArray.review_required, [phase]);
    const item = await db.collection('items').findOne({ _id: f.item._id });
    assert.equal(item.available_quantity, phase === 'stock' ? 14 : 16);
  });
}

test('concurrent identical returns record one refund, one stock movement and one log', async () => {
  const f = await returned({ quantity: 5, returnedQuantity: 2,
    unitConversion: { unit: 'box', base_unit: 'each', factor: 2, price: 100 } });
  const next = oneMore(f);
  const results = await Promise.all([repository.returnSalesOrder(next), repository.returnSalesOrder(next)]);
  assert.equal(results.filter(result => result.status).length, 1);
  assert.equal(results.filter(result => result.statusCode === 409).length, 1);
  const saved = await db.collection('sales').findOne({ _id: f.stored._id });
  assert.equal(saved.items_return.length, 2);
  assert.equal(saved.items_return[1].returnArray.review_required, undefined);
  assert.equal((await db.collection('items').findOne({ _id: f.item._id })).available_quantity, 16);
  assert.equal(await db.collection('stocklogs').countDocuments({view_item_id: f.item._id}), 2);
});
