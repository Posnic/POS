'use strict';
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {MongoMemoryServer,MongoMemoryReplSet}=require('mongodb-memory-server');
const {MongoClient,ObjectId}=require('mongodb');
const service=require('../src/services/paid-bill-edit');
let server,client,db,old,payload,afterBill,request;
const branchId=new ObjectId(),license=new ObjectId(),id=new ObjectId(),itemA=new ObjectId(),itemB=new ObjectId(),customer=new ObjectId(),register=new ObjectId();
before(async()=>{
  server=process.env.POSNIC_TEST_REPLICA==='1'
    ? await MongoMemoryReplSet.create({replSet:{count:1}})
    : await MongoMemoryServer.create();
  client=await MongoClient.connect(server.getUri());
  db=client.db('paid-edit');
  const Base=require('../src/models/base.model');
  Base.database=db;
  Base.mongoClient=client;
});
after(async()=>{
  const Base=require('../src/models/base.model');
  Base.database=null;
  Base.mongoClient=null;
  await client?.close();
  await server?.stop();
});
beforeEach(async()=>{
 await db.dropDatabase();
 await db.collection('branches').insertOne({_id:branchId,license,allow_payment_correction:true,currency:'INR'});
 await db.collection('payment_method').insertMany(['Cash','UPI'].map(payment_value=>({branch_id:branchId,license,payment_value})));
 await db.collection('items').insertMany([{_id:itemA,branch_id:branchId,license,track_inventory:true,available_quantity:4},{_id:itemB,branch_id:branchId,license,track_inventory:false,available_quantity:0}]);
 old={_id:id,branch_id:branchId,license,sales_id:'TEST-27',customer_id:customer,updated_date:new Date(),payment_status:'Paid',sale_process:'KOT',paid_amount:357,sales_total:357,items_total:357,payment_pending:0,captain_payment_plan:'plan',multi_payment:{UPI:299.96,Cash:57.04},items:[{item_id:itemA,item_quantity:1,item_total:189},{item_id:itemB,item_quantity:1,item_total:168}]};
 await db.collection('sales').insertOne(old);
 await db.collection('captain_payment_plans').insertOne({_id:'plan',branch_id:branchId,license,state:'paid',payments:[{amountMinor:35700,allocations:{[String(id)]:35700}}]});
 await db.collection('cashregister').insertOne({_id:register,branch_id:branchId,license,register_status:'Opened',register_sales:[{sales_id:id,register_amount:357,multi_payment:old.multi_payment}]});
 payload={customer_id:String(customer),paid_bill_correction:{id:'test-correction-000001',reason:'Wrong item and payment recorded',originalTotal:357,updatedAt:old.updated_date.toISOString()}};
 afterBill={items:[{item_id:String(itemB),item_quantity:1,item_total:168}],sales_total:168,items_total:168,paid_amount:168,payment_status:'Paid',payment_mode:'UPI',multi_payment:{UPI:168},tax:8,discount:0};
 request={db,user:{_id:new ObjectId(),username:'Tester',access:{sales:{write:true}}},tenantContext:{branchId,licenseId:license},params:{id:String(id)}};
});
for(const [before,after] of [[false,true],[true,false],[true,true]]) {
test(`a correction cannot reclassify or discard a collected tip (${before} to ${after})`, async()=>{
  await db.collection('sales').updateOne({_id:id},{$set:{tip_amount:5,tip_in_total:before}});
  Object.assign(afterBill,{tip_amount:5,tip_in_total:after});
  await assert.rejects(apply(),/tip adjustments require reconciliation/);
  const sale=await db.collection('sales').findOne({_id:id});
  assert.equal(sale.tip_in_total,before);
  assert.equal(sale.sales_total,357);
  assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,4);
  assert.equal((await db.collection('cashregister').findOne({_id:register})).register_sales[0].register_amount,357);
});

}
test('the same separately paid tip stays outside corrected register collections', async()=>{
  await db.collection('sales').updateOne({_id:id},{$set:{tip_amount:5,tip_in_total:false}});
  Object.assign(afterBill,{tip_amount:5,tip_in_total:false});
  await apply();
  const sale=await db.collection('sales').findOne({_id:id});
  assert.deepEqual([sale.tip_amount,sale.tip_in_total,sale.sales_total],[5,false,168]);
  assert.equal((await db.collection('cashregister').findOne({_id:register})).register_sales[0].register_amount,168);
});

