'use strict';
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient,ObjectId}=require('mongodb');
const service=require('../src/services/paid-bill-edit');
let server,client,db,old,payload,afterBill,request;
const branchId=new ObjectId(),license=new ObjectId(),id=new ObjectId(),itemA=new ObjectId(),itemB=new ObjectId(),customer=new ObjectId(),register=new ObjectId();
before(async()=>{server=await MongoMemoryServer.create();client=await MongoClient.connect(server.getUri());db=client.db('paid-edit');});
after(async()=>{await client?.close();await server?.stop();});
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
const apply=()=>service.amend(request,payload,{}, {quote:async()=>({status:true,data:structuredClone(afterBill)})});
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

test('wallet settlement prevents correction and restaurant deletion without changing financial originals',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete');
 await db.collection('sales').updateOne({_id:id},{$set:{captain_payment_version:1}});
 await db.collection('captain_payment_plans').updateOne({_id:'plan'},{$set:{version:1,projectedVersion:1,sales:[old]}});
 const names=['sales','items','cashregister','captain_payment_plans','transaction','stocklogs'];
 const snapshot=()=>Promise.all(names.map(name=>db.collection(name).find({}).sort({_id:1}).toArray()));
 for(const lock of [null,{kind:'sale-settlement',commandId:'original-request'}]){
  await db.collection('sales').updateOne({_id:id},{$set:{wallet_entry_lock:lock}});
  const original=await snapshot();
  await assert.rejects(apply(),/bill changed/);
  await assert.rejects(deletion.begin(db,await db.collection('sales').findOne({_id:id})),/changed|updated/);
  assert.deepEqual(await snapshot(),original);
 }
 await db.collection('sales').updateOne({_id:id},{$unset:{wallet_entry_lock:''}});
 const admitted=await deletion.begin(db,await db.collection('sales').findOne({_id:id}));assert.equal(typeof admitted.finish,'function');
});

test('partial-sale deletion refuses customer payment ownership before sale admission',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete');
 const sale={_id:new ObjectId(),license,branch_id:branchId,customer_id:customer,partial_check:true,sale_process:'Add',payment_status:'Partialy Paid'};
 await db.collection('sales').insertOne(sale);
 await db.collection('customers').insertOne({_id:customer,license,branch_id:branchId,balance:50});
 for(const field of ['wallet_entry_lock','books_receipt_lock','legacy_invoice_payment_lock'])for(const value of [null,{original:true}]){
  await db.collection('customers').updateOne({_id:customer},{$set:{[field]:value}});
  const before=await db.collection('sales').findOne({_id:sale._id}),beforeCustomer=await db.collection('customers').findOne({_id:customer});
  await assert.rejects(deletion.begin(db,sale),{statusCode:409});
  assert.deepEqual(await db.collection('sales').findOne({_id:sale._id}),before);
  assert.deepEqual(await db.collection('customers').findOne({_id:customer}),beforeCustomer);
  await db.collection('customers').updateOne({_id:customer},{$unset:{[field]:''}});
 }
 const admitted=await deletion.begin(db,sale);await admitted.finish();
 await assert.rejects(deletion.begin(db,{...sale,branch_id:new ObjectId()}),{statusCode:409});
 await db.collection('customers').updateOne({_id:customer},{$set:{is_deleted:true}});
 await assert.rejects(deletion.begin(db,sale),{statusCode:409});
});


