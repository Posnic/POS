'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
let mongo, db, BaseModel, items, sales, context;
before(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongo.getUri('quick_item_checkout');
  await mongoose.connect(process.env.MONGODB_URI);
  db = mongoose.connection.db;
  BaseModel = require('../src/models/base.model');
  BaseModel.getDb = async () => db;
  BaseModel.database = db;
  context = { branchId: String(new ObjectId()), licenseId: String(new ObjectId()),
    userId: String(new ObjectId()), userName: 'Checkout test', salesPrefix: 'Q',
    stockManagement: true, allowCounterPriceOverride: false, branchSettings: {} };
  BaseModel.currentBranch = new ObjectId(context.branchId);
  BaseModel.license = new ObjectId(context.licenseId);
  BaseModel.loggedUser = new ObjectId(context.userId);
  await db.collection('branches').insertOne({ _id: new ObjectId(context.branchId),
    license: new ObjectId(context.licenseId), branch_name: 'Quick item fixture', sales_prefix: 'Q' });
  await db.collection('users').insertOne({
    _id: BaseModel.loggedUser, license: BaseModel.license, activate: true, usertype: 'cashier',
    branch_access: [{ branch_id: BaseModel.currentBranch }],
  });
  items = new (require('../src/repositories/item.repository'))();
  sales = require('../src/services/sale.service');
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); });

test('checkout rejects a removed selling unit before saving a sale or moving stock', async () => {
  const id = new ObjectId();
  await db.collection('items').insertOne({ _id: id, license: new ObjectId(context.licenseId),
    branch_id: new ObjectId(context.branchId), name: 'Retired feet pipe', unit: 'm',
    selling_units: [], selling_price: 100, company_price: 50,
    available_quantity: 20, quantity: 20, item_status: 'active', status: 1,
    tax: 0, tax_type: 'inclusive' });
  const before = await db.collection('items').findOne({ _id: id });
  const count = await db.collection('sales').countDocuments();
  const result = await sales.processSale({ sales_total: '320', payment_mode: 'Cash',
    multi_payment: { Cash: 320 }, customer_name: 'Walk-In-Customer',
    items: [{ item_id: String(id), item_unit: 'ft', item_quantity: '10',
      item_price_total: '320', sale_inline_item_price: '32', tax: 0, tax_type: 'inclusive' }],
  }, '', 'Add', context);
  assert.equal(result.status, false);
  assert.match(result.message, /selling unit is no longer configured/);
  assert.equal(await db.collection('sales').countDocuments(), count);
  assert.deepEqual(await db.collection('items').findOne({ _id: id }), before);
});

test('create Quick Item then pay its inclusive entered price using the persisted catalogue', async () => {
  const created = await items.createInstantItem({ items_name: '2-inch pipe 2KG',
    items_quantity: 1, items_selling_price: '70', items_tax: '5', items_tax_type: 'inclusive' }, context);
  assert.equal(created.status, true, created.message);
  const stored = await db.collection('items').findOne({ name: '2-inch pipe 2KG' });
  assert.equal(stored.item_status, 'instant');
  assert.equal(stored.creation_origin.operation, 'quick_item');
  assert.equal(stored.creation_origin.actor_name, context.userName);
  const result = await sales.processSale({ sales_total: '70', payment_mode: 'Cash',
    multi_payment: { Cash: 70 }, customer_name: 'Walk-In-Customer',
    items: [{ item_id: String(stored._id), item_quantity: '1', item_price_total: '70',
      sale_inline_item_price: '70', tax: 5, tax_type: 'inclusive', item_status: 'instant' }],
  }, '', 'Add', context);
  assert.equal(result.status, true, JSON.stringify(result));
  const saved = await db.collection('sales').findOne({ 'items.item_id': String(stored._id) });
  assert.ok(saved, 'checkout persisted a financial sale');
  assert.equal(Number(saved.sales_total), 70);
  assert.equal(saved.items[0].pricing.source, 'quick_item');
  assert.equal(saved.items[0].pricing.selling_price, 70);
  assert.equal((await db.collection('items').findOne({ _id: stored._id })).available_quantity, 1);
});

test('file import stores a shared creation batch and re-import cannot rewrite it', async () => {
  items.checkPlan = async () => 100;
  const makeRow = (name, sku) => ({ name, itemid: sku, category_name: 'Audit fixture',
    discount_amount: 0, discount_percentage: 0, tax: 0, tax_type: 'exclusive',
    mrp_price: 10, company_price: 5, selling_price: 10, available_quantity: 0, unit: 'Pc', sort_order: 0,
    creation_origin: { actor_name: 'forged' } });
  const rows = [makeRow('Audit first', 'AUDIT-1'), makeRow('Audit second', 'AUDIT-2')];
  const result = await items.importItems(rows, context);
  assert.equal(result.status, true, JSON.stringify(result));
  const created = await db.collection('items').find({ itemid: { $in: ['AUDIT-1', 'AUDIT-2'] } }).sort({itemid:1}).toArray();
  assert.equal(created.length, 2);
  assert.equal(created[0].creation_origin.operation, 'item_import');
  assert.equal(created[0].creation_origin.actor_name, context.userName);
  assert.equal(created[0].creation_origin.request_id, created[1].creation_origin.request_id);
  const again = await items.importItems(rows.map(r => ({ ...r, selling_price: 11 })), context);
  assert.equal(again.status, true, JSON.stringify(again));
  const changed = await db.collection('items').findOne({ _id: created[0]._id });
  assert.deepEqual(changed.creation_origin, created[0].creation_origin);
  assert.equal(changed.selling_price, 11);
});

test('Add Item persists provenance and item details expose it', async () => {
  const result = await items.upsertItem({ name: 'Audit add form', itemid: 'AUDIT-FORM',
    selling_price: 12, available_quantity: 0, unit: 'Pc' }, '', {
    ...context, loggedUserId: context.userId, loggedUserName: context.userName });
  assert.equal(result.status, true, JSON.stringify(result));
  const stored = await db.collection('items').findOne({ name: 'Audit add form' });
  assert.equal(stored.creation_origin.operation, 'add_item');
  assert.equal(stored.creation_origin.actor_id, context.userId);
  const detail = await items.getItemTableRow(String(stored._id), context);
  assert.equal(detail.status, true, JSON.stringify(detail));
  assert.equal(detail.data.creation_origin.request_id, stored.creation_origin.request_id);
});

