'use strict';
const {test,before,after,beforeEach}=require('node:test'),assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient,ObjectId}=require('mongodb');
const {reserve}=require('../src/services/legacy-wallet-admission'),review=require('../src/services/legacy-wallet-review');
let mongo,client,db,customer,sales,admission,scope;
before(async()=>{mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());db=client.db('wallet-review');});
after(async()=>{await client?.close();await mongo?.stop();});
beforeEach(async()=>{
 await db.dropDatabase();customer={_id:new ObjectId(),license:new ObjectId(),branch_id:new ObjectId(),name:'Original customer',balance:100};
 sales=[{_id:new ObjectId(),license:customer.license,branch_id:customer.branch_id,customer_id:customer._id,sales_id:'S-42',payment_pending:30}];
 await db.collection('customers').insertOne(customer);await db.collection('sales').insertMany(sales);
 admission=await reserve(db,customer,sales,[],{id:'cashier'});scope={license:customer.license,branchId:customer.branch_id};
});
const read=()=>review.read(db,scope,admission.lock.id);
test('interrupted original review is sanitized and makes no writes',async()=>{
 const before=await db.collection('customers').findOne({});const result=await read();assert.equal(result.state,'review');assert.equal(result.savedBalance,null);assert.equal(result.balanceBefore,100);assert.deepEqual(result.sales,[{id:String(sales[0]._id),reference:'S-42',amount:30}]);
 assert.equal(JSON.stringify(result).includes('ledgerBefore'),false);assert.equal(JSON.stringify(result).includes('cashier'),false);assert.deepEqual(await db.collection('customers').findOne({}),before);
});
test('completed review preserves historical balance after later customer edits',async()=>{
 await admission.complete(70);await db.collection('customers').updateOne({_id:customer._id},{$set:{balance:200,name:'Changed'}});
 const result=await read();assert.equal(result.state,'completed');assert.equal(result.savedBalance,70);assert.equal(result.customer,'Original customer');assert.equal((await db.collection('customers').findOne({})).balance,200);
});
test('completed result with only a remaining sale hold stays release pending',async()=>{
 await admission.complete(70);await db.collection('sales').updateOne({_id:sales[0]._id},{$set:{wallet_entry_lock:admission.saleLock}});
 assert.equal((await read()).state,'release_pending');
});
test('completed result with customer hold stays release pending',async()=>{
 await admission.complete(70);await db.collection('customers').updateOne({_id:customer._id},{$set:{wallet_entry_lock:admission.lock}});assert.equal((await read()).state,'release_pending');
});
test('stopped result requires absence of original holds',async()=>{
 await db.collection('legacy_wallet_settlement_journals').updateOne({_id:admission.lock.id},{$set:{state:'stopped'}});assert.equal((await read()).state,'review');
 await db.collection('customers').updateMany({},{$unset:{wallet_entry_lock:''}});await db.collection('sales').updateMany({},{$unset:{wallet_entry_lock:''}});assert.equal((await read()).state,'stopped');
});
test('typed tenant and branch isolation and invalid IDs',async()=>{
 for(const other of [{...scope,license:String(scope.license)},{...scope,branchId:new ObjectId()}])await assert.rejects(review.read(db,other,admission.lock.id),{status:404});
 await assert.rejects(review.read(db,scope,'not-id'),{status:400});
});
for(const change of [ {'original.customerBefore.license':'other'},{'original.salesBefore.0.branch_id':'other'},{'original.salesBefore.0.payment_pending':-1},{'result.saleIds':[]},{'result.balance':NaN} ])test('unverifiable evidence is refused '+Object.keys(change)[0],async()=>{
 await admission.complete(70);await db.collection('legacy_wallet_settlement_journals').updateOne({_id:admission.lock.id},{$set:change});await assert.rejects(read(),{status:503});
});
