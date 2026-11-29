'use strict';
const {test,before,after,beforeEach}=require('node:test'),assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient,ObjectId}=require('mongodb');
const {change}=require('../src/services/direct-wallet-entry');
let mongo,client,db,customer,record;
before(async()=>{mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());db=client.db('direct-wallet');});
after(async()=>{await client?.close();await mongo?.stop();});
beforeEach(async()=>{await db.dropDatabase();customer={_id:new ObjectId(),license:new ObjectId(),branch_id:new ObjectId(),balance:0};record={customer_id:customer._id,license:customer.license,branch_id:customer.branch_id,type:'in',amount:50,date:new Date()};await db.collection('customers').insertOne(customer);});
const run=extra=>change({customers:db.collection('customers'),transactions:db.collection('transaction'),customer,record,actor:'Cashier',...extra});
test('deposit and removal save original completion and exact balances',async()=>{
 assert.equal(await run(),50);customer=await db.collection('customers').findOne({});assert.equal(customer.wallet_entry_lock,undefined);assert.equal(customer.direct_wallet_entry_results[0].actor,'Cashier');
 const existing=await db.collection('transaction').findOne({});assert.equal(await run({record:null,existing}),0);assert.equal(await db.collection('transaction').countDocuments(),0);assert.equal((await db.collection('customers').findOne({})).direct_wallet_entry_results.length,2);
});
test('competing original requests admit one ledger write',async()=>{
 const result=await Promise.allSettled([run(),run()]);assert.equal(result.filter(r=>r.status==='fulfilled').length,1);assert.equal(await db.collection('transaction').countDocuments(),1);
});
for(const field of ['wallet_entry_lock','books_receipt_lock','legacy_invoice_payment_lock'])test('null '+field+' blocks direct entry',async()=>{customer[field]=null;await db.collection('customers').replaceOne({_id:customer._id},customer);await assert.rejects(run(),/unfinished/);assert.equal(await db.collection('transaction').countDocuments(),0);});
for(const method of ['insertOne','deleteOne'])test('lost '+method+' reply retains snapshot and refuses replacement',async()=>{
 let existing;if(method==='deleteOne'){await run();customer=await db.collection('customers').findOne({});existing=await db.collection('transaction').findOne({});}
 const target=db.collection('transaction'),wrapped=new Proxy(target,{get(t,k){const v=t[k];return k===method?async(...args)=>{await v.apply(t,args);throw Error('reply lost');}:typeof v==='function'?v.bind(t):v;}});
 await assert.rejects(run({transactions:wrapped,...(existing?{record:null,existing}:{})}),/reply lost/);const held=await db.collection('customers').findOne({});assert.deepEqual(held.wallet_entry_lock.customerBefore,customer);assert.equal(held.balance,customer.balance);await assert.rejects(run({customer:held}),/unfinished/);assert.equal(await target.countDocuments(),existing?0:1);
});
test('spent credit cannot be removed and foreign branch cannot be inserted',async()=>{
 await run();const existing=await db.collection('transaction').findOne({});await db.collection('transaction').insertOne({...record,type:'out',amount:40});customer={...(await db.collection('customers').findOne({})),balance:10};await db.collection('customers').replaceOne({_id:customer._id},customer);await assert.rejects(run({record:null,existing}),/already been used/);await assert.rejects(run({record:{...record,branch_id:new ObjectId()}}),/original payment/);assert.equal(await db.collection('transaction').countDocuments(),2);
});

