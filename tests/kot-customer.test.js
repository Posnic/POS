const test=require('node:test'),assert=require('node:assert/strict');
const {ObjectId}=require('node:module').createRequire(require.resolve('../api/package.json'))('mongodb');
const service=require('../api/src/services/captain-service');
function setup(){const branchId=new ObjectId(),licenseId=new ObjectId(),saleId=new ObjectId(),customerId=new ObjectId(),updated_date=new Date('2026-10-05T06:00:00Z'),writes=[],reads=[];const req={user:{id:'owner',role:'owner'},tenantContext:{branchId,licenseId},body:{branchId:String(branchId),saleId:String(saleId),customerId:String(customerId),seenAt:updated_date.toISOString()},db:{collection:name=>({findOne:async filter=>{reads.push({name,filter});return name==='branches'?{_id:branchId}:name==='sales'?{_id:saleId,updated_date}:name==='customers'?{_id:customerId,name:'Priya',phone:'9876543210'}:null;},updateOne:async(filter,update)=>{writes.push({filter,update});return{matchedCount:1};}})}};return{req,writes,reads,branchId,licenseId};}
test('customer assignment is branch scoped, revision checked, and never changes money or items',async()=>{const h=setup();const result=await service.customer(h.req);assert.equal(result.customer_name,'Priya');const lookup=h.reads.find(r=>r.name==='customers').filter;assert.equal(String(lookup.branch_id),String(h.branchId));assert.equal(String(lookup.license),String(h.licenseId));assert.equal(h.writes.length,1);assert.equal(h.writes[0].update.$set.sales_total,undefined);assert.equal(h.writes[0].update.$set.items,undefined);assert.deepEqual(h.writes[0].filter.captain_payment_plan,{$exists:false});});
test('stale or cross-branch customer assignment makes no write',async()=>{let h=setup();h.req.body.seenAt='2026-10-04T06:00:00Z';await assert.rejects(()=>service.customer(h.req),/Order changed/);assert.equal(h.writes.length,0);h=setup();h.req.body.branchId=String(new ObjectId());await assert.rejects(()=>service.customer(h.req),/authorized branch/);assert.equal(h.writes.length,0);});

test('sales write alone cannot read a saved customer through order assignment',async()=>{
 for(const access of [{},{customer:{read:false}},{customer:{read:true},customers:{read:false}}]){
  const h=setup();
  h.req.user={role:'staff',access:{sales:{write:true},...access}};
  await assert.rejects(()=>service.customer(h.req),{status:403});
  assert.equal(h.reads.some(r=>r.name==='customers'),false);
  assert.equal(h.writes.length,0);
  delete h.req.body.customerId;
  h.req.body.name='Guest';
  assert.equal((await service.customer(h.req)).customer_name,'Guest');
  assert.equal(h.reads.some(r=>r.name==='customers'),false);
 }
});
test('staff with customer read can choose only active branch records',async()=>{
 const h=setup();
 h.req.user={role:'staff',access:{sales:{write:true},customer:{read:true}}};
 assert.equal((await service.customer(h.req)).customer_name,'Priya');
 const filter=h.reads.find(r=>r.name==='customers').filter;
 assert.deepEqual(filter.is_deleted,{$ne:true});
 assert.equal(String(filter.branch_id),String(h.branchId));
});