test('two units of two distinct items snapshot both units of cost at checkout', async () => {
  const records = [11.25, 17.50].map((cost, i) => ({
    _id: new ObjectId(), license: new ObjectId(context.licenseId),
    branch_id: new ObjectId(context.branchId), name: 'Multi-quantity ' + i,
    unit: 'qty', selling_price: 45, company_price: cost, quantity: 12,
    available_quantity: 12, item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive',
  }));
  await db.collection('items').insertMany(records);
  const cart = records.map(record => ({
    item_id: String(record._id), item_quantity: '2', sale_inline_item_price: '45',
    item_price_total: '90', company_price_total: String(record.company_price),
  }));
  const payment = { sales_total: '180', sales_total_company_price: '28',
    customer_name: 'Walk-In-Customer', payment_mode: 'Cash', multi_payment: { Cash: 180 } };
  const result = await sales.processSale({ ...payment, items: cart }, '', 'Add', context);
  assert.equal(result.status, true, result.message);
  const saved = await db.collection('sales').findOne({ 'items.item_id': cart[0].item_id });
  assert.equal(saved.total_companyprice, 57.5);
  assert.equal(Number(saved.sales_total), 180);
  for (const record of records) {
    const line = saved.items.find(row => row.item_id === String(record._id));
    assert.equal(line.company_price_total, record.company_price * 2);
  }
  // An edit keeps the sale-time unit costs even if the catalogue changes.
  await db.collection('items').updateMany({ _id: { $in: records.map(record => record._id) } },
    { $set: { company_price: 80 } });
  const changed = cart.map((line, i) => ({ ...line, item_quantity: i === 0 ? '3' : '2',
    item_price_total: i === 0 ? '135' : '90', company_price_total: '80' }));
  const { runWithRequestContext } = require('../src/utils/request-context');
  const requestContext = {
    license: new ObjectId(context.licenseId), currentBranch: new ObjectId(context.branchId),
    loggedUser: new ObjectId(context.userId),
  };
  const edited = await runWithRequestContext(requestContext,
    () => sales.processSale({ ...payment, sales_total: '225', multi_payment: { Cash: 225 },
      items: changed }, String(saved._id), 'Edit', context));
  assert.equal(edited.status, true, edited.message);
  const updated = await db.collection('sales').findOne({ _id: saved._id });
  assert.equal(updated.total_companyprice, 68.75);

});

test('day-end uses the extended checkout cost once and preserves historical line costs', async () => {
  const itemId = new ObjectId();
  await db.collection('items').insertOne({
    _id: itemId, license: BaseModel.license, branch_id: BaseModel.currentBranch,
    name: 'Soda', unit: 'qty', selling_price: 3, company_price: 2,
    quantity: 12, available_quantity: 12, item_status: 'active', status: 1, tax: 0,
  });
  const result = await sales.processSale({
    sales_total: '6', sales_total_company_price: '2', customer_name: 'Walk-In-Customer',
    payment_mode: 'Cash', multi_payment: { Cash: 6 }, items: [{
      item_id: String(itemId), item_quantity: '2', sale_inline_item_price: '3',
      item_price_total: '6', company_price_total: '2',
    }],
  }, '', 'Add', context);
  assert.equal(result.status, true, result.message);
  const saved = await db.collection('sales').findOne({ 'items.item_id': String(itemId) });
  const summary = await sales.getSalesSummaryReportsData({
    match: { _id: saved._id }, branchObjectIds: [BaseModel.currentBranch],
  });
  assert.deepEqual([summary.net_sales, summary.cogs, summary.gross_profit], [6, 4, 2]);
  assert.equal(saved.total_companyprice, 4);
  async function dayEnd(id) {
    const match = { _id: id };
    const { productAgg: [product] } = await sales.getDailySalesReportAggregates({
      match, cancellationMatch: match,
    });
    return [product.totalQty, product.subtotal, product.totalCompanyPrice,
      product.subtotal - product.totalCompanyPrice];
  }
  assert.deepEqual(await dayEnd(saved._id), [2, 6, 4, 2]);
  // A saved receipt can already belong to tomorrow at the outlet.
  const { branchTimezone } = require('../src/utils/date-preference');
  const outlet = await db.collection('branches').findOne({ _id: BaseModel.currentBranch });
  const day = require('moment-timezone').tz(saved.date, branchTimezone(outlet)).format('YYYY-MM-DD');
  const controller = require('../src/controllers/sales.controller');
  const { runWithRequestContext } = require('../src/utils/request-context');
  const requestContext = { currentBranch: new ObjectId(context.branchId),
    license: new ObjectId(context.licenseId), loggedUser: new ObjectId(context.userId) };
  const response = await runWithRequestContext(requestContext, () => controller.dailySalesReports({
    query: { branch: context.branchId, starting_date: day, ending_date: day },
    user: { usertype: 'super_admin', license: BaseModel.license },
  }, { status(code) { this.code = code; return this; }, json(body) { return body; } }));
  assert.equal(response.status, true, JSON.stringify(response));
  const soda = response.data.product_details.find(product => product.product_name === 'Soda');
  assert.deepEqual([soda.product_qty, soda.product_subtotal, soda.product_profit], [2, 6, 2]);
  await db.collection('items').updateOne({ _id: itemId }, { $set: { quantity: 50, available_quantity: 50 } });
  for (const submittedCost of ['2', '40']) {
    const priorIds = await db.collection('sales').distinct('_id');
    const bulk = await sales.processSale({
      sales_total: '60', sales_total_company_price: submittedCost, customer_name: 'Walk-In-Customer',
      payment_mode: 'Cash', multi_payment: { Cash: 60 }, items: [{
        item_id: String(itemId), item_quantity: '20', sale_inline_item_price: '3',
        item_price_total: '60', company_price_total: submittedCost,
      }],
    }, '', 'Add', context);
    assert.equal(bulk.status, true, bulk.message);
    const twenty = await db.collection('sales').findOne({ _id: { $nin: priorIds }, 'items.item_id': String(itemId) });
    assert.equal(twenty.total_companyprice, 40);
    assert.deepEqual(await dayEnd(twenty._id), [20, 60, 40, 20]);
  }
  for (const [line, cost] of [
    [{ company_price: '2' }, 4],
    [{ company_price: '2', company_price_total: '' }, 4],
    [{ company_price: '2', company_price_total: 0 }, 0],
    [{ company_price_total: 2 }, 2],
  ]) {
    const sale = { items: [{ item_quantity: '2', total_amount: '6', ...line }] };
    const { insertedId } = await db.collection('sales').insertOne(sale);
    assert.deepEqual(await dayEnd(insertedId), [2, 6, cost, 6 - cost]);
    assert.deepEqual(await db.collection('sales').findOne({ _id: insertedId }), sale);
  }
});

