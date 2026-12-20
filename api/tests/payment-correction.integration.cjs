const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const service = require('../src/services/payment-correction');
const summary = require('../src/helpers/sale-payment-summary');
let server, client, db;
const branchId = new ObjectId(), license = new ObjectId(), saleId = new ObjectId(), registerId = new ObjectId();
const req = () => ({ db, user: { _id: new ObjectId(), username: 'Cashier', access: { sales: { write: true } } },
  tenantContext: { branchId, licenseId: license }, params: { id: String(saleId) } });
before(async () => { server = await MongoMemoryServer.create(); client = await MongoClient.connect(server.getUri()); db = client.db('corrections'); });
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
  // Older sync versions could copy a pending job. A Classic read on
  // another installation must not acquire it, even after a worker restart.
  const replica = client.db('correction_replica');
  await replica.dropDatabase();
  for (const name of ['branches', 'sales', 'cashregister']) {
    await replica.collection(name).insertOne(await real(name).findOne({}));
  }
  const copied = await replica.collection('sales').findOne({});
  const foreign = await require('../src/services/correction-origin').issue(replica, license);
  assert.notEqual(foreign, copied.payment_correction_pending.origin);
  await assert.rejects(service.read({ ...r, db: replica }), /original installation/);
  assert.deepEqual(await replica.collection('sales').findOne({}), copied);
  assert.equal((await replica.collection('cashregister').findOne({})).register_sales[0].register_paymentmode, 'Cash');
  await replica.collection('sales').updateOne({}, { $unset: { 'payment_correction_pending.origin': '' } });
  await assert.rejects(service.save({ ...r, db: replica }), /original installation/);
  const fresh = await MongoClient.connect(server.getUri());
  try {
    await service.save({ ...r, db: fresh.db('corrections') });
  } finally {
    await fresh.close();
  }
  r.db=db; await service.save(r);
  assert.equal((await real('sales').findOne({_id:saleId})).payment_corrections.length,1);
  assert.deepEqual((await real('cashregister').findOne({_id:registerId})).register_sales[0].multi_payment,{UPI:300,Cash:200});
});
test('retry after drawer acknowledgement loss does not advance its revision twice', async () => {
  const r = await request();
  const drawer = db.collection('cashregister');
  r.db = { collection(name) {
    if (name !== 'cashregister') return db.collection(name);
    return new Proxy(drawer, { get(target, key) {
      if (key === 'updateOne') return async (filter, update, options) => {
        const result = await target.updateOne(filter, update, options);
        if (update.$inc?.payment_correction_revision) throw Error('lost acknowledgement');
        return result;
      };
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
  await assert.rejects(service.save(r), /lost acknowledgement/);
  r.db = db;
  await service.save(r);
  const current = await drawer.findOne({});
  assert.equal(current.payment_correction_revision, 1);
  assert.deepEqual(current.payment_correction_locks, []);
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

test('a linked register cannot silently disappear or point to a different drawer', async () => {
  await db.collection('sales').updateOne({_id:saleId},{$set:{cashregister_id:String(registerId)}});
  const r = await request();
  await db.collection('cashregister').deleteOne({_id:registerId});
  await assert.rejects(service.save(r), /register entry/i);
  await db.collection('cashregister').insertOne({branch_id:branchId,license,register_status:'Opened',
    register_sales:[{sales_id:saleId,register_amount:500,multi_payment:{Cash:500}}]});
  await assert.rejects(service.save(r), /register entry/i);
  assert.equal((await db.collection('sales').findOne({_id:saleId})).payment_corrections,undefined);
});

test('Modern checks live methods, original drawer, permissions and pending request before replay', async () => {
  await db.collection('branches').updateOne({}, { $set: { enable_multi_payment: true } });
  const sales = db.collection('sales'), drawer = db.collection('cashregister');
  await sales.updateOne({}, { $set: { sale_process: 'Add', sales_total: 500,
    cashregister_id: String(registerId), currencyCode: 'INR', currencyDigits: 2 } });
  const session = { branchId, licenseId: license, register: { id: registerId },
    branchSettings: await db.collection('branches').findOne({}), manualMethods: ['Card'] };
  const r = await request([{ method: 'Card', amount: 500 }]);
  const original = await sales.findOne({});
  assert.equal(service.modernOffer(original, session, r.user).revision, r.body.revision);
  for (const extra of [{ wallet_amount: 5 }, { source_invoice_id: 'i' }, { payment_reference: 'p' },
    { items_return: [{}] }, { partial_check: true }, { table_id: 't' }, { cashregister_id: '' }]) {
    assert.equal(service.modernOffer({ ...original, ...extra }, session, r.user), null);
  }
  await assert.rejects(service.save({ ...r, user: { access: {} } }, session), /permission/);
  await assert.rejects(service.save(r, { ...session, register: null }), /changed/);
  await assert.rejects(service.save(r, { ...session, branchId: new ObjectId() }), /changed/);
  await assert.rejects(service.save({ ...r, body: { ...r.body, requestId: [r.body.requestId] } }, session), /Invalid/);
  await sales.updateOne({}, { $set: { payment_correction_pending: {
    id: r.body.requestId, fingerprint: 'different', registers: [registerId] } } });
  await assert.rejects(service.save(r, session), /changed/);
  assert.equal((await sales.findOne({})).payment_correction_pending.fingerprint, 'different');
  await sales.updateOne({}, { $unset: { payment_correction_pending: '' } });
  await db.collection('payment_method').updateOne({ payment_value: 'Card' }, { $set: { enabled: false } });
  await assert.rejects(service.save(r, session), /enabled|changed/);
  await db.collection('payment_method').updateOne({ payment_value: 'Card' }, { $set: { enabled: true } });
  await drawer.updateOne({}, { $set: { 'register_sales.0.register_amount': 499 } });
  await assert.rejects(service.save(r, session), /differs/);
  assert.deepEqual(await sales.findOne({}), original);
  await drawer.updateOne({}, { $set: { 'register_sales.0.register_amount': 500 } });
  await service.save(r, session);
  assert.equal((await service.save(r, session)).duplicate, true);
  assert.equal((await sales.findOne({})).payment_corrections.length, 1);
});

test('API process exit leaves only the issuer able to finish the reviewed split after lease expiry', async () => {
  const sales = db.collection('sales'), registers = db.collection('cashregister');
  await db.collection('branches').updateOne({}, { $set: { enable_multi_payment: true, printall: true } });
  await sales.updateOne({}, { $set: { sale_process: 'Add', sales_total: 500,
    cashregister_id: String(registerId), currencyCode: 'INR', currencyDigits: 2 } });
  const r = await request([{ method: 'Card', amount: 500 }]);
  const session = { branchId, licenseId: license, register: { id: registerId } };
  const { spawnSync } = require('node:child_process');
  const child = spawnSync(process.execPath, ['-e', [
    "const { MongoClient } = require('mongodb');",
    "const svc = require('../src/services/payment-correction');",
    "const { uri, input, session } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));",
    "MongoClient.connect(uri).then(client => {",
    "  const db = client.db('corrections');",
    "  const proto = Object.getPrototypeOf(db.collection('cashregister'));",
    "  const update = proto.updateOne;",
    "  proto.updateOne = function(filter, changes, ...args) {",
    "    if (this.collectionName === 'cashregister' && changes.$inc?.payment_correction_revision) process.exit(42);",
    "    return update.call(this, filter, changes, ...args);",
    "  };",
    "  return svc.save({ ...input, db }, session);",
    "}).then(() => process.exit(1)).catch(e => { console.error(e); process.exit(2); });"
  ].join('\n')], { cwd: __dirname, encoding: 'utf8', timeout: 15000, windowsHide: true,
    input: JSON.stringify({ uri: server.getUri(), input: { ...r, db: undefined }, session }) });
  assert.equal(child.status, 42, child.stderr);
  const busy = await sales.findOne({});
  assert.ok((await service.review(db, busy, session, r.user)).processing > 0);
  assert.equal(busy.payment_corrections.length, 1);
  assert.equal((await registers.findOne({})).register_sales[0].register_paymentmode, 'Cash');
  await sales.updateOne({}, { $set: { 'payment_correction_pending.until': new Date(0) } });
  const frozen = await sales.findOne({});
  const offer = await service.review(db, frozen, session, r.user);
  assert.ok(offer.resume);
  assert.equal(JSON.stringify(offer).includes(frozen.payment_correction_pending.origin), false);
  const retry = { ...r, body: { resume: offer.resume } };
  const other = { ...r.user, _id: new ObjectId() };
  assert.deepEqual(await service.review(db, frozen, session, other), { blocked: true });
  await assert.rejects(service.save({ ...retry, user: other }, session), /pending correction/);
  await assert.rejects(service.save(retry, { ...session, register: { id: new ObjectId() } }), /original register/);
  await assert.rejects(service.save({ ...retry, body: { resume: 'old' } }, session), /pending correction/);
  assert.deepEqual(await sales.findOne({}), frozen);
  await registers.updateOne({}, { $set: { 'register_sales.0.register_amount': 499 } });
  await assert.rejects(service.save(retry, session), /differs/);
  assert.equal((await registers.findOne({})).register_sales[0].register_amount, 499);
  assert.ok((await sales.findOne({})).payment_correction_pending);
  await registers.updateOne({}, { $set: { 'register_sales.0.register_amount': 500 } });
  assert.deepEqual(await service.save(retry, session), { saved: true, print: false });
  assert.deepEqual(await service.save(retry, session), { saved: true, duplicate: true, print: false });
  const drawer = await registers.findOne({});
  assert.equal(drawer.register_sales[0].register_paymentmode, 'Card');
  assert.equal(drawer.payment_correction_revision, 1);
  assert.deepEqual(drawer.payment_correction_locks, []);
  assert.equal((await sales.findOne({})).payment_corrections.length, 1);
});

test('drawer check uses the active shift, reveals one owned receipt and never projects a correction', async () => {
  const { user } = req();
  user.access.sales.read = true;
  const session = { licenseId: license, branchId, userId: user._id, register: { id: registerId }, deviceId: 'till' };
  const drawer = db.collection('cashregister'), sales = db.collection('sales');
  const check = (patch = {}) => service.lockedReceipt(db, { ...session, ...patch }, user);
  await drawer.updateOne({}, { $set: { current_user_id: user._id, lock_device_id: 'till' } });
  assert.deepEqual(await check(), {});
  await drawer.updateOne({}, { $set: { payment_correction_locks: ['job'] } });
  assert.deepEqual(await check(), { blocked: true });
  const origin = await require('../src/services/correction-origin').issue(db, license);
  const job = { id: 'job', actorId: String(user._id), origin, registers: [registerId], modern: true,
    reason: 'Never return this to the shortcut', fingerprint: 'private' };
  await sales.updateOne({}, { $set: { payment_correction_pending: job, sale_process: 'Add',
    cashregister_id: String(registerId) } });
  const expected = { receipt: { _id: String(saleId), sale_number: 'S1' } };
  const before = await sales.findOne({});
  assert.deepEqual(await check(), expected);
  for (const patch of [{ branchId: new ObjectId() }, { licenseId: new ObjectId() },
    { register: { id: new ObjectId() } }, { deviceId: 'another' }]) assert.deepEqual(await check(patch), {});
  await assert.rejects(check({ userId: new ObjectId() }), {status:403});
  for (const access of [{ read: true }, { write: true }])
    await assert.rejects(service.lockedReceipt(db, session, { ...user, access: { sales: access } }), {status:403});
  const links = Array.from({ length: 530 }, () => ({ sales_id: new ObjectId() }));
  await drawer.updateOne({}, { $set: { register_sales: links } });
  assert.deepEqual(await check(), { blocked: true });
  await drawer.updateOne({}, { $push: { register_sales: { sale_id: String(saleId) } } });
  const start = performance.now();
  assert.deepEqual(await check(), expected);
  console.log('Located correction after 530 drawer links in ms', Math.round(performance.now() - start));
  assert.deepEqual(await sales.findOne({}), before);
  const frozen = await drawer.findOne({});
  for (const extra of [{ actorId: String(new ObjectId()) }, { origin: 'another' }, { registers: [] },
    { id: 'other' }, { kind: 'paid-bill-edit' }, { modern: false }]) {
    await sales.updateOne({}, { $set: { payment_correction_pending: { ...job, ...extra } } });
    assert.deepEqual(await check(), { blocked: true });
  }
  assert.deepEqual(await drawer.findOne({}), frozen);
  await drawer.updateOne({}, { $set: { register_status: 'Closed' } });
  assert.deepEqual(await check(), {});
});
