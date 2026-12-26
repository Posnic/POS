const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const service = require('../src/services/payment-correction');
const summary = require('../src/helpers/sale-payment-summary');
let server, client, db;
const branchId = new ObjectId(), license = new ObjectId(), saleId = new ObjectId(), registerId = new ObjectId();
const req = () => ({ db, user: { _id: new ObjectId(), username: 'Cashier', access: { sales: { write: true } } },
  tenantContext: { branchId, licenseId: license }, params: { id: String(saleId) } });
before(async () => { server = process.env.POSNIC_TEST_REPLICA === '1' ? await MongoMemoryReplSet.create({replSet:{count:1}}) : await MongoMemoryServer.create(); client = await MongoClient.connect(server.getUri()); db = client.db('corrections'); });
after(async () => { await client?.close(); await server?.stop(); });
beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('branches').insertOne({ _id: branchId, license, allow_payment_correction: true, payment_methods_initialized: true });
  await db.collection('payment_method').insertMany(['Cash','UPI','Card','Bank transfer'].map(payment_value => ({branch_id: branchId, license, payment_value, enabled: true})));
  await db.collection('sales').insertOne({ _id: saleId, branch_id: branchId, license, payment_status: 'Paid', sales_id: 'S1',
    payment_mode: 'Cash', multi_payment: { Cash: 500 }, paid_amount: 500, items_total: 500, payment_pending: 0, sale_process: 'Sale', items: [{ name: 'Meal' }] });
  await db.collection('cashregister').insertOne({ _id: registerId, branch_id: branchId, license, register_status: 'Opened',
    register_sales: [{ sales_id: saleId, register_paymentmode: 'Cash', register_amount: 500, multi_payment: { Cash: 500 } }] });
});
async function request(payments = [{method: 'UPI',amount:300},{method:'Cash',amount:200}]) {
  const r = req(), options = await service.read(r);
  r.body = { requestId: new ObjectId().toString(), revision: options.revision, payments, reason: 'Mixed payment missed' };
  return r;
}
test('a synced receipt cannot accept a local correction without a register', async () => {
  const r = await request();
  await db.collection('cashregister').deleteOne({_id:registerId});
  const sales = db.collection('sales');
  await sales.updateOne({_id:saleId}, {$set:{'_syncMeta.src':'remote'}});
  const original = await sales.findOne({_id:saleId});
  await assert.rejects(service.save(r), /original till/);
  await assert.rejects(service.read(req()), /original till/);
  assert.deepEqual(await sales.findOne({_id:saleId}),original);
});
test('opening an imported pending correction never replays it', async () => {
  const sales = db.collection('sales');
  const job = {id:'from-another-till',registers:[],after:[{method:'Card',amount:500}]};
  await sales.updateOne({_id:saleId}, {$set:{'_syncMeta.src':'other',payment_correction_pending:job}});
  const original = await sales.findOne({_id:saleId});
  await assert.rejects(service.read(req()), /original till/);
  assert.deepEqual(await sales.findOne({_id:saleId}),original);
});
test('a later tender change requires reopening the correction', async () => {
  const r = await request();
  await db.collection('sales').updateOne({_id:saleId}, {$set:{cash_received:550,change_due:50}});
  await assert.rejects(service.save(r), /sale changed/);
  const sale = await db.collection('sales').findOne({_id:saleId});
  assert.deepEqual([sale.cash_received,sale.change_due],[550,50]);
  assert.equal(sale.payment_corrections, undefined);
});
test('a different cash share archives tender once and a card-only change keeps it', async () => {
  const sales = db.collection('sales');
  const tender = {cash_received:600, change_due:100};
  await sales.updateOne({_id:saleId}, {$set:tender});
  const r = await request();
  await service.save(r);
  await service.save(r);
  const corrected = await sales.findOne({_id:saleId});
  assert.equal(corrected.cash_received, undefined);
  assert.equal(corrected.change_due, undefined);
  assert.equal(corrected.payment_corrections.length, 1);
  assert.deepEqual(corrected.payment_corrections[0].previousCash, tender);
  await sales.updateOne({_id:saleId}, {$set:{cash_received:250,change_due:50}});
  await service.save(await request([{method:'Card',amount:300},{method:'Cash',amount:200}]));
  const changed = await sales.findOne({_id:saleId});
  assert.deepEqual([changed.cash_received,changed.change_due],[250,50]);
  assert.equal(changed.payment_corrections[1].previousCash, undefined);
});
test('mixed correction updates receipt and drawer, preserves totals/items, and records before/after', async () => {
  const r = await request(); await service.save(r);
  const sale = await db.collection('sales').findOne({_id:saleId});
  const register = await db.collection('cashregister').findOne({_id:registerId});
  assert.deepEqual(summary.rows(sale), [{method:'UPI',amount:300},{method:'Cash',amount:200}]);
  assert.deepEqual(register.register_sales[0].multi_payment, {UPI:300,Cash:200});
  assert.equal(sale.items_total,500); assert.equal(sale.paid_amount,500); assert.equal(sale.items[0].name,'Meal');
  assert.equal(sale.payment_corrections.length,1); assert.equal(sale.payment_corrections[0].before[0].method,'Cash');
  assert.equal(sale.payment_corrections[0].actor,'Cashier'); assert.equal(sale.payment_correction_pending,undefined);
  assert.deepEqual(register.payment_correction_locks,[]);
});
test('retries are idempotent, while reused ids with changed amounts are rejected', async () => {
  const r=await request(); await service.save(r); await service.save(r);
  assert.equal((await db.collection('sales').findOne({_id:saleId})).payment_corrections.length,1);
  r.body.reason='Different reason'; await assert.rejects(service.save(r),/already used/);
});
test('stale revisions, unbalanced totals, unknown/disabled methods, blank reasons and no-op changes reject', async () => {
  let r=await request(); r.body.payments[0].amount=301; await assert.rejects(service.save(r),/equal/);
  r=await request(); r.body.reason=''; await assert.rejects(service.save(r),/reason/);
  r=await request([{method:'Fake',amount:500}]); await assert.rejects(service.save(r),/enabled/);
  r=await request([{method:'Cash',amount:500}]); await assert.rejects(service.save(r),/different/);
  r=await request(); await db.collection('sales').updateOne({_id:saleId},{$set:{updated_date:new Date()}}); await assert.rejects(service.save(r),/changed/);
  r=await request(); await db.collection('payment_method').updateOne({payment_value:'UPI'},{$set:{enabled:false}}); await assert.rejects(service.save(r),/enabled/);
});
test('defaults off, enforces permission and isolates branch/tenant', async () => {
  const r = await request();
  await db.collection('branches').updateOne({_id:branchId},{$unset:{allow_payment_correction:''}});
  await assert.rejects(service.save(r),/Enable/);
  await db.collection('branches').updateOne({_id:branchId},{$set:{allow_payment_correction:true}});
  r.user.access={}; await assert.rejects(service.save(r),/permission/);
  r.user.access={sales:{write:true}}; r.tenantContext.licenseId=new ObjectId(); await assert.rejects(service.save(r),/Branch not found/);
});
test('closed drawers, refunded and partially paid sales cannot be rewritten', async () => {
  const r=await request(); await db.collection('cashregister').updateOne({_id:registerId},{$set:{register_status:'Closed'}});
  await assert.rejects(service.save(r),/closed/);
  await db.collection('cashregister').updateOne({_id:registerId},{$set:{register_status:'Opened'}});
  await db.collection('sales').updateOne({_id:saleId},{$set:{payment_status:'Unpaid'}});
  await assert.rejects(service.read(req()),/fully paid/);
});
test('recovers interrupted register projection without duplicate history or collection', async () => {
  const r=await request(); const real=db.collection.bind(db); let failed=false;
  r.db={collection(name){const collection=real(name); if(name!=='cashregister')return collection;
    return new Proxy(collection,{get(target,key){if(key==='updateOne')return async(filter,update,options)=>{
      if(update.$set?.['register_sales.$[entry].multi_payment'] && !failed){failed=true;throw Error('simulated interruption');}
      return target.updateOne(filter,update,options);
    }; const v=target[key]; return typeof v==='function'?v.bind(target):v;}});
  }};
  await assert.rejects(service.save(r),/interruption/);
  assert.equal((await real('sales').findOne({_id:saleId})).payment_corrections.length,1);
  assert.equal((await real('cashregister').findOne({_id:registerId})).payment_correction_locks.length,1);
  r.db=db; await service.save(r);
  assert.equal((await real('sales').findOne({_id:saleId})).payment_corrections.length,1);
  assert.deepEqual((await real('cashregister').findOne({_id:registerId})).register_sales[0].multi_payment,{UPI:300,Cash:200});
});
test('custom configured method works without a drawer; duplicate register collections reject', async () => {
  let r=await request([{method:'Bank transfer',amount:500}]);
  await db.collection('cashregister').deleteMany({}); await service.save(r);
  assert.equal((await db.collection('sales').findOne({_id:saleId})).payment_mode,'Bank transfer');
  r=await request([{method:'Card',amount:500}]);
  await db.collection('cashregister').insertOne({branch_id:branchId,license,register_status:'Opened',register_sales:[{sales_id:saleId},{sale_id:saleId}]});
  await assert.rejects(service.save(r),/multiple register/);
});
test('currency validation supports zero and three decimals without rounding entered amounts', () => {
  assert.deepEqual(service.normalize([{method:'Cash',amount:'123'}],['Cash'],{currencyDigits:0}),[{method:'Cash',amount:123}]);
  assert.throws(()=>service.normalize([{method:'Cash',amount:'123.4'}],['Cash'],{currencyDigits:0}),/valid/);
  assert.deepEqual(service.normalize([{method:'Cash',amount:'1.234'}],['Cash'],{currencyDigits:3}),[{method:'Cash',amount:1.234}]);
});
test('a successful request remains retryable after the optional setting is disabled', async () => {
  const r=await request(); await service.save(r);
  await db.collection('branches').updateOne({_id:branchId},{$set:{allow_payment_correction:false}});
  assert.equal((await service.save(r)).saved,true);
  assert.equal((await service.read(req())).enabled,false);
});
test('refund and edit locks prevent a correction starting against another operation', async () => {
  const r=await request();
  await db.collection('sales').updateOne({_id:saleId},{$set:{return_refund_lock:{token:'refund'}}});
  await assert.rejects(service.save(r),/refund/);
  await db.collection('sales').updateOne({_id:saleId},{$unset:{return_refund_lock:''},$set:{captain_edit_until:new Date(Date.now()+60000)}});
  await assert.rejects(service.save(r),/edit/);
});