test('quick items require opt-in at creation and payment and cannot reprice a matching product', async () => {
  const branchId = new ObjectId(context.branchId), license = new ObjectId(context.licenseId);
  const products = db.collection('items');
  const enable = async value => {
    await db.collection('branches').updateOne({_id:branchId},{$set:{sales_save_quick_items:value}});
    context.branchSettings = await db.collection('branches').findOne({_id:branchId});
  };
  const create = async (name, amount = 70) => {
    const result = await items.createInstantItem({items_name:name,items_quantity:1,items_selling_price:amount,
      items_tax:5,items_tax_type:'inclusive'}, {...context, quickSaleEntry:true});
    assert.equal(result.status,true);
    return products.findOne({_id:new ObjectId(result.data.id || result.data._id)});
  };
  const pay = async row => {
    const amount=row.selling_price;
    const result=await sales.processSale({sales_total:String(amount),payment_mode:'Cash',multi_payment:{Cash:amount},
      customer_name:'Walk-In-Customer',items:[{item_id:String(row._id),item_quantity:'1',item_price_total:String(amount),
      sale_inline_item_price:String(amount),tax:5,tax_type:'inclusive',item_status:'instant'}]},'','Add',context);
    assert.equal(result.status,true,JSON.stringify(result));
    const saved=await db.collection('sales').findOne({'items.item_id':String(row._id)});
    assert.equal(Number(saved.sales_total),amount);
    assert.equal((await products.findOne({_id:row._id})).item_status,'instant');
  };
  const count = () => products.countDocuments({item_status:'regular',name:/^sample tea$/i});
  await enable(false);
  await pay(await create('Sample Tea'));
  assert.equal(await count(),0);
  const old=await create('Sample Tea');
  await enable(true);
  await pay(old);
  assert.equal(await count(),0);
  const draft=await create('Sample Tea');
  assert.equal(draft.quick_catalogue_candidate,true);
  assert.equal(await count(),0);
  await pay(draft);
  assert.equal(await count(),1);
  await pay(await create('SAMPLE   TEA',95));
  assert.equal(await count(),1);
  const product=await products.findOne({item_status:'regular',name:'Sample Tea'});
  assert.equal(product.selling_price,70);
  assert.equal(product.track_inventory,false);
  assert.equal(product.isAvailable,true);
  assert.equal(product.tax,5);
  await pay(await create('Quick sale'));
  assert.equal(await products.countDocuments({item_status:'regular',name:'Quick sale'}),0);
  const another=await create('Do not save');
  await enable(false);
  await pay(another);
  assert.equal(await products.countDocuments({item_status:'regular',name:'Do not save'}),0);
});

for (const race of [false, true]) {
  test('saved register bill is counted once after an item read outage, racing recovery: ' + race, async (t) => {
    const session = new ObjectId();
    const deviceId = 'test-posting';
    const key = { _id: session };
    const registers = db.collection('cashregister');
    await registers.insertOne({ ...key, license: BaseModel.license, branch_id: BaseModel.currentBranch,
      register_status: 'Opened', register_sales: [], current_user_id: BaseModel.loggedUser,
      lock_device_id: deviceId, register_id: new ObjectId(), opening_float: 100 });
    const created = await items.createInstantItem({ items_name: 'Checkout outage ' + race,
      items_quantity: 1, items_selling_price: '42', items_tax: '0', items_tax_type: 'inclusive' }, context);
    assert.equal(created.status, true, created.message);
    const item = await db.collection('items').findOne({ name: 'Checkout outage ' + race });
    const bill = { billing_transaction_id: 'test-register-posting-' + race };
    const invoices = db.collection('sales');
    const prototype = Object.getPrototypeOf(items);
    const lookup = prototype.findItemById;
    t.mock.method(prototype, 'findItemById', async function (...args) {
      const saved = await invoices.findOne(bill);
      if (saved) {
        if (race) {
          const RegisterRepository = require('../src/repositories/register.repository');
          const journal = await registers.findOne(key);
          await new RegisterRepository().finishCheckout(journal, journal.checkout_locks[0], saved.sales_id);
        }
        throw new Error('Simulated item read outage after insert');
      }
      return lookup.apply(this, args);
    });
    const result = await sales.processSale({ ...bill, sales_total: '42', payment_mode: 'Cash',
      cash_received: '50', multi_payment: { Cash: 42 }, register_id: String(session),
      customer_name: 'Walk-In-Customer', items: [{ item_id: String(item._id), item_quantity: '1',
        item_price_total: '42', sale_inline_item_price: '42', tax: 0, tax_type: 'inclusive', item_status: 'instant' }],
    }, '', 'Add', { ...context, deviceId });
    const saved = await invoices.findOne(bill);
    assert.ok(saved, result.message);
    assert.equal(await invoices.countDocuments(bill), 1);
    assert.equal(result.status, false);
    assert.equal(result.stockUncertain, true);
    assert.equal(result.savedNumber, saved.sales_id);
    assert.match(result.message, /do not collect again/i);
    const journal = await registers.findOne(key);
    assert.equal(journal.checkout_locks.length, 0);
    assert.equal(journal.register_sales.length, 1);
    assert.equal(String(journal.register_sales[0].sales_id), String(saved._id));
    assert.equal(journal.register_sales[0].register_amount, 42);
    assert.equal(journal.register_sales[0].sale_no, saved.sales_id);
  });
}

test('first register payment survives eight bill numbers already issued at a sibling outlet', async (t) => {
  const previous = BaseModel.currentBranch;
  const branch = new ObjectId();
  BaseModel.currentBranch = branch;
  t.after(() => { BaseModel.currentBranch = previous; });
  const cashier = { _id: BaseModel.loggedUser };
  await db.collection('users').updateOne(cashier, { $push: { branch_access: { branch_id: branch } } });
  t.after(() => db.collection('users').updateOne(cashier, { $pull: { branch_access: { branch_id: branch } } }));
  const outlet = { ...context, branchId: String(branch), salesPrefix: 'R2' };
  const repository = require('../src/repositories/sale.repository');
  const other = new ObjectId();
  const license = BaseModel.license;
  await db.collection('branches').insertMany([branch, other].map(_id => ({
    _id, license, sales_prefix: outlet.salesPrefix,
  })));
  const invoices = db.collection('sales');
  for (let i = 0; i < 8; i++) {
    const sales_id = await repository.generateSalesIdForBranch(other, { fallbackPrefix: outlet.salesPrefix });
    await invoices.insertOne({ license, branch_id: other, sales_id });
  }
  const session = new ObjectId();
  const deviceId = 'test-sibling';
  const registers = db.collection('cashregister');
  await registers.insertOne({ _id: session, license, branch_id: BaseModel.currentBranch,
    register_status: 'Opened', register_sales: [], current_user_id: BaseModel.loggedUser,
    lock_device_id: deviceId, register_id: new ObjectId(), opening_float: 100 });
  const created = await items.createInstantItem({ items_name: 'First sale at sibling outlet',
    items_quantity: 1, items_selling_price: '42', items_tax: '0', items_tax_type: 'inclusive' }, outlet);
  assert.equal(created.status, true, created.message);
  const item = await db.collection('items').findOne({ name: 'First sale at sibling outlet' });
  const bill = { billing_transaction_id: 'test-register-sibling' };
  const result = await sales.processSale({ ...bill, sales_total: '42', payment_mode: 'Cash',
    cash_received: '50', multi_payment: { Cash: 42 }, register_id: String(session),
    customer_name: 'Walk-In-Customer', items: [{ item_id: String(item._id), item_quantity: '1',
      item_price_total: '42', sale_inline_item_price: '42', tax: 0, tax_type: 'inclusive', item_status: 'instant' }],
  }, '', 'Add', { ...outlet, deviceId });
  const journal = await registers.findOne({ _id: session });
  assert.equal(journal.checkout_locks.length, 0);
  assert.equal(result.status, true, result.message);
  assert.equal(await invoices.countDocuments(bill), 1);
  const saved = await invoices.findOne(bill);
  assert.match(saved.sales_id, /^R2-[A-Z0-9]{4}-000009$/);
  assert.equal(String(saved.branch_id), String(branch));
  assert.equal(await invoices.countDocuments({ branch_id: other }), 8);
  assert.equal(journal.register_sales.length, 1);
  assert.equal(journal.register_sales[0].register_amount, 42);
  assert.equal(journal.register_sales[0].sale_no, saved.sales_id);
});

