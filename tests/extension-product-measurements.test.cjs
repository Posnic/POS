'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {request,revision}=require('../api/src/services/extension-product-measurements');
const row={_id:'3'.repeat(24),name:'Coconut milk 400ml',parcel_details:{weightKg:0.4,lengthCm:5,widthCm:5,heightCm:10},updated_date:new Date('2026-11-01')};
function fixture(body){
 const calls=[];const req={body,user:{_id:'4'.repeat(24),role:'owner'},extension:{scope:{license:'1'.repeat(24),branchId:'2'.repeat(24)},descriptor:{id:'example.orders',commands:{'product.measurements':['write']}},actor:{permissions:['read','write']}},db:{collection:name=>({findOne:async filter=>{calls.push({type:'read',filter});return row;},insertOne:async value=>{calls.push({type:'audit',value});},updateOne:async(filter,update)=>{calls.push({type:'write',filter,update});return {matchedCount:1};}})}};
 return {req,calls};
}
test('saving parcel metadata preserves prices, names and stock and advances the item sync timestamp',async()=>{
 const {req,calls}=fixture({action:'save',id:row._id,expectedName:row.name,revision:revision(row),measurements:{weightKg:0.5,lengthCm:6,widthCm:6,heightCm:12}});
 const saved=await request(req);const write=calls.find(c=>c.type==='write');
 assert.deepEqual(Object.keys(write.update.$set).sort(),['parcel_details','updated_date']);assert.ok(write.update.$set.updated_date>row.updated_date);
 assert.equal(String(write.filter.license),'1'.repeat(24));assert.deepEqual(write.filter.name,{$eq:row.name});assert.equal(saved.metadata.parcel_details.weightKg,0.5);
});
test('stale and unauthorized measurement saves make no writes',async()=>{
 for(const change of [{revision:'stale'},{expectedName:'Different item'}]){const {req,calls}=fixture({action:'save',id:row._id,expectedName:row.name,revision:revision(row),...change});await assert.rejects(request(req),/Product changed/);assert.equal(calls.some(c=>c.type==='write'),false);}
 const {req,calls}=fixture({action:'read',id:row._id});req.user={role:'cashier',access:{}};await assert.rejects(request(req),/permission/);assert.equal(calls.length,0);
});