test('lost final completion reply returns original result on the same request without another entry',async()=>{
 const service=require('../src/services/direct-wallet-entry'),id=require('node:crypto').randomUUID(),original=service.command(id,'cashier',{kind:'add',amount:50});
 const target=db.collection('customers'),wrapped=new Proxy(target,{get(t,k){const v=t[k];return k==='updateOne'?async(...args)=>{const saved=await v.apply(t,args);if(args[1].$unset)throw Error('completion reply lost');return saved;}:typeof v==='function'?v.bind(t):v;}});
 await assert.rejects(run({customers:wrapped,original}),/completion reply lost/);
 customer=await target.findOne({});assert.equal(await run({original}),50);assert.equal(await db.collection('transaction').countDocuments(),1);
 await assert.rejects(run({original:service.command(id,'another',{kind:'add',amount:50})}),/differs/);
 await assert.rejects(run({original:service.command(id,'cashier',{kind:'add',amount:51})}),/differs/);
 assert.equal(customer.direct_wallet_entry_results.length,1);
});
test('same removal request returns saved result even after original row is gone',async()=>{
 const service=require('../src/services/direct-wallet-entry');await run();customer=await db.collection('customers').findOne({});const existing=await db.collection('transaction').findOne({});
 const original=service.command(require('node:crypto').randomUUID(),'cashier',{kind:'delete',entryId:String(existing._id)});
 assert.equal(await run({record:null,existing,original}),0);customer=await db.collection('customers').findOne({});
 assert.equal(await run({record:null,existing,original}),0);assert.equal(await db.collection('transaction').countDocuments(),0);assert.equal(customer.direct_wallet_entry_results.length,2);
});
test('unknown original ledger outcome stays held under the same request ID',async()=>{
 const service=require('../src/services/direct-wallet-entry'),original=service.command(require('node:crypto').randomUUID(),'cashier',{kind:'add',amount:50});
 const target=db.collection('transaction'),wrapped=new Proxy(target,{get(t,k){const v=t[k];return k==='insertOne'?async row=>{await t.insertOne(row);throw Error('ledger reply lost');}:typeof v==='function'?v.bind(t):v;}});
 await assert.rejects(run({transactions:wrapped,original}),/ledger reply lost/);customer=await db.collection('customers').findOne({});
 assert.deepEqual(service.outcome(customer,original),{state:'review'});await assert.rejects(run({original}),/needs review/);assert.equal(await target.countDocuments(),1);
});

test('read-only result HTTP distinguishes missing, review, saved and actor/branch denial',async()=>{
 const service=require('../src/services/direct-wallet-entry'),original=service.command(require('node:crypto').randomUUID(),'cashier',{kind:'add',amount:50});
 const express=require('express'),app=express();let user={_id:'cashier',license:customer.license,branch_access:[],access:{customer:{write:true}}},branch=customer.branch_id;
 app.use('/wallet-entries',require('../src/routes/direct-wallet-review').createRouter({protect(req,res,next){req.db=db;req.user=user;req.tenantContext={licenseId:customer.license,branchId:branch};next();}}));
 const http=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));}),url='http://127.0.0.1:'+http.address().port+'/wallet-entries/'+customer._id+'/'+original.id;
 try{
  user={...user,role:'owner',access:{}};let context=await fetch(url.replace(original.id,'context'));assert.equal(context.status,200);assert.match((await context.json()).data.serverInstance,/^wallet-/);
  user={...user,role:'staff',access:{customer:{write:false}}};assert.equal((await fetch(url.replace(original.id,'context'))).status,403);user={...user,access:{customer:{write:true}}};
  let response=await fetch(url);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).data.state,'missing');
  await run({original});response=await fetch(url);const result=(await response.json()).data;assert.equal(result.state,'saved');assert.equal(result.savedBalance,50);assert.equal(result.operation,'add');assert.equal(JSON.stringify(result).includes('requestHash'),false);
  user={...user,_id:'other'};assert.equal((await fetch(url)).status,403);user={...user,_id:'cashier'};branch=new ObjectId();assert.equal((await fetch(url)).status,404);branch=customer.branch_id;
  user={...user,api_token:true};assert.equal((await fetch(url)).status,403);user={...user,api_token:false};
  await db.collection('customers').updateOne({_id:customer._id},{$unset:{direct_wallet_entry_results:''},$set:{wallet_entry_lock:{...original,kind:'direct-wallet-entry',operation:'add'}}});assert.equal((await (await fetch(url)).json()).data.state,'review');
  assert.equal((await fetch(url,{method:'POST'})).status,404);assert.equal(await db.collection('transaction').countDocuments(),1);
 }finally{await new Promise(resolve=>http.close(resolve));}
});

test('process incarnation rejects missing originals after restart and never trusts caller identity',async()=>{
 const instance=require('../src/services/direct-wallet-instance'),first={},second={};const one=instance.current(first);assert.equal(instance.current(first),one);assert.notEqual(instance.current(second),one);
 assert.doesNotThrow(()=>instance.requireOriginal({app:first,body:{requestVersion:2,requestId:require('node:crypto').randomUUID(),serverInstance:one}}));
 assert.throws(()=>instance.requireOriginal({app:second,body:{requestVersion:2,requestId:require('node:crypto').randomUUID(),serverInstance:one}}),{status:409});
 assert.throws(()=>instance.requireOriginal({app:first,body:{requestVersion:2,serverInstance:one}}),{status:409});
});
