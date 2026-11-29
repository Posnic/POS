'use strict';
const {test,before,after,beforeEach}=require('node:test'),assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient,ObjectId}=require('mongodb');
const {reserve}=require('../src/services/legacy-wallet-admission');
let mongo,client,db,customer,sales,ledger;
before(async()=>{mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());db=client.db('wallet-admission');});
after(async()=>{await client?.close();await mongo?.stop();});
beforeEach(async()=>{
 await db.dropDatabase();const license=new ObjectId(),branch_id=new ObjectId();customer={_id:new ObjectId(),license,branch_id,balance:100};
 sales=[0,1].map(n=>({_id:new ObjectId(),license,branch_id,customer_id:customer._id,partial_balance:0,payment_pending:50,name:'Sale '+n}));
 ledger=[{_id:new ObjectId(),license,branch_id,customer_id:customer._id,type:'in',amount:100}];
 await db.collection('customers').insertOne(customer);await db.collection('sales').insertMany(sales);await db.collection('transaction').insertMany(ledger);
});
const start=(store=db)=>reserve(store,customer,sales,ledger,{id:'cashier',name:'Cashier'});
function intercept(fn){return {collection(name){const col=db.collection(name);return new Proxy(col,{get(target,key){const value=target[key];return key==='updateOne'?async(...args)=>fn(name,target,args):typeof value==='function'?value.bind(target):value;}});}};}
test('competing attempts admit one original batch',async()=>{
 const results=await Promise.allSettled([start(),start()]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 const original=results.find(r=>r.status==='fulfilled').value;
 for(const row of await db.collection('sales').find().toArray())assert.equal(row.wallet_entry_lock.id,original.lock.id);
 assert.deepEqual((await db.collection('customers').findOne({_id:customer._id})).wallet_entry_lock.ledgerBefore,ledger);
 await original.complete(100);const journal=await db.collection('legacy_wallet_settlement_journals').findOne({_id:original.lock.id});assert.equal(journal.state,'completed');assert.equal(journal.result.balance,100);assert.deepEqual(journal.result.saleIds,sales.map(row=>row._id));assert.deepEqual(journal.original.customerBefore,customer);assert.equal(await db.collection('sales').countDocuments({wallet_entry_lock:{$exists:true}}),0);assert.deepEqual(await db.collection('customers').findOne({_id:customer._id}),customer);
});
test('known pre-write contention releases unchanged owned holds',async()=>{
 await db.collection('sales').updateOne({_id:sales[1]._id},{$set:{name:'Changed'}});await assert.rejects(start(),/selected sale changed/);
 assert.equal(await db.collection('sales').countDocuments({wallet_entry_lock:{$exists:true}}),0);assert.deepEqual(await db.collection('customers').findOne({_id:customer._id}),customer);
});
test('failed rollback retains customer evidence for an unreleased sale',async()=>{
 const store=intercept(async(name,col,args)=>{
  if(name==='sales'&&args[0]._id.equals(sales[1]._id)&&args[1].$set?.wallet_entry_lock){
   await col.updateOne({_id:sales[0]._id},{$set:{name:'Changed after reservation'}});
   await col.updateOne({_id:sales[1]._id},{$set:{name:'Competing change'}});
  }
  return col.updateOne(...args);
 });
 await assert.rejects(start(store));const held=await db.collection('customers').findOne({_id:customer._id});assert.ok(held.wallet_entry_lock,'original evidence must remain while a sale is held');
 assert.equal((await db.collection('sales').findOne({_id:sales[0]._id})).wallet_entry_lock.id,held.wallet_entry_lock.id);
});
for(const target of ['customers','sales'])test('lost committed '+target+' admission reply retains original evidence',async()=>{
 let lost=false;const store=intercept(async(name,col,args)=>{const saved=await col.updateOne(...args);if(name===target&&!lost&&args[1].$set?.wallet_entry_lock){lost=true;throw Error('Lost reply');}return saved;});
 await assert.rejects(start(store),/Lost reply/);const held=await db.collection('customers').findOne({_id:customer._id});assert.deepEqual(held.wallet_entry_lock.customerBefore,customer);assert.deepEqual(held.wallet_entry_lock.salesBefore,sales);
 assert.equal(await db.collection('transaction').countDocuments(),1);
});
test('lost sale release reply leaves customer evidence',async()=>{
 let loseRelease=false;const store=intercept(async(name,col,args)=>{const saved=await col.updateOne(...args);if(name==='sales'&&loseRelease&&args[1].$unset){loseRelease=false;throw Error('Lost release');}return saved;});
 const admission=await start(store);loseRelease=true;await assert.rejects(admission.complete(100),/Lost release/);assert.ok((await db.collection('customers').findOne({_id:customer._id})).wallet_entry_lock);
});
test('oversized evidence is refused before customer admission',async()=>{
 await assert.rejects(reserve(db,customer,sales,[{note:'x'.repeat(524288)}],{}),/review limit/);assert.deepEqual(await db.collection('customers').findOne({_id:customer._id}),customer);
});

test('lost committed journal completion keeps reservations and original result',async()=>{
 const store=intercept(async(name,col,args)=>{const saved=await col.updateOne(...args);if(name==='legacy_wallet_settlement_journals'&&args[1].$set?.state==='completed')throw Error('Lost completion');return saved;});
 const admission=await start(store);await assert.rejects(admission.complete(100),/Lost completion/);
 const journal=await db.collection('legacy_wallet_settlement_journals').findOne({_id:admission.lock.id});assert.equal(journal.state,'completed');assert.equal(journal.result.balance,100);
 assert.equal(await db.collection('sales').countDocuments({wallet_entry_lock:{$exists:true}}),2);assert.ok((await db.collection('customers').findOne({_id:customer._id})).wallet_entry_lock);
});
test('journal unavailable prevents customer or sale admission',async()=>{
 const store={collection(name){if(name==='legacy_wallet_settlement_journals')return {insertOne:async()=>{throw Error('Journal unavailable');}};return db.collection(name);}};
 await assert.rejects(start(store),/Journal unavailable/);assert.deepEqual(await db.collection('customers').findOne({_id:customer._id}),customer);assert.equal(await db.collection('sales').countDocuments({wallet_entry_lock:{$exists:true}}),0);
});
test('known pre-write contention retains stopped original request',async()=>{
 await db.collection('sales').updateOne({_id:sales[1]._id},{$set:{name:'Changed'}});await assert.rejects(start());
 const journal=await db.collection('legacy_wallet_settlement_journals').findOne();assert.equal(journal.state,'stopped');assert.deepEqual(journal.original.salesBefore,sales);assert.equal(journal.result,undefined);
});