test('counter open amount snapshots inclusive tax and tender, replays once and never writes Items', async () => {
  const quick = require('../src/services/quick-sale');
  const branch = await db.collection('branches').findOne({ _id: new ObjectId(context.branchId) });
  const tax = { _id: new ObjectId(), branch_id: branch._id, license: branch.license, name: 'VAT', rate: 20 };
  await db.collection('grouptax').insertOne(tax);
  Object.assign(branch, { currencyCode: 'GBP', module_tax_enable: true, default_tax: tax._id,
    quick_sale_name: 'Delivery', quick_sale_method: 'Cash', printall: true, sales_save_quick_items: true });
  const config = await quick.configuration(db, branch);
  const amount = 12.5;
  const request = {
    idempotencyKey: require('node:crypto').randomUUID(),
    quick_sale: { branch: config.branch, currency: 'GBP', digits: 2, tax: config.tax.id,
      method: 'Cash', name: 'Delivery' },
    customer_name: 'Walk-in customer', sales_total: amount, payment_mode: 'Cash',
    multi_payment: { Cash: amount }, cash_received: amount,
    items: [{ item_id: config.id, item_name: 'Delivery', item_unit: 'qty', item_quantity: 1,
      item_status: 'instant', sale_inline_item_price: amount, item_price_total: amount,
      tax: 20, tax_type: 'inclusive' }],
  };
  const ctx = { ...context, counterCheckout: true, quickSaleAllowed: true, branchSettings: branch };
  const submit = (changes = {}, policy = {}) => sales.processSale(structuredClone({ ...request, ...changes }),
    '', 'Add', { ...ctx, ...policy });
  const before = await db.collection('items').countDocuments();
  const count = await db.collection('sales').countDocuments();
  for (const invalid of [0, -1, 1.001, 1000001, Infinity]) {
    assert.equal((await submit({ sales_total: invalid, multi_payment: { Cash: invalid } })).status, false);
  }
  assert.equal((await submit({}, { quickSaleAllowed: false })).status, false);
  for (const change of [{ quick_sale_name: 'New' }, { quick_sale_enable: false }, { quick_sale_method: 'Card' }]) {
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
  assert.equal(saved.items[0].item_status, 'instant');
  assert.equal(saved.items[0].item_name, 'Delivery');
  assert.equal(saved.items[0].tax, 20);
  assert.equal(saved.items[0].track_inventory, false);
  const report = require('../src/services/business-metrics').saleContribution(saved, {
    id: branch._id, license: branch.license, currency: 'GBP', currencyDigits: 2, timezone: 'Europe/London',
  });
  assert.equal(report.entries[0].billedSalesMinor, 1250);
  assert.equal(report.entries[0].completedSales, 1);
  assert.equal((await submit({ idempotencyKey: require('node:crypto').randomUUID() })).status, true);
  await db.collection('payment_method').insertOne({ branch_id: branch._id, license: branch.license,
    payment_field: 'Cash', enabled: false });
  assert.equal((await submit()).data.duplicate, true);
  const rejected = await submit({ idempotencyKey: require('node:crypto').randomUUID() });
  assert.equal(rejected.data.submission_outcome, 'not_saved');
  assert.equal(await db.collection('sales').countDocuments(), count + 2);
  const returned = await require('../src/repositories/sale.repository').returnSalesOrder({
    sales_id: String(saved._id), items: [], items_return: saved.items, extra_discount: 0,
    extra_discount_type: 'percent', round_off_check: false, print: false,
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
  await db.collection('payment_method').insertMany([
    { payment_field: 'Cash', enabled: false },
    { payment_field: 'Card', terminal: true },
    { payment_field: 'QR Pay' },
    { payment_field: 'Bank', requires_reference: true },
    { payment_field: 'Voucher' },
  ].map(row => ({ ...row, license: branch.license, branch_id: branch._id })));
  const configured = await quick.configuration(db, branch);
  assert.deepEqual(configured.methods, ['Voucher']);
  assert.equal(configured.method, '');
  assert.equal(other.method, 'Cash');
});

test('a stale counter can hold a sale after registers are disabled without changing the old shift', async () => {
  const branch_id = BaseModel.currentBranch;
  const license = BaseModel.license;
  const register_id = new ObjectId();
  const session = new ObjectId();
  const registers = db.collection('cashregister');
  const key = { _id: session };
  await registers.insertOne({ ...key, register_id, branch_id, license, register_status: 'Closed',
    register_sales: [], opening_float: 100, closing_expected: 100, closing_counted: 100 });
  const frozen = await registers.findOne(key);
  const created = await items.createInstantItem({ items_name: 'Disabled register hold',
    items_quantity: 1, items_selling_price: '7', items_tax: '0', items_tax_type: 'inclusive' }, context);
  assert.equal(created.status, true, created.message);
  const item = await db.collection('items').findOne({ name: 'Disabled register hold' });
  const bill = { billing_transaction_id: 'disabled-register-hold' };
  const idempotencyKey = require('node:crypto').randomUUID();
  const submit = (enabled, counterCheckout = true) => sales.processSale({
    ...bill, idempotencyKey, register_id: String(session), customer_name: 'Synthetic customer',
    sales_total: '7', sale_process: 'Hold', payment_mode: '', unpaid: 'true',
    items: [{ item_id: String(item._id), item_quantity: 1, item_price: 7, item_price_total: 7,
      total_amount: 7, tax: 0, tax_type: 'inclusive', sales_type: 'instant', instant_status: 'ok' }],
  }, '', 'Hold', { ...context, counterCheckout, branchSettings: {
    _id: branch_id, license, cash_register_enable: enabled, register: [{ register_id }],
  } });
  const invoices = db.collection('sales');
  for (const attempt of [() => submit(true), () => submit(undefined), () => submit(false, false)]) {
    assert.equal((await attempt()).status, false);
    assert.equal(await invoices.countDocuments(bill), 0);
  }
  const result = await submit(false);
  assert.equal(result.status, true, result.message);
  const saved = await invoices.findOne(bill);
  assert.equal(saved.sale_process, 'Hold');
  assert.equal(saved.payment_status, 'Unpaid');
  assert.ok(!saved.cashregister_id);
  assert.equal((await submit(false)).status, true);
  assert.equal(await invoices.countDocuments(bill), 1);
  assert.deepEqual(await registers.findOne(key), frozen);
});

for (const process of ['Hold', 'Add', 'Edit']) {
  test('an unavailable outlet cannot turn an unpaid ' + process + ' into an unregistered payment', async (t) => {
    const { runWithRequestContext } = require('../src/utils/request-context');
    const branches = require('../src/repositories/branch.repository');
    const lookup = branches.findById;
    t.after(() => { branches.findById = lookup; });
    const license = BaseModel.license, branch_id = BaseModel.currentBranch;
    const scope = { license, currentBranch: branch_id, loggedUser: BaseModel.loggedUser };
    const counter = { ...context, counterCheckout: true };
    const created = await items.createInstantItem({ items_name: 'Outlet policy ' + process,
      items_quantity: 1, items_selling_price: '7', items_tax: '0', items_tax_type: 'inclusive' }, context);
    assert.equal(created.status, true, created.message);
    const item = await db.collection('items').findOne({ name: 'Outlet policy ' + process });
    const order = { billing_transaction_id: 'outlet-policy-' + process };
    const cart = () => ({ sales_total: '7', customer_name: 'Synthetic customer',
      items: [{ item_id: String(item._id), item_quantity: 1, item_price: 7, item_price_total: 7,
        total_amount: 7, tax: 0, tax_type: 'inclusive', sales_type: 'instant', instant_status: 'ok' }] });
    const invoices = db.collection('sales');
    const initial = process === 'Edit' ? 'Add' : process;
    const unpaid = () => ({ ...cart(), payment_mode: '', unpaid: 'true' });
    const createdOrder = await sales.processSale({ ...order, ...unpaid(), sale_process: initial },
      '', initial, { ...counter, branchSettings: { cash_register_enable: false } });
    assert.equal(createdOrder.status, true, createdOrder.message);
    if (process === 'Edit') {
      const added = await invoices.findOne(order);
      const edit = await runWithRequestContext(scope, () => sales.processSale(
        { ...unpaid(), sale_process: 'Edit' }, String(added._id), 'Edit', counter));
      assert.equal(edit.status, true, edit.message);
    }
    const previous = await invoices.findOne(order);
    assert.equal(previous.sale_process, process);
    assert.ok(!previous.cashregister_id);
    assert.equal(previous.payment_status, 'Unpaid');
    const payment = () => ({ ...cart(), payment_mode: 'Cash', cash_received: '10',
      multi_payment: { Cash: 7 }, unpaid: 'false' });
    const settle = (register_id) => runWithRequestContext(scope, () => sales.processSale(
      { ...payment(), register_id, sale_process: 'Edit' }, String(previous._id), 'Edit', counter));
    for (const unavailable of [async () => { throw Error('Simulated outlet outage'); }, async () => null]) {
      branches.findById = unavailable;
      const refused = await settle();
      assert.equal(refused.status, false);
      assert.match(refused.message, /outlet settings/i);
      assert.deepEqual(await invoices.findOne(order), previous);
    }
    branches.findById = lookup;
    const outlets = db.collection('branches');
    const original = await outlets.findOne({ _id: branch_id, license });
    t.after(() => outlets.replaceOne({ _id: branch_id, license }, original));
    await outlets.updateOne({ _id: branch_id, license }, {
      $set: { cash_register_enable: true, register: [{ register_id: new ObjectId() }] },
    });
    const stillRequired = await settle();
    assert.equal(stillRequired.status, false);
    assert.match(stillRequired.message, /open or resume a register/i);
    assert.deepEqual(await invoices.findOne(order), previous);
    await outlets.updateOne({ _id: branch_id, license }, { $set: { cash_register_enable: false } });
    // The old session can be missing, still open, or absent from the tab.
    const key = { _id: new ObjectId() };
    const registers = db.collection('cashregister');
    if (process === 'Add') {
      await registers.insertOne({ ...key, branch_id, license, register_id: new ObjectId(),
        register_status: 'Opened', current_user_id: BaseModel.loggedUser,
        lock_device_id: 'unknown', opening_float: 20, register_sales: [] });
      t.after(() => registers.deleteOne(key));
    }
    const before = await registers.findOne(key);
    const beforeProfile = global.process.env.POSNIC_MANAGED_PROFILE;
    global.process.env.POSNIC_MANAGED_PROFILE = 'training';
    try {
      const managed = await settle(process === 'Edit' ? undefined : String(key._id));
      assert.equal(managed.status, false);
      assert.match(managed.message, /assigned register/i);
      assert.deepEqual(await invoices.findOne(order), previous);
      assert.deepEqual(await registers.findOne(key), before);
    } finally {
      if (beforeProfile === undefined) delete global.process.env.POSNIC_MANAGED_PROFILE;
      else global.process.env.POSNIC_MANAGED_PROFILE = beforeProfile;
    }
    const settled = await settle(process === 'Edit' ? undefined : String(key._id));
    assert.deepEqual(await registers.findOne(key), before);
    assert.equal(settled.status, true, settled.message);
    const paid = await invoices.findOne(order);
    assert.equal(paid.payment_status, 'Paid');
    assert.ok(!paid.cashregister_id);
    assert.equal(await invoices.countDocuments(order), 1);
  });
}

test('a new counter payment needs a successful outlet lookup even with a cached disabled setting', async (t) => {
  const branches = require('../src/repositories/branch.repository');
  const lookup = branches.findById;
  t.after(() => { branches.findById = lookup; });
  const created = await items.createInstantItem({ items_name: 'Outlet policy checkout',
    items_quantity: 1, items_selling_price: '7', items_tax: '0', items_tax_type: 'inclusive' }, context);
  assert.equal(created.status, true, created.message);
  const item = await db.collection('items').findOne({ name: 'Outlet policy checkout' });
  const order = { billing_transaction_id: 'outlet-policy-checkout' };
  for (const unavailable of [async () => null, async () => { throw Error('Simulated outlet outage'); }]) {
    branches.findById = unavailable;
    const counter = await sales.enrichSaleContext({ ...context, counterCheckout: true,
      branchSettings: { cash_register_enable: false } });
    const result = await sales.processSale({ ...order, sales_total: '7', customer_name: 'Synthetic',
      payment_mode: 'Cash', cash_received: '10', multi_payment: { Cash: 7 },
      items: [{ item_id: String(item._id), item_quantity: 1, item_price: 7, item_price_total: 7,
        total_amount: 7, tax: 0, tax_type: 'inclusive', sales_type: 'instant', instant_status: 'ok' }],
    }, '', 'Add', counter);
    assert.equal(result.status, false);
    assert.match(result.message, /outlet settings/i);
    assert.equal(await db.collection('sales').countDocuments(order), 0);
  }
});

for (const missing of [false, true]) {
  test('cashier revoked during checkout, missing first product: ' + missing, async (t) => {
    const license = BaseModel.license, branch_id = BaseModel.currentBranch;
    const deviceId = 'test-revocation', session = new ObjectId(), actor = { _id: BaseModel.loggedUser };
    const shifts = db.collection('cashregister'), products = db.collection('items');
    const staff = db.collection('users');
    await shifts.insertOne({ _id: session, license, branch_id, register_status: 'Opened',
      register_sales: [], current_user_id: actor._id, lock_device_id: deviceId, register_id: new ObjectId() });
    const records = [1, 2].map(i => ({ _id: new ObjectId(), license, branch_id,
      name: 'Till access change ' + i, unit: 'qty', selling_price: 45, company_price: 12,
      quantity: 12, available_quantity: 12, track_inventory: true, negative_stock: false,
      item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive' }));
    await products.insertMany(records);
    const repo = Object.getPrototypeOf(items), deduct = repo.deductStockIfAvailable;
    const quantities = () => Promise.all(records.map(async ({ _id }) =>
      (await products.findOne({ _id })).available_quantity));
    let debited;
    t.after(() => staff.updateOne(actor, { $unset: { registers: '' } }));
    t.mock.method(repo, 'deductStockIfAvailable', async function (...args) {
      const result = await deduct.apply(this, args);
      debited = await quantities();
      if (missing && debited.every(n => n === 10)) await products.deleteOne({ _id: records[0]._id });
      await staff.updateOne(actor, { $set: { registers: [{ register_id: new ObjectId() }] } });
      return result;
    });
    const bill = { billing_transaction_id: 'test-drawer-revocation-' + missing };
    const reply = await sales.processSale({ ...bill, sales_total: '180', payment_mode: 'Cash',
      cash_received: '180', multi_payment: { Cash: 180 }, register_id: String(session),
      customer_name: 'Walk-In-Customer', items: records.map(({ _id }) => ({
        item_id: String(_id), item_quantity: '2', sale_inline_item_price: '45', item_price_total: '90',
      })),
    }, '', 'Add', { ...context, deviceId });
    assert.deepEqual(debited, [10, 10]);
    assert.equal(reply.status, false);
    if (missing) {
      assert.equal((await products.findOne({ _id: records[1]._id })).available_quantity, 12);
      assert.equal(reply.stockUncertain, true);
      assert.match(reply.message, /check inventory/i);
    } else {
      assert.match(reply.message, /register changed/i);
      assert.deepEqual(await quantities(), [12, 12]);
    }
    assert.equal(await db.collection('sales').countDocuments(bill), 0);
    const shift = await shifts.findOne({ _id: session });
    assert.deepEqual(shift.register_sales, []);
    assert.equal(shift.checkout_locks, undefined);
  });
}

test('delayed cash sale cannot write or compensate twice after recovery', async (t) => {
    const license = BaseModel.license, branch_id = BaseModel.currentBranch;
    const deviceId = 'test-revocation', session = new ObjectId(), actor = { _id: BaseModel.loggedUser };
    const shifts = db.collection('cashregister'), products = db.collection('items');

    await shifts.insertOne({ _id: session, license, branch_id, register_status: 'Opened',
      register_sales: [], current_user_id: actor._id, lock_device_id: deviceId, register_id: new ObjectId() });
    const records = [1, 2].map(i => ({ _id: new ObjectId(), license, branch_id,
      name: 'Till access change ' + i, unit: 'qty', selling_price: 45, company_price: 12,
      quantity: 12, available_quantity: 12, track_inventory: true, negative_stock: false,
      item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive' }));
    await products.insertMany(records);

    const quantities = () => Promise.all(records.map(async ({ _id }) =>
      (await products.findOne({ _id })).available_quantity));
    const bill = { billing_transaction_id: 'test-delayed-checkout' };
    const repository = require('../src/repositories/sale.repository');
    const Register = require('../src/repositories/register.repository');
    const create = repository.createSaleUnique;
    let restored;
    t.mock.method(repository, 'createSaleUnique', async function (...args) {
      await shifts.updateOne({ _id: session }, { $set: { 'checkout_locks.0.started': new Date(0) } });
      const drawer = await shifts.findOne({ _id: session });
      await new Register().releaseUnstartedCheckout(drawer, drawer.checkout_locks[0], actor._id);
      restored = await quantities();
      return create.apply(this, args);
    });
    const reply = await sales.processSale({ ...bill, sales_total: '180', payment_mode: 'Cash',
      cash_received: '180', multi_payment: { Cash: 180 }, register_id: String(session),
      customer_name: 'Walk-In-Customer', items: records.map(({ _id }) => ({
        item_id: String(_id), item_quantity: '2', sale_inline_item_price: '45', item_price_total: '90',
      })),
    }, '', 'Add', { ...context, deviceId });

    assert.deepEqual(restored, [12, 12], reply.message);
    assert.equal(reply.status, false);
    assert.equal(reply.stockUncertain, true);
    assert.deepEqual(await quantities(), [12, 12]);
    assert.equal(await db.collection('sales').countDocuments(bill), 0);
    const shift = await shifts.findOne({ _id: session });
    assert.deepEqual(shift.register_sales, []);
    assert.deepEqual(shift.checkout_locks, []);
});

test('parked stock honors explicit outlet access through retirement', async () => {
  const stock = require('../src/services/parked-sale-stock');
  const products = db.collection('items');
  const scope = { license: BaseModel.license, branch_id: BaseModel.currentBranch };
  const item = { _id: new ObjectId(), license: scope.license, branch_access: [{ branch_id: scope.branch_id }],
    track_inventory: true, available_quantity: 5 };
  await products.insertOne(item);
  const key = { _id: item._id };
  const audit = { document: new ObjectId(), attempt: new ObjectId() };
  await db.collection('sales').insertOne({
    ...scope, _id: audit.document, parked_checkout_locks: [{ attempt: audit.attempt }],
  });
  const plan = () => stock.plan(db, scope, [{ item_id: item._id, item_quantity: 2, process: 'add' }], audit);
  const marker = await plan();
  assert.equal(await stock.reserve(db, scope, marker), true);
  assert.equal((await products.findOne(key)).available_quantity, 3);
  await stock.retire(db, scope, marker);
  assert.deepEqual((await products.findOne(key)).parked_stock, {});
  await products.updateOne(key, { $set: { branch_id: scope.branch_id, branch_access: [{ branch_id: new ObjectId() }] } });
  await assert.rejects(plan(), /outlet/);
  await products.updateOne(key, { $unset: { branch_access: '' } });
  assert.equal((await plan()).lines.length, 1);
});

test('register checkout commits one stock debit and tender across a lost reply and retry', async t => {
  const Register = require('../src/repositories/register.repository');
  const branchId = new ObjectId(context.branchId);
  const license = new ObjectId(context.licenseId);
  const actor = new ObjectId(context.userId);
  const register = new ObjectId();
  const user = { _id: actor, license, usertype:'cashier', activate:true, registers:[register] };
  await db.collection('users').replaceOne({_id:actor}, user, {upsert:true});
  await db.collection('branches').updateOne({_id:branchId},{$set:{
    cash_register_enable:true,register:[{register_id:register,register_name:'Checkout'}]
  }});
  const repo = new Register({branchId,licenseId:license,user,getCollection:async name=>db.collection(name)});
  const deviceId = 'fixture-one';
  const opened=await repo.registeraddInsert({register_Id:String(register), opening_float:'40', lock_device_id:deviceId});
  assert.equal(opened.status,true,opened.message);
  const row={_id:new ObjectId(opened.data)};
  const id=new ObjectId();
  await db.collection('items').insertOne({_id:id,license,branch_id:branchId,name:'Training tea',
    unit:'qty',selling_price:21,company_price:10,quantity:12,available_quantity:12,
    track_inventory:true,negative_stock:false,item_status:'active',status:1,tax:0,tax_type:'inclusive'});
  const submit=(idempotencyKey='training-payment-one',register_id=opened.data)=>sales.processSale({idempotencyKey,register_id,
    sales_total:'42',customer_name:'Walk-In-Customer',payment_mode:'Cash',multi_payment:{Cash:42},
    items:[{item_id:String(id),item_quantity:'2',sale_inline_item_price:'21',item_price_total:'42'}]
  },'','Add',{...context,deviceId,counterCheckout:true});
  const saved = Register.prototype.finishCheckout;
  t.after(()=>{Register.prototype.finishCheckout=saved;});
  Register.prototype.finishCheckout=async()=>{throw Error('synthetic interruption after bill insert');};
  const first=await submit();
  Register.prototype.finishCheckout=saved;
  assert.equal(first.status,true,first.message);
  const pending=await db.collection('cashregister').findOne(row);
  assert.equal(pending.checkout_locks.length,1);
  assert.equal(pending.register_sales.length,0);
  const retry=await submit();
  assert.equal(retry.data.duplicate,true,retry.message);
  assert.equal(String(first.data._id),String(retry.data._id));
  assert.equal(await db.collection('sales').countDocuments({cashregister_id:opened.data}),1);
  assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,10);
  // A refused close must not publish another till's pending tender.
  const beforeClose = await db.collection('cashregister').findOne(row);
  const refused = await repo.registercloseUpdate({
    cash_register_id: opened.data, lock_device_id: 'fixture-other',
  });
  assert.equal(refused.statusCode, 409);
  assert.deepEqual(await db.collection('cashregister').findOne(row), beforeClose);
  const close=()=>repo.registercloseUpdate({cash_register_id:opened.data,lock_device_id:deviceId});
  assert.equal((await close()).statusCode,409);
  const closed=await close();
  assert.equal(closed.data.closing_expected,82);
  const actual=await db.collection('cashregister').findOne(row);
  assert.equal(actual.checkout_locks.length,0);
  assert.equal(actual.register_sales.length,1);
  assert.equal(actual.register_sales[0].sale_no,first.data.sale_number);
  assert.equal(String(actual.register_sales[0].sales_id),String(first.data._id));

  const next=await repo.registeraddInsert({register_Id:String(register),opening_float:'10',lock_device_id:deviceId});
  assert.equal(next.status,true);
  const repeat=()=>submit('training-repeat',next.data);
  const results=await Promise.all([repeat(),repeat()]);
  assert.ok(results.every(r=>r.status),results.map(r=>r.message).join(', '));
  assert.equal(String(results[0].data._id),String(results[1].data._id));
  assert.equal(await db.collection('sales').countDocuments({cashregister_id:next.data}),1);
  const after=await db.collection('cashregister').findOne({_id:new ObjectId(next.data)});
  assert.equal(after.register_sales.length,1);
  assert.equal(after.checkout_locks.length,0);
  assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,8);
  await db.collection('users').updateOne({_id:actor},{$set:{registers:[new ObjectId()]}});
  assert.equal((await submit('training-revoked',next.data)).status,false);
  assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,8);
  assert.equal(await db.collection('sales').countDocuments({cashregister_id:next.data}),1);
  const balanced=await repo.registercloseUpdate({cash_register_id:next.data,lock_device_id:deviceId});
  assert.equal(balanced.data.closing_expected,52);
});

for (const mode of ['revoked', 'missing', 'lost debit reply', 'lost release reply']) {
  test('drawer checkout stock recovery: ' + mode, async (t) => {
    const missing = mode === 'missing';
    const license = BaseModel.license, branch_id = new ObjectId(), drawer = new ObjectId();
    const prior = BaseModel.currentBranch;
    BaseModel.currentBranch = branch_id;
    t.after(() => { BaseModel.currentBranch = prior; });
    await db.collection('branches').insertOne({ _id: branch_id, license, sales_prefix: 'TR',
      cash_register_enable: true, register: [{ register_id: drawer }] });
    const deviceId = 'test-revocation', session = new ObjectId(), actor = { _id: new ObjectId() };
    const shifts = db.collection('cashregister'), products = db.collection('items');
    const staff = db.collection('users');
    const cashier = actor._id;
    await staff.insertOne({ ...actor, license, activate: true, usertype: 'cashier',
      branch_access: [{ branch_id }], registers: [drawer] });
    await shifts.insertOne({ _id: session, license, branch_id, register_status: 'Opened',
      register_sales: [], current_user_id: actor._id, lock_device_id: deviceId, register_id: drawer });
    const records = [1, 2].map(i => ({ _id: new ObjectId(), license, branch_id,
      name: 'Till access change ' + i, unit: 'qty', selling_price: 45, company_price: 12,
      quantity: 12, available_quantity: 12, track_inventory: true, negative_stock: false,
      item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive' }));
    await products.insertMany(records);
    const repo = Object.getPrototypeOf(items), deduct = repo.deductStockIfAvailable;
    const quantities = () => Promise.all(records.map(async ({ _id }) =>
      (await products.findOne({ _id })).available_quantity));
    let debited;
    t.after(() => staff.updateOne(actor, { $unset: { registers: '' } }));
    t.mock.method(repo, 'deductStockIfAvailable', async function (...args) {
      const result = await deduct.apply(this, args);
      debited = await quantities();
      if (mode === 'lost debit reply' && debited.every(n => n === 10)) throw Error('lost debit reply');
      if (missing && debited.every(n => n === 10)) await products.deleteOne({ _id: records[0]._id });
      await staff.updateOne(actor, { $set: { registers: [{ register_id: new ObjectId() }] } });
      return result;
    });
    if (mode === 'lost release reply') {
      const restore = repo.restoreReservation;
      t.mock.method(repo, 'restoreReservation', async function (...args) {
        const result = await restore.apply(this, args);
        if (String(args[0]) === String(records[0]._id)) throw Error('lost release reply');
        return result;
      });
    }
    const bill = { billing_transaction_id: 'test-drawer-revocation-' + mode };
    const reply = await sales.processSale({ ...bill, sales_total: '180', payment_mode: 'Cash',
      cash_received: '180', multi_payment: { Cash: 180 }, register_id: String(session),
      customer_name: 'Walk-In-Customer', items: records.map(({ _id }) => ({
        item_id: String(_id), item_quantity: '2', sale_inline_item_price: '45', item_price_total: '90',
      })),
    }, '', 'Add', { ...context, branchId: String(branch_id), userId: String(cashier), deviceId, counterCheckout: true });
    assert.deepEqual(debited, [10, 10]);
    assert.equal(reply.status, false);
    if (mode.startsWith('lost')) {
      assert.deepEqual(await quantities(), mode === 'lost debit reply' ? [12, 10] : [12, 12]);
      assert.equal(reply.stockUncertain, true);
      assert.match(reply.message, /check inventory/i);
    } else if (missing) {
      assert.equal((await products.findOne({ _id: records[1]._id })).available_quantity, 12);
      assert.equal(reply.stockUncertain, true);
      assert.match(reply.message, /check inventory/i);
    } else {
      assert.match(reply.message, /register changed/i);
      assert.deepEqual(await quantities(), [12, 12]);
    }
    assert.equal(await db.collection('sales').countDocuments(bill), 0);
    const shift = await shifts.findOne({ _id: session });
    assert.deepEqual(shift.register_sales, []);
    assert.equal(shift.checkout_locks, undefined);
  });
}

for (const phase of ['before invoice', 'during insert', 'after lost insert permission reply']) {
  test('recover delayed register checkout ' + phase, async t => {
    const license = BaseModel.license, branch_id = new ObjectId(), drawer = new ObjectId();
    const prior = BaseModel.currentBranch;
    BaseModel.currentBranch = branch_id;
    t.after(() => { BaseModel.currentBranch = prior; });
    await db.collection('branches').insertOne({ _id: branch_id, license, sales_prefix: 'TR',
      cash_register_enable: true, register: [{ register_id: drawer }] });
    const deviceId = 'test-revocation', session = new ObjectId(), actor = { _id: new ObjectId() };
    const shifts = db.collection('cashregister'), products = db.collection('items');
    const staff = db.collection('users');
    const cashier = actor._id;
    await staff.insertOne({ ...actor, license, activate: true, usertype: 'cashier',
      branch_access: [{ branch_id }], registers: [drawer] });
    await shifts.insertOne({ _id: session, license, branch_id, register_status: 'Opened',
      register_sales: [], current_user_id: actor._id, lock_device_id: deviceId, register_id: drawer });
    const records = [1, 2].map(i => ({ _id: new ObjectId(), license, branch_id,
      name: 'Till access change ' + i, unit: 'qty', selling_price: 45, company_price: 12,
      quantity: 12, available_quantity: 12, track_inventory: true, negative_stock: false,
      item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive' }));
    await products.insertMany(records);
    const Register = require('../src/repositories/register.repository');
    const repo = new Register({branchId: branch_id, licenseId:license, user: {...actor, usertype:'cashier'},
      getCollection: async name => db.collection(name)});
    const key = { _id: session };
    const read = () => shifts.findOne(key);
    const close = (device = deviceId) => repo.registercloseUpdate({
      cash_register_id:String(session), lock_device_id:device,
    });
    const quantities = () => Promise.all(records.map(async ({ _id }) =>
      (await products.findOne({ _id })).available_quantity));
    const bill = { billing_transaction_id: 'test-delayed-register-' + phase };
    await products.updateOne({_id:records[0]._id},{$set:{'_syncMeta.src':'remote'}});
    const writer = require('../src/repositories/sale.repository');
    const sibling = new ObjectId();
    const loseReply = phase === 'after lost insert permission reply';
    const prefix = loseReply ? 'R3' : 'D2';
    let claims = 0;
    if (loseReply) {
      // Commit the drawer change in MongoDB, then drop only its acknowledgement.
      const collection = Object.getPrototypeOf(shifts);
      const update = collection.updateOne;
      t.mock.method(collection, 'updateOne', async function (filter, change, ...rest) {
        const result = await update.call(this, filter, change, ...rest);
        if (this.collectionName === 'cashregister' && String(filter._id) === String(session) &&
            change.$set?.['checkout_locks.$.phase'] === 'writing' && result.modifiedCount === 1) {
          claims++;
          throw new Error('Lost reply after writing permission');
        }
        return result;
      });
    }
    const issued = [];
    for (let n = 1; n <= 8; n++) {
      issued.push({ license, branch_id:sibling, sales_id:await writer.buildSalesId(prefix, n) });
    }
    if (phase !== 'before invoice') await db.collection('sales').insertMany(issued);
    const method = phase === 'before invoice' ? 'createSaleUnique' : 'create';
    const original = writer[method];
    let observed;
    t.mock.method(writer, method, async function (...args) {
      const start = await read();
      const current = start.checkout_locks[0].phase;
      await shifts.updateOne(key, { $set: { 'checkout_locks.0.started': new Date(0) } });
      const before = await read();
      const refused = await close('other');
      const same = await read();
      if (phase === 'before invoice') {
        // Stop halfway through restoration and retry from two close requests.
        await products.updateOne({_id:records[1]._id},{$set:{track_inventory:false}});
      }
      const first = await close();
      const mid = await quantities();
      await products.updateOne({_id:records[1]._id},{$set:{track_inventory:true}});
      await Promise.all([close(), close()]);
      observed = {current, refused, same, before, first, mid, after:await quantities()};
      return original.apply(this,args);
    });
    const reply = await sales.processSale({ ...bill, sales_total: '180', payment_mode: 'Cash',
      cash_received: '180', multi_payment: { Cash: 180 }, register_id: String(session),
      customer_name: 'Walk-In-Customer', items: records.map(({ _id }) => ({
        item_id: String(_id), item_quantity: '2', sale_inline_item_price: '45', item_price_total: '90',
      })),
    }, '', 'Add', { ...context, salesPrefix:prefix, branchId: String(branch_id), userId: String(cashier), deviceId, counterCheckout: true });
    assert.equal(claims, loseReply ? 1 : 0);
    assert.ok(observed, reply.message);
    assert.equal(observed.refused.statusCode,409);
    assert.deepEqual(observed.same,observed.before);
    assert.equal(observed.first.statusCode,409);
    const stored = await read();
    const abandoned = phase === 'before invoice';
    assert.equal(observed.current, abandoned ? 'prepared' : 'writing');
    assert.deepEqual(observed.mid, abandoned ? [12,10] : [10,10]);
    assert.deepEqual(observed.after, abandoned ? [12,12] : [10,10]);
    assert.deepEqual(await quantities(),observed.after);
    assert.equal(reply.status,!abandoned);
    assert.equal(stored.checkout_locks.length,0);
    assert.equal(stored.register_sales.length,abandoned ? 0 : 1);
    assert.equal(await db.collection('sales').countDocuments({cashregister_id:String(session)}),abandoned ? 0 : 1);
    if (!abandoned) {
      const saved = await db.collection('sales').findOne({cashregister_id:String(session)});
      assert.equal(saved.sales_id, await writer.buildSalesId(prefix,9));
      assert.equal(stored.register_sales[0].sale_no, saved.sales_id);
      assert.equal(String(saved.branch_id), String(branch_id));
      assert.equal(String(stored.register_sales[0].sales_id), String(saved._id));
      assert.equal(stored.register_sales[0].register_amount, 180);
      assert.equal(stored.register_sales[0].register_paymentmode, 'Cash');
      assert.equal(await db.collection('sales').countDocuments({branch_id:sibling}),8);
    }
    if (abandoned) {
      assert.equal(reply.stockUncertain,true);
      assert.equal(stored.checkout_recoveries.length,1);
      assert.deepEqual(stored.parked_stock_cleanup,[]);
      const restored = await products.findOne({_id:records[0]._id});
      assert.equal(restored.parked_stock_revision,1);
      assert.deepEqual(restored.parked_stock,{});
      assert.equal(restored._syncMeta.src,'remote');
    }
  });
}
