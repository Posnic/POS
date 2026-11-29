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
