const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {MongoClient,ObjectId}=require('mongodb');
const service=require('../../../src/services/sale-customer');
let server,client,db;
const scope={branchId:new ObjectId(),license:new ObjectId()};
const input={create_customer_on_save:true,customer_name:'New Buyer',customer_state:'Goa'};
before(async()=>{server=await MongoMemoryServer.create({instance:{args:['--wiredTigerCacheSizeGB','0.25','--wiredTigerEngineConfigString','log=(file_max=10MB,prealloc=false)']}});client=await MongoClient.connect(server.getUri());db=client.db('sale_customer_test');});
after(async()=>{await client?.close();await server?.stop();});
beforeEach(async()=>{await db.dropDatabase();});
async function saved(data=input){const planned=await service.plan(db,scope,data);const sale={_id:new ObjectId(),branch_id:scope.branchId,license:scope.license,customer_id:planned.id,customer_name:data.customer_name,customer_phone:data.customer_phone||'',customer_state:data.customer_state,customer_creation_pending:planned.pending};await db.collection('sales').insertOne(sale);return sale;}
test('planning an abandoned/failed sale writes no customer; successful save creates name-only customer',async()=>{
 const planned=await service.plan(db,scope,input);assert(planned.pending);assert.equal(await db.collection('customers').countDocuments(),0);
 const sale=await saved();await service.finish(db,scope,sale._id);const customer=await db.collection('customers').findOne({_id:sale.customer_id});assert.equal(customer.name,'New Buyer');assert.equal(customer.phone,'');assert.equal(customer.state,'Goa');assert(customer.updated_date instanceof Date);
 assert.equal((await db.collection('sales').findOne({_id:sale._id})).customer_creation_pending,false);
});
test('concurrent saves/retries reuse stable id and do not overwrite edited contact data',async()=>{
 const a=await saved(),b=await saved();assert.equal(String(a.customer_id),String(b.customer_id));await Promise.all([service.finish(db,scope,a._id),service.finish(db,scope,b._id)]);assert.equal(await db.collection('customers').countDocuments(),1);
 await db.collection('customers').updateOne({_id:a.customer_id},{$set:{phone:'changed',balance:99}});await service.finish(db,scope,a._id);assert.equal((await db.collection('customers').findOne({_id:a.customer_id})).balance,99);
});
test('exact existing name is reused case-insensitively; ambiguous names require selection',async()=>{
 const id=new ObjectId();await db.collection('customers').insertOne({_id:id,branch_id:scope.branchId,license:scope.license,name:'NEW BUYER'});assert.equal(String((await service.plan(db,scope,input)).id),String(id));await db.collection('customers').insertOne({branch_id:scope.branchId,license:scope.license,name:'New Buyer'});await assert.rejects(service.plan(db,scope,input),/Select the correct/);
});
test('committed sale recovery works after restart and never crosses branches or revives deletion',async()=>{
 const sale=await saved();const other={...scope,branchId:new ObjectId()};await service.recover(db,other,'New');assert.equal(await db.collection('customers').countDocuments(),0);await service.recover(db,scope,'New');assert.equal(await db.collection('customers').countDocuments(),1);
 await db.collection('customers').updateOne({_id:sale.customer_id},{$set:{is_deleted:true}});await assert.rejects(service.plan(db,scope,input),/deleted/);await service.finish(db,scope,sale._id);assert.equal((await db.collection('customers').findOne({_id:sale.customer_id})).is_deleted,true);
});
test('deferred checkout rechecks current permissions and customer fields before writing', async () => {
 const data={...input,customer_new_only:true,customer_phone:'+447700900123'};
 const refusal={code:'customer_review'};
 await assert.rejects(service.plan(db,{...scope,canCreateCustomer:false},data),refusal);
 for(const fields of [[],['city:required'],['date_of_birth:required'],['phone','email:required']])
  await assert.rejects(service.plan(db,scope,data,fields),refusal);
 assert.equal((await service.plan(db,scope,data,['phone:required'])).pending,true);
 assert.equal(await db.collection('customers').countDocuments(),0);
});

test('phone sharing requires explicit immediate creation and honors the license boundary', async () => {
 const data={...input,customer_phone:'+447700900123',allow_shared_phone:true};
 const people=db.collection('customers');
 const row={license:scope.license,branch_id:new ObjectId(),name:'Other person',phone:data.customer_phone};
 await people.insertMany([{...row,license:new ObjectId()},{...row,is_deleted:true}]);
 assert.equal((await service.plan(db,scope,data)).pending,true);
 await people.insertOne(row);
 await assert.rejects(service.plan(db,scope,data),{code:'customer_review',message:/phone/});
 assert.equal(await people.countDocuments(),3);
 assert.equal(await db.collection('sales').countDocuments(),0);
});