const apply=()=>service.amend(request,payload,{}, {quote:async()=>({status:true,data:structuredClone(afterBill)})});
test('a synced paid bill cannot change stock or payment on a second till',async()=>{
 await db.collection('sales').updateOne({_id:id},{$set:{'_syncMeta.src':'remote'}});
 const original=await db.collection('sales').findOne({_id:id});
 await assert.rejects(apply(),/original till/);
 assert.deepEqual(await db.collection('sales').findOne({_id:id}),original);
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,4);
});
test('moving a split bill to UPI retains original tender only in history', async()=>{
 const tender={cash_received:100,change_due:42.96};
 await db.collection('sales').updateOne({_id:id},{$set:tender});
 await apply();
 await apply();
 const sale=await db.collection('sales').findOne({_id:id});
 assert.equal(sale.cash_received,undefined);
 assert.equal(sale.change_due,undefined);
 assert.equal(sale.paid_bill_corrections.length,1);
 assert.deepEqual(sale.paid_bill_corrections[0].previousCash,tender);
});
test('corrects removed item and mixed payment to UPI 168 with audit and exactly-once stock restoration',async()=>{
 const plan=await db.collection('captain_payment_plans').findOne({_id:'plan'});
 assert.equal((await apply()).status,true);await apply();
 const sale=await db.collection('sales').findOne({_id:id});
 assert.equal(sale.sales_total,168);assert.equal(sale.paid_amount,168);assert.deepEqual(sale.multi_payment,{UPI:168});
 assert.equal(sale.items.length,1);assert.equal(sale.captain_payment_plan,undefined);
 assert.equal(sale.paid_bill_corrections.length,1);assert.equal(sale.paid_bill_corrections[0].before.sales_total,357);
 assert.equal(sale.paid_bill_corrections[0].money_movement,false);
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,5);
 assert.equal((await db.collection('items').findOne({_id:itemB})).available_quantity,0);
 assert.deepEqual(await db.collection('captain_payment_plans').findOne({_id:'plan'}),plan);
 const drawer=await db.collection('cashregister').findOne({_id:register});assert.equal(drawer.register_sales[0].register_amount,168);assert.deepEqual(drawer.register_sales[0].multi_payment,{UPI:168});
 assert.equal(sale.payment_correction_pending,undefined);
});
test('recovers after stock write interruption without restoring twice',async()=>{
 const original=db.collection.bind(db);let failed=false;
 request.db={collection(name){const col=original(name);if(name!=='items')return col;return new Proxy(col,{get(t,k){if(k==='updateOne')return async(...args)=>{const result=await t.updateOne(...args);if(!failed){failed=true;throw Error('interrupted');}return result;};const v=t[k];return typeof v==='function'?v.bind(t):v;}});}};
 await assert.rejects(apply(),/interrupted/);request.db=db;await apply();
 assert.equal((await original('items').findOne({_id:itemA})).available_quantity,5);
 assert.equal((await original('sales').findOne({_id:id})).paid_bill_corrections.length,1);
});
for(const mode of ['disabled','closed','shared','stale','no permission','extra item','wrong total'])test('rejects '+mode+' before changing the bill',async()=>{
 if(mode==='disabled')await db.collection('branches').updateOne({_id:branchId},{$set:{allow_payment_correction:false}});
 if(mode==='closed')await db.collection('cashregister').updateOne({_id:register},{$set:{register_status:'Closed'}});
 if(mode==='shared')await db.collection('captain_payment_plans').updateOne({_id:'plan'},{$set:{'payments.0.allocations.other':100}});
 if(mode==='stale')payload.paid_bill_correction.originalTotal=400;
 if(mode==='no permission')request.user.access={};
 if(mode==='extra item')afterBill.items[0].item_quantity=2;
 if(mode==='wrong total')afterBill.multi_payment={UPI:100};
 await assert.rejects(apply());assert.deepEqual(await db.collection('sales').findOne({_id:id}),old);
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,4);
});