test('Captain mixed 357 payment can become UPI 357 but cannot become the edited 168 total', async () => {
  const items = [{name: 'Baby Corn 65', item_quantity: 1, item_total: 189}, {name: 'Blackcurrant Mojito', item_quantity: 1, item_total: 168}];
  await db.collection('sales').updateOne({_id:saleId}, {$set:{items, sales_total:357, items_total:357,
    paid_amount:357, partial_balance:357, payment_mode:'Mixed', multi_payment:{UPI:299.96,Cash:57.04},
    captain_payment_plan:'paid-test-plan'}});
  const journal = {_id:'paid-test-plan',state:'paid',payments:[{amountMinor:35700,allocations:{[String(saleId)]:35700}}]};
  await db.collection('captain_payment_plans').insertOne(journal);
  await db.collection('cashregister').updateOne({_id:registerId}, {$set:{register_sales:[{sales_id:saleId,register_amount:357,register_paymentmode:'Mixed',multi_payment:{UPI:299.96,Cash:57.04}}]}});
  const wrong=await request([{method:'UPI',amount:168}]);
  await assert.rejects(service.save(wrong), /Amounts must equal/);
  const right=await request([{method:'UPI',amount:357}]);
  await service.save(right);
  const saved=await db.collection('sales').findOne({_id:saleId});
  assert.deepEqual(summary.rows(saved), [{method:'UPI',amount:357}]);
  assert.equal(saved.sales_total,357); assert.equal(saved.paid_amount,357); assert.deepEqual(saved.items,items);
  assert.deepEqual(await db.collection('captain_payment_plans').findOne({_id:journal._id}),journal);
  assert.deepEqual((await db.collection('cashregister').findOne({_id:registerId})).register_sales[0].multi_payment,{UPI:357});
  assert.equal(saved.payment_corrections.length,1);
});

