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
  const day = new Date(saved.date).toISOString().slice(0, 10);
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

test('register checkout commits one stock debit and tender across a lost reply and retry', async t => {
  const Register = require('../src/repositories/register.repository');
  const branchId = new ObjectId(context.branchId);
  const license = new ObjectId(context.licenseId);
  const actor = new ObjectId(context.userId);
  const register = new ObjectId();
  const user = { _id: actor, license, usertype:'cashier', activate:true, registers:[register] };
  await db.collection('users').insertOne(user);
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
      const restore = repo.updateStock;
      t.mock.method(repo, 'updateStock', async function (...args) {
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
    const prefix = loseReply ? 'R3' : 'R2';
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

    const second = { billing_transaction_id: 'tracked-' + process };
    const parked = await sales.processSale({ ...second, ...unpaid(), sale_process: initial },
      '', initial, { ...counter, branchSettings: { cash_register_enable: false } });
    assert.equal(parked.status, true, parked.message);
    const saved = await invoices.findOne(second);
    if (process === 'Edit') {
      const edit = await runWithRequestContext(scope, () => sales.processSale(
        { ...unpaid(), sale_process: 'Edit' }, String(saved._id), 'Edit', counter));
      assert.equal(edit.status, true, edit.message);
    }
    const till = new ObjectId(), session = new ObjectId(), cashier = new ObjectId();
    await db.collection('users').insertOne({ _id: cashier, license, activate: true,
      usertype: 'cashier', branch_access: [{ branch_id }] });
    await outlets.updateOne({ _id: branch_id, license }, { $set: {
      cash_register_enable: true, register: [{ register_id: till }] } });
    await registers.insertOne({ _id: session, branch_id, license, register_id: till,
      register_status: 'Opened', current_user_id: cashier, lock_device_id: 'unknown',
      opening_float: 20, register_sales: [] });
    const sku = { _id: item._id };
    await db.collection('items').updateOne(sku, { $set: {
      track_inventory: true, available_quantity: 10, quantity: 10 } });
    const pay = () => runWithRequestContext({ ...scope, loggedUser: cashier }, () => sales.processSale({
      ...payment(), register_id: String(session), sale_process: 'Edit', sales_total: '14',
      items: [{ ...cart().items[0], item_quantity: 2, item_price_total: 7, total_amount: 14 }],
      multi_payment: { Cash: 14 }, cash_received: '14' }, String(saved._id), 'Edit', { ...counter, userId: String(cashier) }));
    const inventory = db.collection('items');
    await inventory.updateOne(sku, { $set: { branch_id, branch_access: [{ branch_id: new ObjectId() }] } });
    const blocked = await pay();
    assert.equal(blocked.status, false);
    assert.equal((await invoices.findOne(second)).payment_status, 'Unpaid');
    assert.equal((await inventory.findOne(sku)).available_quantity, 10);
    assert.equal((await registers.findOne({ _id: session })).register_sales.length, 0);
    await inventory.updateOne(sku, process === 'Edit' ? { $unset: { branch_access: '' } }
      : { $unset: { branch_id: '' }, $set: { branch_access: [{ branch_id }] } });
    const result = await pay();
    assert.equal(result.status, true, result.message);
    for (let repeat = 0; repeat < 2; repeat++) {
      if (repeat) await pay();
      const bill = await invoices.findOne(second);
      assert.equal(bill.payment_status, 'Paid');
      assert.equal(String(bill.cashregister_id), String(session));
      const journal = (await registers.findOne({ _id: session })).register_sales;
      assert.equal(journal.length, 1);
      assert.equal(journal[0].register_amount, 14);
      assert.equal(String(journal[0].sales_id), String(saved._id));
      assert.equal((await db.collection('items').findOne(sku)).available_quantity, 9);
    }
  });
}
