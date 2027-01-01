'use strict';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
let mongo, db, BaseModel, sales, context;
before(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('quick_item_checkout');
  await mongoose.connect(process.env.MONGODB_URI);
  db = mongoose.connection.db;
  BaseModel = require('../src/models/base.model');
  BaseModel.getDb = async () => db;
  BaseModel.database = db;
  sales = require('../src/services/sale.service');
});

beforeEach(async () => {
  context = {
    branchId: String(new ObjectId()),
    licenseId: String(new ObjectId()),
    userId: String(new ObjectId()),
    userName: 'Checkout test',
    salesPrefix: 'Q',
    stockManagement: true,
    allowCounterPriceOverride: false,
    branchSettings: {},
  };
  BaseModel.currentBranch = new ObjectId(context.branchId);
  BaseModel.license = new ObjectId(context.licenseId);
  BaseModel.loggedUser = new ObjectId(context.userId);
  await db
    .collection('branches')
    .insertOne({
      _id: new ObjectId(context.branchId),
      license: new ObjectId(context.licenseId),
      branch_name: 'Quick item fixture',
      sales_prefix: 'Q',
    });
});
after(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

function counterRequest(config, session) {
  return {
    idempotencyKey: 'counter-exact-001',
    register_id: session ? String(session) : '',
    sale_process: 'Add',
    quick_sale: {
      branch: config.branch,
      currency: 'INR',
      digits: 2,
      tax: '',
      method: 'Cash',
      name: '',
    },
    sales_total: 12.5,
    payment_mode: 'Cash',
    multi_payment: { Cash: 12.5 },
    cash_received: 12.5,
    items: [
      {
        item_id: config.id,
        item_name: 'Delivery',
        item_unit: 'qty',
        item_quantity: 1,
        item_status: 'instant',
        sale_inline_item_price: 12.5,
        item_price_total: 12.5,
        tax: 0,
        tax_type: 'inclusive',
      },
    ],
  };
}

test('Quick Sale rejects partial payments only after checking the original submission', async (t) => {
  const branch = await db.collection('branches').findOne({ _id: BaseModel.currentBranch });
  const settings = {
    currencyCode: 'INR',
    currencyDigits: 2,
    module_tax_enable: false,
    cash_register_enable: false,
    quick_sale_method: 'Cash',
  };
  await db.collection('branches').updateOne({ _id: branch._id }, { $set: settings });
  const config = await require('../src/services/quick-sale').configuration(db, {
    ...branch,
    ...settings,
  });
  const request = counterRequest(config);
  const actor = new ObjectId(context.userId);
  const count = () => db.collection('sales').countDocuments({ license: branch.license });
  // The cashier journal releases only a proven refusal for this exact request.
  const controller = require('../src/controllers/sales.controller');
  const { runWithRequestContext } = require('../src/utils/request-context');
  const checkout = async (change, headers = {}) => {
    const body = structuredClone({ ...request, ...change });
    const req = {
      user: {
        _id: actor,
        license: branch.license,
        branch_id: branch._id,
        usertype: 'cashier',
        access: { sales: { write: true } },
      },
      headers: {
        'idempotency-key': body.idempotencyKey,
        'x-device-id': 'qa-controller',
        ...headers,
      },
      body,
    };
    const res = {
      status(code) {
        this.code = code;
        return this;
      },
      json(value) {
        return { code: this.code, ...value };
      },
    };
    return runWithRequestContext(
      { license: branch.license, currentBranch: branch._id, loggedUser: actor },
      () =>
        controller.create(req, res, (error) => {
          throw error;
        })
    );
  };
  const partial = { partial_check: true, partial_balance: 5 };
  const refused = await checkout(partial);
  assert.equal(refused.code, 400, JSON.stringify(refused));
  assert.deepEqual(refused.data, {
    submission_outcome: 'not_saved',
    request_id: request.idempotencyKey,
  });
  const bodyOnly = await checkout(
    { ...partial, partial_check: 'true', customer_id: String(new ObjectId()) },
    { 'idempotency-key': undefined }
  );
  assert.equal(bodyOnly.code, 400);
  assert.deepEqual(bodyOnly.data, refused.data);
  const noId = await checkout({ ...partial, idempotencyKey: undefined });
  assert.equal(noId.code, 400);
  assert.equal(noId.data, null);
  const unreadable = t.mock.method(
    require('../src/services/desktop-submission'),
    'lookup',
    async () => {
      throw new Error('Receipt lookup unavailable');
    }
  );
  try {
    const uncertain = await checkout(partial);
    assert.equal(uncertain.code, 400);
    assert.equal(uncertain.data, null);
    assert.equal(unreadable.mock.callCount(), 1);
  } finally {
    unreadable.mock.restore();
  }
  const mismatched = await checkout(partial, { 'idempotency-key': 'another-payment-002' });
  assert.equal(mismatched.code, 409);
  assert.equal(mismatched.data, null);
  const unpaid = await checkout({ unpaid: 'true', idempotencyKey: 'counter-unpaid-002' });
  assert.equal(unpaid.code, 400);
  assert.deepEqual(unpaid.data, {
    submission_outcome: 'not_saved',
    request_id: 'counter-unpaid-002',
  });
  const ordinary = await checkout({ ...partial, quick_sale: undefined });
  assert.equal(ordinary.code, 400);
  assert.equal(ordinary.data, null);
  assert.equal(await count(), 0);
  const first = await checkout({});
  assert.equal(first.code, 200, JSON.stringify(first));
  const changedRetry = await checkout(partial);
  assert.equal(changedRetry.code, 400);
  assert.match(changedRetry.message, /Resolve the previous submission/);
  assert.notEqual(changedRetry.data?.submission_outcome, 'not_saved');
  const sameRetry = await checkout({});
  assert.equal(sameRetry.code, 200, JSON.stringify(sameRetry));
  assert.equal(sameRetry.data.duplicate, true);
  assert.equal(String(sameRetry.data.sales_id), String(first.data.sales_id));
  assert.equal(await count(), 1);
});

test('Quick Sale rejects credit and partial tenders before writes, then records exact payments once', async () => {
  const quick = require('../src/services/quick-sale');
  const branch = await db.collection('branches').findOne({ _id: BaseModel.currentBranch });
  const scope = { branch_id: branch._id, license: branch.license };
  const drawer = new ObjectId(),
    session = new ObjectId(),
    deviceId = 'qa-counter';
  const settings = {
    currencyCode: 'INR',
    currencyDigits: 2,
    module_tax_enable: false,
    cash_register_enable: true,
    register: [{ register_id: drawer }],
    quick_sale_method: 'Cash',
  };
  Object.assign(branch, settings);
  await db.collection('branches').updateOne({ _id: branch._id }, { $set: settings });
  const actor = new ObjectId(context.userId);
  await db
    .collection('users')
    .insertOne({
      _id: actor,
      license: branch.license,
      usertype: 'cashier',
      activate: true,
      registers: [drawer],
    });
  const registers = db.collection('cashregister');
  await registers.insertOne({
    ...scope,
    _id: session,
    register_id: drawer,
    register_status: 'Opened',
    current_user_id: actor,
    lock_device_id: deviceId,
    currencyCode: 'INR',
    currencyDigits: 2,
    register_sales: [],
    opening_float: 100,
  });
  const config = await quick.configuration(db, branch);
  const ctx = {
    ...context,
    deviceId,
    counterCheckout: true,
    quickSaleAllowed: true,
    branchSettings: branch,
  };
  const request = counterRequest(config, session);
  const submit = (change = {}, opts = {}) =>
    sales.processSale(structuredClone({ ...request, ...change }), '', 'Add', { ...ctx, ...opts });
  const state = () =>
    Promise.all(
      ['sales', 'items', 'stocklogs', 'transaction'].map((name) =>
        db.collection(name).countDocuments()
      )
    );
  const before = await state();
  const customer = new ObjectId();
  for (const [change, opts] of [
    [{ partial_check: true, partial_balance: 5 }],
    [{ customer_id: String(customer), partial_check: 'true', partial_balance: 5 }],
    [{ wallet_check: true }],
    [{ unpaid: 'true' }],
    [{ sale_method: 'Table-Order' }],
    [{ cash_received: 20 }],
    [{ register_id: '' }],
    [{ register_id: String(new ObjectId()) }],
    [{}, { deviceId: 'other' }],
    [{}, { userId: String(new ObjectId()) }],
    [{}, { outletUnavailable: true }],
    [{}, { quickSaleAllowed: false }],
    [{}, { roundOff: true }],
  ]) {
    const denied = await submit(change, opts);
    assert.equal(denied.status, false, JSON.stringify(change));
    assert.deepEqual(
      denied.data,
      { submission_outcome: 'not_saved', request_id: request.idempotencyKey },
      denied.message
    );
  }
  assert.deepEqual(await state(), before);
  const read = () => registers.findOne({ _id: session });
  assert.deepEqual((await read()).register_sales, []);
  const first = await submit();
  assert.equal(first.status, true, first.message);
  const retry = await submit({}, { outletUnavailable: true, deviceId: 'other' });
  assert.equal(retry.data.duplicate, true);
  assert.equal(String(retry.data.sales_id), String(first.data.sales_id));
  const card = await submit({
    idempotencyKey: 'counter-card-002',
    payment_mode: 'Card',
    multi_payment: { Card: 12.5 },
    cash_received: undefined,
  });
  assert.equal(card.status, true, card.message);
  const again = await submit({ idempotencyKey: 'counter-exact-003' });
  assert.equal(again.status, true, again.message);
  const journal = (await read()).register_sales;
  assert.deepEqual(
    journal.map((e) => [String(e.sales_id), e.sale_no, e.register_paymentmode, e.register_amount]),
    [first, card, again].map((r, i) => [
      String(r.data.sales_id),
      r.data.sale_number,
      i === 1 ? 'Card' : 'Cash',
      12.5,
    ])
  );
  const savedCard = await db.collection('sales').findOne({ _id: new ObjectId(card.data.sales_id) });
  assert.equal(savedCard.cash_received, undefined);
  assert.equal(savedCard.change_due, undefined);
  const stale = await submit(
    { idempotencyKey: 'counter-disabled-004' },
    { branchSettings: { ...branch, cash_register_enable: false } }
  );
  assert.equal(stale.status, true, stale.message);
  assert.equal((await read()).register_sales.length, 3);
  assert.equal(
    (await db.collection('sales').findOne({ _id: new ObjectId(stale.data.sales_id) }))
      .cashregister_id,
    ''
  );
  assert.deepEqual(await state(), [before[0] + 4, ...before.slice(1)]);

  // Credit is still available from the normal checkout with a saved customer.
  const item = new ObjectId();
  await db
    .collection('customers')
    .insertOne({ ...scope, _id: customer, name: 'QA buyer', customer_name: 'QA buyer', status: 1 });
  await db
    .collection('items')
    .insertOne({
      ...scope,
      _id: item,
      name: 'QA tea',
      unit: 'qty',
      item_status: 'active',
      status: 1,
      selling_price: 12.5,
      company_price: 3,
      track_inventory: true,
      negative_stock: false,
      quantity: 10,
      available_quantity: 10,
      tax: 0,
      tax_type: 'inclusive',
    });
  const normal = {
    idempotencyKey: 'counter-credit-005',
    quick_sale: undefined,
    customer_id: String(customer),
    partial_check: 'true',
    partial_balance: 5,
    cash_received: undefined,
    multi_payment: { Cash: 5 },
    items: [
      {
        item_id: String(item),
        item_quantity: 1,
        item_price_total: 12.5,
        sale_inline_item_price: 12.5,
      },
    ],
  };
  const credit = await submit(normal);
  assert.equal(credit.status, true, credit.message);
  assert.equal((await submit(normal)).data.duplicate, true);
  const saleId = new ObjectId(credit.data.sales_id);
  const saved = await db.collection('sales').findOne({ _id: saleId });
  assert.deepEqual(
    [saved.payment_status, saved.partial_balance, saved.payment_pending],
    ['Partialy Paid', 5, 7.5]
  );
  assert.equal(
    await db.collection('transaction').countDocuments({ sale_id: saleId, pending: 7.5 }),
    1
  );
  assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 9);
  const postings = (await read()).register_sales;
  assert.equal(postings.length, 4);
  assert.equal(String(postings[3].sales_id), String(saleId));
  assert.deepEqual(postings[3].multi_payment, { Cash: 5 });
});