test('auto print follows the branch setting on save and uncertain retry',async()=>{
 let r=await request();assert.equal((await service.save(r)).print,false);
 await db.collection('branches').updateOne({_id:branchId},{$set:{printall:true}});
 r=await request([{method:'Card',amount:500}]);assert.equal((await service.save(r)).print,true);
 assert.equal((await service.save(r)).print,true);
 const sale=await db.collection('sales').findOne({_id:saleId});assert.deepEqual(summary.rows(sale),[{method:'Card',amount:500}]);assert.equal(sale.payment_corrections.length,2);
});

test('a payment method change releases only the register it claimed',async()=>{
  const change=await request();
  const other=new ObjectId(), shifts=db.collection('cashregister');
  await shifts.insertOne({_id:other,branch_id:branchId,license,register_status:'Opened',
    payment_correction_locks:[change.body.requestId]});
  const before=await shifts.findOne({_id:other});
  await service.save(change);
  assert.deepEqual(await shifts.findOne({_id:other}),before);
});

test('a reused reference on a different receipt cannot suppress a new register update',async()=>{
  const change=await request(), shifts=db.collection('cashregister');
  const other={sales_id:new ObjectId(),register_amount:12,register_paymentmode:'Cash',
    payment_correction_id:change.body.requestId};
  await shifts.updateOne({_id:registerId},{$push:{register_sales:other}});
  await service.save(change);
  const saved=await shifts.findOne({_id:registerId});
  assert.deepEqual(saved.register_sales[0].multi_payment,{UPI:300,Cash:200});
  assert.deepEqual(saved.register_sales[1],other);
  assert.deepEqual(saved.payment_correction_locks,[]);
});

test('a correction preserves another receipt lock with the same reference on its own till',async()=>{
  const change=await request(), shifts=db.collection('cashregister');
  await shifts.updateOne({_id:registerId},{$set:{payment_correction_locks:[change.body.requestId]}});
  await service.save(change);
  assert.deepEqual((await shifts.findOne({_id:registerId})).payment_correction_locks,[change.body.requestId]);
});