test('a later correction remains audited after the Captain plan was archived',async()=>{
 await apply();const saved=await db.collection('sales').findOne({_id:id});
 payload.paid_bill_correction={id:'test-correction-000002',reason:'Correct recorded method',originalTotal:168,updatedAt:saved.updated_date.toISOString()};
 afterBill.payment_mode='Cash';afterBill.multi_payment={Cash:168};await apply();
 const again=await db.collection('sales').findOne({_id:id});assert.equal(again.paid_bill_corrections.length,2);assert.equal(again.payment_mode,'Cash');
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,5);
});
test('Captain journal replay does not overwrite a corrected bill or its register',async()=>{
 const plan=await db.collection('captain_payment_plans').findOne({_id:'plan'});
 plan.sales=[old];plan.snapshot={totalMinor:35700,currencyDigits:2,currencyCode:'INR',factor:100};plan.version=1;plan.saleTotals={[String(id)]:35700};
 await apply();const saved=await db.collection('sales').findOne({_id:id});
 await require('../src/services/captain-payments').reconcile(db,{branchId,license,branch:{},options:{}},plan);
 assert.deepEqual(await db.collection('sales').findOne({_id:id}),saved);
 assert.equal((await db.collection('cashregister').findOne({_id:register})).register_sales[0].register_amount,168);
});


test('a stale second editor cannot take over the first editor’s pending claim',async()=>{
 const other=structuredClone(payload);
 other.paid_bill_correction.id='test-correction-000010';
 const paused={...request,db:{collection(name){
  const coll=db.collection(name);
  if(name!=='sales')return coll;
  return new Proxy(coll,{get(target,key){
   if(key==='updateOne')return async(...args)=>{
    const result=await target.updateOne(...args);
    if(result.matchedCount && args[1].$set?.payment_correction_pending)throw Error('paused after claim');
    return result;
   };
   return target[key];
  }});
 }}};
 const quote=async()=>({status:true,data:structuredClone(afterBill)});
 let staged=false;
 const stale={...request,db:{collection(name){
  const coll=db.collection(name);
  if(name!=='captain_payment_plans')return coll;
  return {async findOne(...args){
   const plan=await coll.findOne(...args);
   if(!staged){
    staged=true;
    await assert.rejects(service.amend(paused,payload,{}, {quote}),/paused after claim/);
   }
   return plan;
  }};
 }}};
 await assert.rejects(service.amend(stale,other,{}, {quote}),/bill changed|pending/i);
 assert.ok(staged);
 const sale=await db.collection('sales').findOne({_id:id});
 assert.equal(sale.payment_correction_pending?.id,payload.paid_bill_correction.id);
 assert.equal(sale.sales_total,357);
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,4);
 await apply();
 assert.equal((await db.collection('sales').findOne({_id:id})).paid_bill_corrections.length,1);
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,5);
});
test('two corrections cannot both replace the same original bill',async()=>{
 const other=structuredClone(payload);other.paid_bill_correction.id='test-correction-000009';
 const results=await Promise.allSettled([apply(),service.amend(request,other,{}, {quote:async()=>({status:true,data:structuredClone(afterBill)})})]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await db.collection('sales').findOne({_id:id})).paid_bill_corrections.length,1);
 assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,5);
});
test('enabled inventory log is written once when retried',async()=>{
 await db.collection('branches').updateOne({_id:branchId},{$set:{stock_management_log:true}});
 await apply();await apply();assert.equal(await db.collection('stocklogs').countDocuments(),1);
});

async function closeDrawer() {
  const RegisterRepository = require('../src/repositories/register.repository');
  const repository = new RegisterRepository({
    branchId, licenseId: license, user: request.user,
    getCollection: async name => db.collection(name),
  });
  return repository.registercloseUpdate({cash_register_id: String(register), lock_device_id: 'desk'});
}