test('counter open amount snapshots inclusive tax and tender, replays once and never writes Items', async () => {
  const quick = require('../src/services/quick-sale');
  const branch = await db.collection('branches').findOne({ _id: new ObjectId(context.branchId) });
  const tax = {
    _id: new ObjectId(),
    branch_id: branch._id,
    license: branch.license,
    name: 'VAT',
    rate: 20,
  };
  await db.collection('grouptax').insertOne(tax);
  Object.assign(branch, {
    currencyCode: 'GBP',
    module_tax_enable: true,
    default_tax: tax._id,
    quick_sale_name: 'Delivery',
    quick_sale_method: 'Cash',
    printall: true,
    sales_save_quick_items: true,
  });
  const config = await quick.configuration(db, branch);
  const amount = 12.5;
  const request = {
    idempotencyKey: require('node:crypto').randomUUID(),
    quick_sale: {
      branch: config.branch,
      currency: 'GBP',
      digits: 2,
      tax: config.tax.id,
      method: 'Cash',
      name: 'Delivery',
    },
    customer_name: 'Walk-in customer',
    sales_total: amount,
    payment_mode: 'Cash',
    multi_payment: { Cash: amount },
    cash_received: amount,
    items: [
      {
        item_id: config.id,
        item_name: 'Delivery',
        item_unit: 'qty',
        item_quantity: 1,
        item_status: 'instant',
        sale_inline_item_price: amount,
        item_price_total: amount,
        tax: 20,
        tax_type: 'inclusive',
      },
    ],
  };
  const ctx = { ...context, counterCheckout: true, quickSaleAllowed: true, branchSettings: branch };
  const submit = (changes = {}, policy = {}) =>
    sales.processSale(structuredClone({ ...request, ...changes }), '', 'Add', {
      ...ctx,
      ...policy,
    });
  const before = await db.collection('items').countDocuments();
  const count = await db.collection('sales').countDocuments();
  for (const invalid of [0, -1, 1.001, 1000001, Infinity]) {
    assert.equal(
      (await submit({ sales_total: invalid, multi_payment: { Cash: invalid } })).status,
      false
    );
  }
  assert.equal((await submit({}, { quickSaleAllowed: false })).status, false);
  for (const change of [
    { quick_sale_name: 'New' },
    { quick_sale_enable: false },
    { quick_sale_method: 'Card' },
  ]) {
    assert.equal((await submit({}, { branchSettings: { ...branch, ...change } })).status, false);
  }
  assert.equal((await submit({ items: [...request.items, ...request.items] })).status, false);
  assert.equal((await submit({}, { branchSettings: { ...branch, register: [{}] } })).status, false);
  assert.equal(await db.collection('sales').countDocuments(), count);
  const result = await submit();
  assert.equal(result.status, true, JSON.stringify(result));
  assert.equal(result.data.print, true);
  const saved = await db.collection('sales').findOne({ _id: new ObjectId(result.data.sales_id) });
  assert.equal(saved.payment_status, 'Paid');
  assert.equal(saved.sales_total, amount);
  assert.equal(saved.cash_received, amount);
  assert.equal(saved.currencyCode, 'GBP');
  assert.equal(saved.currencyDigits, 2);
  assert.equal(saved.change_due, 0);
  assert.equal(saved.items[0].item_status, 'instant');
  assert.equal(saved.items[0].item_name, 'Delivery');
  assert.equal(saved.items[0].tax, 20);
  assert.equal(saved.items[0].track_inventory, false);
  const report = require('../src/services/business-metrics').saleContribution(saved, {
    id: branch._id,
    license: branch.license,
    currency: 'GBP',
    currencyDigits: 2,
    timezone: 'Europe/London',
  });
  assert.equal(report.entries[0].billedSalesMinor, 1250);
  assert.equal(report.entries[0].completedSales, 1);
  assert.equal(
    (await submit({ idempotencyKey: require('node:crypto').randomUUID() })).status,
    true
  );
  await db
    .collection('payment_method')
    .insertOne({
      branch_id: branch._id,
      license: branch.license,
      payment_field: 'Cash',
      enabled: false,
    });
  assert.equal((await submit()).data.duplicate, true);
  const rejected = await submit({ idempotencyKey: require('node:crypto').randomUUID() });
  assert.equal(rejected.data.submission_outcome, 'not_saved');
  assert.equal(await db.collection('sales').countDocuments(), count + 2);
  const returned = await require('../src/repositories/sale.repository').returnSalesOrder({
    sales_id: String(saved._id),
    items: [],
    items_return: saved.items,
    extra_discount: 0,
    extra_discount_type: 'percent',
    round_off_check: false,
    print: false,
  });
  assert.equal(returned.status, true, JSON.stringify(returned));
  const refunded = await db.collection('sales').findOne({ _id: saved._id });
  assert.equal(refunded.sale_process, 'FullReturn');
  assert.equal(Number(refunded.items_return_total), amount);
  assert.equal(await db.collection('items').countDocuments(), before);
});

