'use strict';
const {test,before,after,beforeEach}=require('node:test'),assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient,ObjectId}=require('mongodb');
const {reserve}=require('../src/services/legacy-wallet-admission'),review=require('../src/services/legacy-wallet-review');
let mongo,client,db,customer,sales,admission,scope,http,base,user,tenant;
before(async()=>{mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());db=client.db('wallet-review');
 const app=require('express')();app.use('/wallet-settlements',require('../src/routes/legacy-wallet-review').createRouter({protect(req,res,next){req.db=db;req.user=user;req.tenantContext=tenant;next();}}));
 http=await new Promise(resolve=>{const server=app.listen(0,'127.0.0.1',()=>resolve(server));});base='http://127.0.0.1:'+http.address().port+'/wallet-settlements/';});
after(async()=>{await new Promise(resolve=>http.close(resolve));await client?.close();await mongo?.stop();});
beforeEach(async()=>{
 await db.dropDatabase();customer={_id:new ObjectId(),license:new ObjectId(),branch_id:new ObjectId(),name:'Original customer',balance:100};
 sales=[{_id:new ObjectId(),license:customer.license,branch_id:customer.branch_id,customer_id:customer._id,sales_id:'S-42',payment_pending:30}];
 await db.collection('customers').insertOne(customer);await db.collection('sales').insertMany(sales);
 admission=await reserve(db,customer,sales,[],{id:'cashier'});scope={license:customer.license,branchId:customer.branch_id};user={license:customer.license,branch_access:[{branch_id:customer.branch_id}],access:{customer:{write:true}}};tenant={licenseId:customer.license,branchId:customer.branch_id};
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

test('authenticated read-only HTTP route returns no-store original result and rejects writes',async()=>{
 const response=await fetch(base+admission.lock.id);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.equal((await response.json()).data.state,'review');
 for(const method of ['POST','PATCH','DELETE'])assert.equal((await fetch(base+admission.lock.id,{method})).status,404);
});
for(const mode of ['permission','api token','api role','license','branch','typed branch'])test('HTTP refuses '+mode,async()=>{
 if(mode==='permission')user.access={};if(mode==='api token')user.api_token=true;if(mode==='api role')user.role='api';
 if(mode==='license')user.license=new ObjectId();if(mode==='branch')user.branch_access=[{branch_id:new ObjectId()}];if(mode==='typed branch')user.branch_access=[{branch_id:String(customer.branch_id)}];
 const response=await fetch(base+admission.lock.id);assert.equal(response.status,403);assert.equal(response.headers.get('cache-control'),'no-store');
});
test('authorized other branch gets no original request details',async()=>{
 tenant.branchId=new ObjectId();user.branch_access=[];const response=await fetch(base+admission.lock.id);assert.equal(response.status,404);assert.deepEqual(await response.json(),{type:'error',code:'review_unavailable'});
});

test('customer history filters before pagination and excludes other customer and branch',async()=>{
 const original=await db.collection('legacy_wallet_settlement_journals').findOne({_id:admission.lock.id});
 const rows=Array.from({length:24},(_,i)=>{const id=require('node:crypto').randomUUID(),at=new Date('2026-11-28T20:00:00Z');return {...original,_id:id,createdAt:at,original:{...original.original,id,startedAt:at,salesBefore:original.original.salesBefore.map(s=>({...s,sales_id:i===23?'Target [shop]':'Other'}))}};});
 await db.collection('legacy_wallet_settlement_journals').insertMany(rows);
 const endpoint=base+'?customer='+customer._id;
 let result=await (await fetch(endpoint+'&page=2')).json();assert.equal(result.data.total,25);assert.equal(result.data.rows.length,5);
 result=await (await fetch(endpoint+'&q='+encodeURIComponent('[shop]'))).json();assert.equal(result.data.total,1);assert.equal(result.data.rows[0].sales[0].reference,'Target [shop]');
 result=await (await fetch(endpoint+'&date=2026-11-28')).json();assert.equal(result.data.total,0);
 result=await (await fetch(endpoint+'&date=2026-11-29')).json();assert.ok(result.data.total>=24);
 result=await (await fetch(base+'?customer='+new ObjectId())).json();assert.equal(result.data.total,0);
 tenant.branchId=new ObjectId();user.branch_access=[];result=await (await fetch(endpoint)).json();assert.equal(result.data.total,0);
});
for(const query of ['','customer=bad','customer='+new ObjectId()+'&date=2026-02-30','customer='+new ObjectId()+'&page=0','customer='+new ObjectId()+'&sort=unsafe'])test('history rejects invalid filters '+query,async()=>{
 assert.equal((await fetch(base+'?'+query)).status,400);
});

for(const lang of ['en','ar'])test('real HTTP list to original result in '+lang,async()=>{
 const {JSDOM}=require('jsdom');const dom=new JSDOM('<main></main>'),container=dom.window.document.querySelector('main');
 const history=require('../../frontend/static/script/js/modules/js/legacy-wallet-history'),detail=require('../../frontend/static/script/js/modules/js/legacy-wallet-review');
 const calls=[],request=async(method,url)=>{calls.push(method);return (await fetch(base.replace('wallet-settlements/','')+url,{method})).json();};
 const currentScope=()=>({customer:String(customer._id),branch:String(customer.branch_id)});
 const view=history({container,request,currentScope,customerId:String(customer._id),language:()=>lang,detail});
 try{
  await view.load();assert.match(container.textContent,/S-42/);assert.equal(container.querySelector('section').dir,lang==='ar'?'rtl':'ltr');
  [...container.querySelectorAll('button')].find(b=>b.textContent.includes('S-42')).click();
  for(let i=0;i<100&&!container.textContent.includes(lang==='ar'?'رصيد المحفظة الأصلي':'Original wallet balance');i++)await new Promise(r=>setTimeout(r,5));
  assert.match(container.textContent,lang==='ar'?/رصيد المحفظة الأصلي/:/Original wallet balance/);assert.equal(calls.every(m=>m==='GET'),true);
  assert.equal(await db.collection('legacy_wallet_settlement_journals').countDocuments(),1);assert.ok((await db.collection('customers').findOne({})).wallet_entry_lock);
 }finally{view.close();dom.window.close();}
});
test('detail ignores response after customer scope changes and clears failed refresh',async()=>{
 const {JSDOM}=require('jsdom'),create=require('../../frontend/static/script/js/modules/js/legacy-wallet-review');
 const dom=new JSDOM('<main></main>'),container=dom.window.document.querySelector('main');let selected='one',resolve;
 const view=create({container,currentScope:()=>selected,requestId:admission.lock.id,request:()=>new Promise(r=>resolve=r)});
 try{const pending=view.load();selected='two';resolve({type:'success',data:await read()});await pending;assert.equal(container.textContent,'');}finally{view.close();dom.window.close();}
 const second=new JSDOM('<main></main>');let fails=false;const result=await read();const another=create({container:second.window.document.querySelector('main'),currentScope:()=>1,requestId:admission.lock.id,request:async()=>{if(fails)throw Error('Offline');return {type:'success',data:result};}});
 try{await another.load();assert.match(second.window.document.body.textContent,/Original customer/);fails=true;await another.load();assert.doesNotMatch(second.window.document.body.textContent,/Original customer/);assert.match(second.window.document.body.textContent,/Cannot verify/);}finally{another.close();second.window.close();}
});