test('a lost unlock response can finish after close without editing the frozen drawer', async () => {
  const registers = db.collection('cashregister');
  await registers.updateOne({_id:register},{$set:{
    current_user_id:request.user._id,lock_device_id:'desk',opening_float:100,
    register_id:new ObjectId(),register_opendate:new Date(),
  }});
  let interrupted = false;
  request.db = {collection(name) {
    if(name!=='cashregister') return db.collection(name);
    return new Proxy(registers,{get(target,key) {
      if(key==='updateMany') return async (where,update) => {
        const result = await target.updateMany(where,update);
        if(update.$pull?.payment_correction_locks && !interrupted) {
          interrupted = true;
          throw Error('lost unlock response');
        }
        return result;
      };
      const value=target[key];
      return typeof value==='function'?value.bind(target):value;
    }});
  }};
  await assert.rejects(apply(),/lost unlock response/);
  request.db=db;
  const closed = await closeDrawer();
  assert.equal(closed.status,true,closed.message);
  const frozen = await registers.findOne({_id:register});
  assert.equal(frozen.closing_expected,100);
  assert.equal(frozen.closing_tenders.find(row=>row.method==='upi').amount,168);
  assert.equal((await apply()).status,true);
  assert.equal((await apply()).status,true);
  assert.deepEqual(await registers.findOne({_id:register}),frozen);
  const sale = await db.collection('sales').findOne({_id:id});
  assert.equal(sale.payment_correction_pending,undefined);
  assert.equal(sale.paid_bill_corrections.length,1);
  assert.equal((await db.collection('items').findOne({_id:itemA})).available_quantity,5);
});

test('a closed posting for another sale cannot complete this pending edit', async () => {
  const operation = payload.paid_bill_correction.id;
  const fingerprint = require('node:crypto').createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const pending = {kind:'paid-bill-edit',id:operation,fingerprint,registers:[register],stock:[],after:afterBill};
  await db.collection('sales').updateOne({_id:id},{$set:{
    payment_correction_pending:pending,
    paid_bill_corrections:[{id:operation,fingerprint,after:afterBill}],
  }});
  const shifts = db.collection('cashregister');
  await shifts.updateOne({_id:register},{$set:{
    register_status:'Closed',
    register_sales:[{sales_id:new ObjectId(),payment_correction_id:operation,register_amount:168,
      register_paymentmode:'UPI',multi_payment:{UPI:168}}],
  }});
  const frozen=await shifts.findOne({_id:register});
  await assert.rejects(apply(),{status:409});
  assert.deepEqual((await db.collection('sales').findOne({_id:id})).payment_correction_pending,pending);
  assert.deepEqual(await shifts.findOne({_id:register}),frozen);
});

test('a paid edit does not unlock a different till using the same request reference',async()=>{
  const other=new ObjectId();
  const shifts=db.collection('cashregister');
  await shifts.insertOne({_id:other,branch_id:branchId,license,register_status:'Opened',
    payment_correction_locks:[payload.paid_bill_correction.id]});
  const before=await shifts.findOne({_id:other});
  await apply();
  assert.deepEqual(await shifts.findOne({_id:other}),before);
});

test('another receipt with the same reference retains its stock marker and same-till lock',async()=>{
  const ref=payload.paid_bill_correction.id;
  await db.collection('items').updateOne({_id:itemA},{$set:{paid_bill_edit_operations:[ref]}});
  await db.collection('cashregister').updateOne({_id:register},{$set:{payment_correction_locks:[ref]}});
  await apply();
  await apply();
  const item=await db.collection('items').findOne({_id:itemA});
  assert.equal(item.available_quantity,5);
  assert.equal(item.paid_bill_edit_operations.length,2);
  assert.ok(item.paid_bill_edit_operations.includes(ref));
  assert.deepEqual((await db.collection('cashregister').findOne({_id:register})).payment_correction_locks,[ref]);
});
