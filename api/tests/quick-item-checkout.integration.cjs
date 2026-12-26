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

test('cash change includes only the tip collected at this till and short cash leaves no posting', async () => {
  const name = 'Tipped coffee';
  const created = await items.createInstantItem({ items_name: name, items_quantity: 1,
    items_selling_price: '42', items_tax: '0', items_tax_type: 'inclusive' }, context);
  assert.equal(created.status, true, created.message);
  const item = await db.collection('items').findOne({ name });
  const session = new ObjectId();
  const deviceId = 'test-coffee';
  const registers = db.collection('cashregister');
  await registers.insertOne({ _id: session, license: BaseModel.license, branch_id: BaseModel.currentBranch,
    register_status: 'Opened', register_sales: [], current_user_id: BaseModel.loggedUser,
    lock_device_id: deviceId, register_id: new ObjectId(), opening_float: 100 });
  const coffee = (received, collect) => ({
    billing_transaction_id: 'coffee-' + collect, sales_total: '42', payment_mode: 'Cash',
    register_id: String(session), cash_received: received, multi_payment: { Cash: collect ? 45.25 : 42 },
    tip_amount: '3.25', tip_in_total: collect, customer_name: 'Walk-In-Customer',
    items: [{ item_id: String(item._id), item_quantity: '1', item_price_total: '42',
      sale_inline_item_price: '42', tax: 0, tax_type: 'inclusive', item_status: 'instant' }],
  });
  const shop = { ...context, counterCheckout: true, deviceId, branchSettings: { staff_tips_enable: true } };
  const sale = (received, collect) => sales.processSale(coffee(received, collect), '', 'Add', shop);
  const short = await sale('45.24', true);
  assert.equal(short.status, false);
  assert.match(short.message, /cash received/i);
  const invoices = db.collection('sales');
  assert.equal(await invoices.countDocuments({ billing_transaction_id: 'coffee-true' }), 0);
  assert.equal((await registers.findOne({ _id: session })).register_sales.length, 0);
  for (const [collect, change] of [[true, 4.75], [false, 8]]) {
    const result = await sale('50', collect);
    assert.equal(result.status, true, result.message);
    const saved = await invoices.findOne({ billing_transaction_id: 'coffee-' + collect });
    assert.deepEqual([saved.sales_total, saved.tip_amount, saved.tip_in_total,
      saved.cash_received, saved.change_due], [42, 3.25, collect, 50, change]);
  }
  const journal = await registers.findOne({ _id: session });
  assert.equal(journal.checkout_locks.length, 0);
  assert.deepEqual(journal.register_sales.map(row => row.multi_payment.Cash), [45.25, 42]);
  // Opening float + collected tender. The separately paid tip never enters this drawer.
  const RegisterRepository = require('../src/repositories/register.repository');
  assert.equal(new RegisterRepository()._expectedCashAtClose(journal), 187.25);
  assert.deepEqual(journal.register_sales.map(row => row.register_amount), [45.25, 42]);

  // Classic's edit form omits both tip fields. A merchandise-only payment
  // must not silently replace the original collection or touch the drawer.
  const saved = await invoices.findOne({ billing_transaction_id: 'coffee-true' });
  const edit = coffee('50', true);
  delete edit.tip_amount;
  delete edit.tip_in_total;
  delete edit.cash_received;
  delete edit.billing_transaction_id;
  edit.multi_payment = { Cash: 42 };
  const { runWithRequestContext } = require('../src/utils/request-context');
  const amend = () => runWithRequestContext({
    currentBranch: BaseModel.currentBranch, license: BaseModel.license, loggedUser: BaseModel.loggedUser,
  }, () => sales.processSale(edit, String(saved._id), 'Edit', shop));
  const shortEdit = await amend();
  assert.equal(shortEdit.status, false);
  assert.ok(shortEdit.message.includes('bill total (45.25)'), shortEdit.message);
  assert.deepEqual(await invoices.findOne({ _id: saved._id }), saved);
  assert.deepEqual((await registers.findOne({ _id: session })).register_sales, journal.register_sales);
  edit.multi_payment = { Cash: 45.25 };
  const corrected = await amend();
  assert.equal(corrected.status, true, corrected.message);
  const updated = await invoices.findOne({ _id: saved._id });
  assert.deepEqual([updated.sales_total, updated.tip_amount, updated.tip_in_total], [42, 3.25, true]);
  const drawer = await registers.findOne({ _id: session });
  assert.equal(drawer.register_sales.length, 2);
  assert.equal(new RegisterRepository()._expectedCashAtClose(drawer), 187.25);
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

test('reviewed points require a single local checkout authority', () => {
  const { localCounterPoints } = require('../src/services/loyalty-checkout');
  assert.equal(localCounterPoints({}), true);
  assert.equal(localCounterPoints({ POSNIC_DESKTOP: '1', POSNIC_SYNC_PAIRED: '0' }), true);
  assert.equal(localCounterPoints({ POSNIC_KEY: 'fixture' }), false);
  assert.equal(localCounterPoints({ POSNIC_DESKTOP: '1', POSNIC_KEY: 'fixture' }), true);
  for (const env of [{ POSNIC_CLOUD: '1' },
    { POSNIC_SYNC_PAIRED: '1' }, { POSNIC_SYNC_PAIRED: 'unknown' }]) {
    assert.equal(localCounterPoints(env), false);
    assert.equal(localCounterPoints({ ...env, POSNIC_DESKTOP: '1' }), false);
  }
});

test('till points preview keeps the selected amount exact without spending or reserving it', async () => {
  const branch_id = new ObjectId(context.branchId);
  const license = new ObjectId(context.licenseId);
  const buyer = { _id: new ObjectId(), branch_id, license, name: 'Test member', loyalty: { points: 20 } };
  const rules = { _id: new ObjectId(), branch_id, license, enabled: true,
    earn_points: 1, earn_amount: 10, redeem_points: 2, redeem_value: 1, max_redeem_percent: 25 };
  await db.collection('customers').insertOne(buyer);
  await db.collection('loyalty_config').insertOne(rules);
  try {
    const created = await items.createInstantItem({ items_name: 'Points pastry', items_quantity: 3,
      items_selling_price: '40', items_tax: '0', items_tax_type: 'inclusive' }, context);
    assert.equal(created.status, true, created.message);
    const item = await db.collection('items').findOne({ name: 'Points pastry' });
    const counter = { ...context, counterCheckout: true, branchSettings: { currency_type: 'INR' } };
    const draft = { customer_id: String(buyer._id), extra_discount: 8, extra_discount_type: 'price',
      items: [{ item_id: String(item._id), item_quantity: 1 }] };
    const quote = (request, overrides = {}, options = {}) =>
      sales.previewSale(structuredClone({ ...draft, ...overrides }), counter,
        { canReadCustomer: true, points: request, ...options });
    const normal = await sales.previewSale(structuredClone(draft), counter);
    assert.equal(normal.status, true, normal.message);
    assert.equal(normal.data.loyalty, undefined);
    assert.equal(normal.data.pointsOffer, undefined);
    const discover = () => quote(undefined, {}, { discover: true });
    const suggested = await discover();
    assert.deepEqual(suggested.data.pointsOffer, { balance: 20 });
    assert.equal(suggested.data.loyalty, undefined);
    assert.deepEqual(suggested.data.header, normal.data.header);
    await db.collection('loyalty_config').updateOne({ _id: rules._id }, { $set: { enabled: false } });
    const disabled = await discover();
    assert.equal(disabled.data.pointsOffer, undefined);
    assert.deepEqual(disabled.data.header, normal.data.header);
    await db.collection('loyalty_config').updateOne({ _id: rules._id }, { $set: { enabled: true } });
    const offer = await quote(undefined);
    assert.deepEqual(offer.data.loyalty, { balance: 20 });
    assert.equal(offer.data.header.salesTotalForDoc, 32);
    const checked = await quote(10);
    assert.equal(checked.status, true, checked.message);
    assert.deepEqual(checked.data.loyalty, { balance: 20, used: 10, discount: 5 });
    assert.equal(checked.data.header.salesTotalForDoc, 27);
    assert.equal((await quote(16)).data.header.salesTotalForDoc, 24);
    // The 25% limit applies after the 8 discount. Do not silently cap to 16 points.
    for (const amount of [17, 21, 0, -1, 2.5, '2', true, null]) {
      assert.equal((await quote(amount)).status, false, String(amount));
    }
    assert.equal((await quote(10, {}, { canReadCustomer: false })).status, false);
    assert.equal((await quote(10, { customer_id: '' })).status, false);
    assert.equal((await quote(10, { loyalty_expected_value: 8 })).status, false);
    const foreign = await db.collection('customers').insertMany([
      { ...buyer, _id: new ObjectId(), branch_id: new ObjectId() },
      { ...buyer, _id: new ObjectId(), license: new ObjectId() },
      { ...buyer, _id: new ObjectId(), is_deleted: true },
    ]);
    for (const id of Object.values(foreign.insertedIds)) {
      const denied = await quote(10, { customer_id: String(id) });
      assert.equal(denied.status, false);
      assert.equal(denied.data?.loyalty, undefined);
    }
    const withCoupon = { ...counter, counterCoupon: { code: 'QA-OFF' } };
    await db.collection('coupons').insertOne({ license, branch_id, code: 'QA-OFF',
      active: true, type: 'percent', value: 10, usage_limit: 1, per_customer_limit: 0,
      times_used: 0, min_spend: 0, max_discount: 0 });
    const discounted = amount => sales.previewSale(structuredClone(draft), withCoupon,
      { canReadCustomer: true, points: amount });
    const together = await discounted(14);
    assert.equal(together.status, true, together.message);
    assert.equal(together.data.header.salesTotalForDoc, 21);
    assert.equal((await discounted(15)).status, false);
    assert.equal((await db.collection('coupons').findOne({code:'QA-OFF'})).times_used, 0);
    await db.collection('customers').updateOne({ _id: buyer._id }, { $set: { 'loyalty.points': 9 } });
    const reduced = await quote(10);
    assert.equal(reduced.status, false);
    assert.equal(reduced.unavailableAdjustment, 'points');
    assert.equal(reduced.pointsAvailable, 9);
    assert.equal((await quote(10, {}, { canReadCustomer: false })).pointsAvailable, undefined);
    await db.collection('loyalty_config').updateOne({ _id: rules._id }, { $set: { enabled: false } });
    assert.equal((await quote(2)).status, false);
    assert.equal((await quote(10)).pointsAvailable, undefined);
    assert.equal((await db.collection('customers').findOne({ _id: buyer._id })).loyalty.points, 9);
    assert.equal(await db.collection('sales').countDocuments({ customer_id: buyer._id }), 0);
    assert.equal(await db.collection('loyalty_ledger').countDocuments({ customer_id: buyer._id }), 0);
    assert.equal(await db.collection('loyalty_checkouts').countDocuments(), 0);
    assert.deepEqual(await db.collection('items').findOne({ _id: item._id }), item);
  } finally {
    await db.collection('loyalty_config').deleteOne({ _id: rules._id });
  }
});

test('summary does not deduct the same checkout line discount twice', async () => {
  const created = await items.createInstantItem({ items_name: 'Summary item',
    items_quantity: 1, items_selling_price: '100', items_tax: '0', items_tax_type: 'inclusive' }, context);
  assert.equal(created.status, true, created.message);
  const item = await db.collection('items').findOne({ name: 'Summary item' });
  const result = await sales.processSale({ sales_total: '90', payment_mode: 'Cash',
    multi_payment: { Cash: 90 }, customer_name: 'Walk-In-Customer',
    items: [{ item_id: String(item._id), item_quantity: '1', item_price_total: '90',
      sale_inline_item_price: '100', sale_inline_discount_value: '10',
      tax: 0, tax_type: 'inclusive', item_status: 'instant' }],
  }, '', 'Add', context);
  assert.equal(result.status, true, result.message);
  const saved = await db.collection('sales').findOne({ 'items.item_id': String(item._id) });
  assert.equal(saved.sales_total, 90);
  assert.equal(saved.discount, 10);
  const summary = await sales.getSalesSummaryReportsData({ match: { _id: saved._id } });
  assert.equal(summary.discounts, 10);
  assert.equal(summary.net_sales, 90);
  assert.equal(summary.gross_profit, 90 - saved.total_companyprice);
});

test('only the active points checkout can bind or release a customer balance', async () => {
  const { claimPoints } = require('../src/services/loyalty-checkout');
  const claims = db.collection('loyalty_checkouts');
  const id = new ObjectId();
  const sale = new ObjectId();
  const doc = { customer_id: id, loyalty_redeem_points: 10, loyalty_redeem_value: 5, sales_total: 35 };
  const take = async () => {
    const claim = await claimPoints(db, context, id);
    claim?.terms({ _id: id, license: context.licenseId, loyalty: { points: 10 } }, { enabled: true });
    return claim;
  };
  const abandoned = await take();
  assert.equal(await take(), null);
  await claims.updateOne({ _id: id }, { $set: { expires: new Date(0) } });
  const current = await take();
  assert.ok(current);
  assert.equal(await abandoned.bind(sale, doc), false);
  await abandoned.release();
  assert.equal(await take(), null);
  assert.equal(await current.bind(sale, { ...doc, customer_id: new ObjectId() }), false);
  assert.equal(await current.bind(sale, doc), true);
  const pending = await claims.findOne({ _id: id });
  assert.equal(pending.expires, undefined);
  assert.equal(String(pending.sale_id), String(sale));
  current.confirm(new ObjectId(), { status: true, data: { points: 10 } });
  current.confirm(sale, { status: true, data: { duplicate: true, points: 10 } });
  current.confirm(sale, { status: true, data: { points: 9 } });
  current.confirm(sale, { status: false });
  assert.equal(current.pending, true);
  await current.release();
  assert.equal(await take(), null);
  current.confirm(sale, { status: true, data: { points: 10 } });
  await current.release();
  const next = await take();
  assert.ok(next);
  await current.release();
  assert.equal(await take(), null);
  assert.equal(await next.bind(new ObjectId(), doc), true);
  next.rejectInsert();
  await next.release();
  assert.equal(await claims.countDocuments({ _id: id }), 0);
});

test('rebuild missing ledger entries after interruption without debiting a customer twice', async () => {
  const { claimPoints, settlePoints } = require('../src/services/loyalty-checkout');
  const LoyaltyService = require('../src/services/loyalty.service');
  const { SALE_STATUS } = require('../src/constants');
  const service = new LoyaltyService();
  const members = db.collection('customers');
  const ledger = db.collection('loyalty_ledger');
  const claims = db.collection('loyalty_checkouts');
  const license = new ObjectId(context.licenseId);
  const branch_id = new ObjectId(context.branchId);
  const member = { _id: new ObjectId(), license, branch_id, loyalty: { points: 14 } };
  await members.insertOne(member);
  const doc = { _id: new ObjectId(), license, branch_id, customer_id: member._id,
    sales_total: 30.001, loyalty_redeem_points: 6, loyalty_redeem_value: 3 };
  const claim = await claimPoints(db, context, member._id);
  claim.terms(member, { enabled: true, earn_amount: 10, earn_points: 2 });
  assert.equal(await claim.bind(doc._id, doc), true);
  const resume = (sale=doc, engine=service) => settlePoints(db, engine, sale, license);
  await assert.rejects(resume({ ...doc, license: new ObjectId() }));
  await assert.rejects(resume({ ...doc, status: SALE_STATUS.CANCELLED }));
  await assert.rejects(resume({ ...doc, sales_total: 25 }));
  assert.equal(await resume({ ...doc, branch_id: new ObjectId() }), null);
  assert.deepEqual((await members.findOne({_id:member._id})).loyalty,member.loyalty);
  await assert.rejects(resume(doc,{async _entry(){throw new Error('before debit row');}}),/before debit/);
  const first=(await members.findOne({_id:member._id})).loyalty;
  assert.deepEqual([first.points,first.pointsEarned,first.pointsRedeemed],[14,6,6]);
  assert.equal(await ledger.countDocuments({sale_id:doc._id}),0);
  await assert.rejects(resume(doc,{async _entry(...args){
    await service._entry(...args);
    if (args[1].type === 'earn') throw new Error('lost ledger response');
  }}),/lost ledger/);
  assert.equal(await ledger.countDocuments({sale_id:doc._id}),2);
  await Promise.all([resume(),resume()]);
  assert.equal(await resume(),null);
  assert.deepEqual((await members.findOne({_id:member._id})).loyalty,first);
  assert.equal(await claims.countDocuments({_id:member._id}),0);
  assert.deepEqual((await ledger.find({sale_id:doc._id}).toArray()).map(x=>x.points).sort((a,b)=>a-b),[-6,6]);
});