test('a customer appearing after review requires selection for new-only checkout',async()=>{
 const fresh={...input,customer_new_only:true};
 assert.equal((await service.plan(db,scope,fresh)).pending,true);
 const sale=await saved();
 await service.finish(db,scope,sale._id);
 await assert.rejects(service.plan(db,scope,fresh),{code:'customer_review',message:/Choose the saved/});
 assert.equal(String((await service.plan(db,scope,input)).id),String(sale.customer_id));
 await service.finish(db,scope,sale._id);
 assert.equal(await db.collection('customers').countDocuments(),1);
});

test('cloud and other till reuse the same identifier and preserve references on round-trip',async()=>{
 const sale=await saved();await service.finish(db,scope,sale._id);const docs=await db.collection('customers').find().toArray();const cloud=client.db('sale_customer_cloud'),till=client.db('sale_customer_other');await cloud.dropDatabase();await till.dropDatabase();for(const target of [cloud,till]){for(const doc of docs)await target.collection('customers').replaceOne({_id:doc._id},doc,{upsert:true});assert.equal(String((await service.plan(target,scope,input)).id),String(sale.customer_id));}assert.notEqual(String(service.customerId({...scope,branchId:new ObjectId()},input.customer_name)),String(sale.customer_id));await cloud.dropDatabase();await till.dropDatabase();
});

test('birthday worker selects only eligible branch birthdays and deduplicates concurrent runs',async()=>{
 const worker=require('../../../src/services/customer-birthday-worker');
 const actor=new ObjectId();await db.collection('branches').insertOne({_id:scope.branchId,license:scope.license,time_zone:'Asia/Calcutta'});
 await db.collection('users').insertOne({_id:actor,license:scope.license,usertype:'super_admin',branch_id:scope.branchId});
 await db.collection('messaging_settings').insertOne({license:scope.license,branch_id:scope.branchId,whatsapp_enabled:true,birthday:{enabled:true,user_id:actor,time:'09:00',message:'Happy birthday, {name}!'}});
 const base={license:scope.license,branch_id:scope.branchId,name:'Birthday Buyer',phone:'+919000000000',date_of_birth:'1995-12-11'};
 await db.collection('customers').insertMany([{...base},{...base,preferences:{whatsappNotifications:false}},{...base,date_of_birth:'1995-12-12'},{...base,branch_id:new ObjectId()},{...base,is_deleted:true}]);
 const calls=[];const options={now:new Date('2026-12-11T05:00:00Z'),send:async(...args)=>{calls.push(args);return {ok:true};}};
 await Promise.all([worker.drain(db,options),worker.drain(db,options)]);await worker.drain(db,options);
 assert.equal(calls.length,1);assert.equal(await db.collection('campaign_sends').countDocuments({status:'accepted'}),1);
});

test('birthday settings enforce write permissions and allow authorized activation and deactivation',async(t)=>{
 t.mock.method(require('../../../src/models/base.model'), 'getDb', async()=>db);
 const {handle}=require('../../../src/services/customer-messaging-options');
 const {runWithTenant}=require('../../../src/db/tenant-context');
 const {runWithRequestContext}=require('../../../src/utils/request-context');
 await db.collection('branches').insertOne({_id:scope.branchId,license:scope.license,time_zone:'Asia/Calcutta'});
 const invoke=async(role,body)=>{
  let code=200,result;const res={status(n){code=n;return this;},json(v){result=v;return v;}};
  await runWithTenant({db},()=>runWithRequestContext({license:scope.license,currentBranch:scope.branchId},()=>handle({method:'PUT',tenantContext:{branchId:scope.branchId,licenseId:scope.license},user:{_id:new ObjectId(),usertype:role},body},res)));
  return {code,result};
 };
 assert.equal((await invoke('cashier',{sale_customer_fields:['phone']})).code,403);
 assert.equal((await invoke('super_admin',{sale_customer_fields:['password']})).code,400);
 assert.equal(await db.collection('messaging_settings').countDocuments(),0);
 const birthday={enabled:true,time:'09:00',message:'Happy birthday!'};
 assert.equal((await invoke('super_admin',{birthday})).code,200);
 const saved=await db.collection('messaging_settings').findOne({branch_id:scope.branchId});
 assert.equal(saved.birthday.enabled,true);
 assert.equal((await invoke('super_admin',{birthday:{...birthday,enabled:false}})).code,200);
 assert.equal((await db.collection('messaging_settings').findOne({branch_id:scope.branchId})).birthday.enabled,false);
});
