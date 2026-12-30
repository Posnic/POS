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
      print: false,
    },
    { deviceId: registerMode === 'wrong-device' ? 'other-till' : 'refund-till' }
  );
  assert.equal(result.status, !interrupted && returnDays === undefined && (!registerMode || registerMode === 'valid'), JSON.stringify(result));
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

for (const stage of ['invoice', 'invoice reply', 'stock', 'drawer', 'acknowledgement']) {
  test('standalone refund interruption at ' + stage, async (t) => {
    const proto = require('mongodb').Collection.prototype;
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
          const active = await require('../src/services/business-return-register').recoverRefund(
            {registers, sales:this}, session, session.refund_locks[0], BaseModel.loggedUser, 'Writer active');
          assert.equal(active, false);
          assert.equal((await registers.findOne({_id:session._id})).refund_locks.length,1);
          activeChecked = true;
        }
        if (stage === 'acknowledgement' || stage === 'invoice reply') await write.call(this, filter, update, ...args);
        throw Error('Synthetic interruption at ' + stage);
      }
      return write.call(this, filter, update, ...args);
    };
    const f = await returned({ registerMode: 'valid', interrupted: true,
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