test('quick tender configuration follows outlet, region, approvals and shop identity', async () => {
  const quick = require('../src/services/quick-sale');
  const sales = { write: true };
  assert.equal(quick.allowed({ access: { sales } }), true);
  assert.equal(quick.allowed({ access: { sales: { write: false } } }), false);
  assert.equal(quick.allowed({ access: { sales, pos: { quick_sale: false } } }), false);
  assert.equal(quick.allowed({ access: { sales, pos_manager_approval: ['quick_sale'] } }), false);
  const branch = { _id: new ObjectId(), license: new ObjectId(), country: 'IN' };
  const first = await quick.configuration(db, branch);
  assert.deepEqual(first.methods, ['Cash', 'Card', 'Upi']);
  const other = await quick.configuration(db, { ...branch, _id: new ObjectId(), country: 'AU' });
  assert.deepEqual(other.methods, ['Cash', 'Card']);
  assert.equal(first.id, other.id);
  assert.notEqual(first.id, quick.identity(new ObjectId()));
  await db
    .collection('payment_method')
    .insertMany(
      [
        { payment_field: 'Cash', enabled: false },
        { payment_field: 'Card', terminal: true },
        { payment_field: 'QR Pay' },
        { payment_field: 'Bank', requires_reference: true },
        { payment_field: 'Voucher' },
      ].map((row) => ({ ...row, license: branch.license, branch_id: branch._id }))
    );
  const configured = await quick.configuration(db, branch);
  assert.deepEqual(configured.methods, ['Voucher']);
  assert.equal(configured.method, '');
  assert.equal(other.method, 'Cash');
});