test('partial-sale deletion reserves shared customer across a batch and retains interrupted ownership',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete');
 const first={_id:new ObjectId(),license,branch_id:branchId,customer_id:customer,partial_check:true};
 const second={...first,_id:new ObjectId()};await db.collection('sales').insertMany([first,second]);
 await db.collection('customers').insertOne({_id:customer,license,branch_id:branchId,balance:50});
 const customerAdmissions=new Map(),options={customerAdmissions,selectedSaleIds:[first._id,second._id]};
 const one=await deletion.begin(db,first,options),two=await deletion.begin(db,second,options);
 const held=await db.collection('customers').findOne({_id:customer});
 assert.equal(held.wallet_entry_lock.kind,'sale-deletion');assert.equal(customerAdmissions.size,1);
 assert.deepEqual(held.wallet_entry_lock.saleIds,[first._id,second._id]);
 const wallet=require('../src/services/customer-wallet-request').create({db});
 await assert.rejects(wallet.submit({authority:'books-11111111-1111-4111-8111-111111111111',license:String(license),branchId:String(branchId),customerId:String(customer),actorId:'fixture'},
  '22222222-2222-4222-8222-222222222222',{kind:'add',type:'in',amount:10,date:new Date().toISOString()}),{code:'wallet_request_conflict'});
 assert.equal(await db.collection('transaction').countDocuments({customer_id:customer}),0);

 await assert.rejects(deletion.begin(db,first),{statusCode:409});
 // Every payment using the shared absence predicate is refused while deleting.
 assert.equal((await db.collection('customers').updateOne({_id:customer,wallet_entry_lock:{$exists:false}},{$set:{books_receipt_lock:{other:true}}})).matchedCount,0);
 await one.finish({started:true,completed:false});await two.finish({started:true,completed:false});
 assert.ok((await db.collection('customers').findOne({_id:customer})).wallet_entry_lock);
});
test('unstarted and completed deletion release only their own customer reservation',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete');
 const sale={_id:new ObjectId(),license,branch_id:branchId,customer_id:customer,partial_check:true};
 await db.collection('sales').insertOne(sale);await db.collection('customers').insertOne({_id:customer,license,branch_id:branchId,balance:50});
 const one=await deletion.begin(db,sale);await one.finish({started:false,completed:false});
 assert.equal(Object.hasOwn(await db.collection('customers').findOne({_id:customer}),'wallet_entry_lock'),false);
 const two=await deletion.begin(db,sale);await two.finish({started:true,completed:true});
 assert.equal(Object.hasOwn(await db.collection('customers').findOne({_id:customer}),'wallet_entry_lock'),false);
 const three=await deletion.begin(db,sale);await db.collection('customers').updateOne({_id:customer},{$set:{wallet_entry_lock:{other:true}}});
 await three.finish({started:false,completed:false});assert.deepEqual((await db.collection('customers').findOne({_id:customer})).wallet_entry_lock,{other:true});
});
test('a payment arriving at customer admission wins before any sale deletion admission',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete');
 const sale={_id:new ObjectId(),license,branch_id:branchId,customer_id:customer,partial_check:true};
 await db.collection('sales').insertOne(sale);const customers=db.collection('customers');await customers.insertOne({_id:customer,license,branch_id:branchId,balance:50});
 const racing={collection:name=>name!=='customers'?db.collection(name):{
  findOne:q=>customers.findOne(q),updateOne:async(...args)=>{await customers.updateOne({_id:customer},{$set:{wallet_entry_lock:{payment:true}}});return customers.updateOne(...args);}
 }};
 await assert.rejects(deletion.begin(racing,sale),{statusCode:409});
 assert.deepEqual(await db.collection('sales').findOne({_id:sale._id}),sale);
 assert.deepEqual((await customers.findOne({_id:customer})).wallet_entry_lock,{payment:true});
});


test('deletion retains scoped original wallet evidence and refuses oversized recovery before admission',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete');
 const sale={_id:new ObjectId(),license,branch_id:branchId,customer_id:customer,partial_check:true};
 const original={_id:customer,license,branch_id:branchId,balance:50,name:'Original'};
 await db.collection('sales').insertOne(sale);await db.collection('customers').insertOne(original);
 const row={_id:new ObjectId(),customer_id:customer,license,branch_id:branchId,amount:50,type:'in'};
 await db.collection('transaction').insertMany([row,{...row,_id:new ObjectId(),branch_id:new ObjectId(),amount:900}]);
 const admitted=await deletion.begin(db,sale);
 const held=await db.collection('customers').findOne({_id:customer});
 assert.deepEqual(held.wallet_entry_lock.customerBefore,original);assert.deepEqual(held.wallet_entry_lock.ledgerBefore,[row]);
 await admitted.finish({started:false,completed:false});
 await db.collection('transaction').updateOne({_id:row._id},{$set:{description:'x'.repeat(512*1024)}});
 await assert.rejects(deletion.begin(db,sale),{statusCode:409});
 assert.deepEqual(await db.collection('customers').findOne({_id:customer}),original);
 assert.equal(Object.hasOwn(await db.collection('sales').findOne({_id:sale._id}),'captain_edit_token'),false);
});


test('sale deletion stock receipt survives a lost write reply and later unrelated stock movement',async()=>{
 const deletion=require('../src/services/restaurant-sale-delete'),stock=require('../src/services/sale-deletion-stock');
 const line={item_id:itemA,item_quantity:0.123456789},sale={_id:new ObjectId(),license,branch_id:branchId,customer_id:customer,partial_check:true,items:[line]};
 await db.collection('sales').insertOne(sale);await db.collection('customers').insertOne({_id:customer,license,branch_id:branchId,balance:0});
 const admission=await deletion.begin(db,sale),items=db.collection('items');let lost=true;
 const wrapped={collection:name=>name!=='items'?db.collection(name):{findOne:q=>items.findOne(q),updateOne:async(...args)=>{const result=await items.updateOne(...args);if(lost){lost=false;throw Error('stock reply lost');}return result;}}};
 await assert.rejects(stock.apply(wrapped,admission.customerAdmission,sale._id,0,line),/stock reply lost/);
 const first=await items.findOne({_id:itemA});assert.equal(first.available_quantity,4+0.123456789);assert.equal(Object.keys(first.extension_stock_effects).length,1);
 await items.updateOne({_id:itemA},{$inc:{available_quantity:2}});
 const result=await stock.apply(db,admission.customerAdmission,sale._id,0,line);
 assert.equal(result.before,4);assert.equal(result.after,4+0.123456789);
 assert.equal((await items.findOne({_id:itemA})).available_quantity,first.available_quantity+2);
 await assert.rejects(stock.apply(db,admission.customerAdmission,sale._id,0,{...line,item_quantity:8}),{statusCode:409});
 await admission.finish({started:true,completed:true});
 await assert.rejects(stock.apply(db,admission.customerAdmission,sale._id,0,line),{statusCode:409});
});
