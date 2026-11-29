'use strict';
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient,ObjectId}=require('mongodb');
const express=require('express');
let mongo,client,db,http,base,row,user,tenant;
const license=new ObjectId(),branch=new ObjectId(),customer=new ObjectId(),sale=new ObjectId(),id=new ObjectId().toHexString();
before(async()=>{
 mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());db=client.db('deletion-review');
 process.env.MONGODB_URI=mongo.getUri('deletion-review');
 const {createRouter}=require('../src/routes/sale-deletion-review');
 await require('../src/models/base.model').prototype.initializeDB();
 const app=express();app.use('/sale-deletions',createRouter({protect(req,res,next){req.db=db;req.user=user;req.tenantContext=tenant;next();}}));
 http=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});base='http://127.0.0.1:'+http.address().port+'/sale-deletions/';
});
after(async()=>{await new Promise(resolve=>http?.close(resolve));await require('../src/models/base.model').mongoClient?.close();await client?.close();await mongo?.stop();});
beforeEach(async()=>{
 await db.dropDatabase();user={license,role:'staff',branch_access:[{branch_id:branch}],access:{sales:{delete:true}}};tenant={licenseId:license,branchId:branch};
 row={_id:id,version:1,license,branch_id:branch,customer_id:customer,state:'review',createdAt:new Date(),original:{kind:'sale-deletion',token:id,
 customerBefore:{_id:customer,license,branch_id:branch,name:'Customer',privateNote:'secret'},ledgerBefore:[{secret:123}],
 salesBefore:[{_id:sale,license,branch_id:branch,customer_id:customer,sales_id:'SALE-1'}]}};
 await db.collection('sale_deletion_journals').insertOne(row);await db.collection('customers').insertOne({_id:customer,license,branch_id:branch,wallet_entry_lock:{kind:'sale-deletion',token:id}});
});
const get=()=>fetch(base+id);
test('read-only review returns original summary without ledger or changing reservation',async()=>{
 const response=await get();assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 const {data}=await response.json();assert.equal(data.state,'review');assert.equal(data.sales[0].reference,'SALE-1');assert.equal(data.customer,'Customer');
 assert.deepEqual(Object.keys(data).sort(),['completedAt','customer','id','requestedAt','sales','state']);
 assert.deepEqual(await db.collection('sale_deletion_journals').findOne({_id:id}),row);
 assert.equal((await db.collection('customers').findOne({_id:customer})).wallet_entry_lock.token,id);
 assert.equal((await fetch(base+id,{method:'POST'})).status,404);
});
test('completed result distinguishes saved deletion from pending reservation release',async()=>{
 await db.collection('sale_deletion_journals').updateOne({_id:id},{$set:{state:'completed',result:{saleIds:[sale],completedAt:new Date()}}});
 assert.equal((await (await get()).json()).data.state,'release_pending');
 await db.collection('customers').updateOne({_id:customer},{$unset:{wallet_entry_lock:''}});
 assert.equal((await (await get()).json()).data.state,'completed');
});
test('stopped request with retained reservation remains held for review',async()=>{
 await db.collection('sale_deletion_journals').updateOne({_id:id},{$set:{state:'stopped'}});
 assert.equal((await (await get()).json()).data.state,'review');
 await db.collection('customers').updateOne({_id:customer},{$unset:{wallet_entry_lock:''}});
 assert.equal((await (await get()).json()).data.state,'stopped');
});
for(const mode of ['permission','branch','license','typed branch','token','legacy api'])test('rejects '+mode,async()=>{
 if(mode==='permission')user.access={};if(mode==='branch')user.branch_access=[{branch_id:new ObjectId()}];
 if(mode==='license')user.license=new ObjectId();if(mode==='typed branch')user.branch_access=[{branch_id:String(branch)}];
 if(mode==='token')user.api_token=true;if(mode==='legacy api')user={...user,role:'api',access:{}};
 assert.equal((await get()).status,403);
});
test('authorized different branch cannot discover original request',async()=>{
 tenant.branchId=new ObjectId();user.branch_access=[];assert.equal((await get()).status,404);
});
for(const mode of ['result','customer','date'])test('holds malformed '+mode+' evidence',async()=>{
 const change=mode==='result'?{state:'completed',result:{saleIds:[new ObjectId()],completedAt:new Date()}}:mode==='customer'?{'original.salesBefore.0.customer_id':new ObjectId()}:{createdAt:'yesterday'};
 await db.collection('sale_deletion_journals').updateOne({_id:id},{$set:change});assert.equal((await get()).status,503);
});
