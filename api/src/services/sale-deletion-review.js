"use strict";
const {BSON}=require('mongodb');
const {isDeepStrictEqual}=require('node:util');
const same=(a,b)=>isDeepStrictEqual(BSON.EJSON.serialize(a,{relaxed:false}),BSON.EJSON.serialize(b,{relaxed:false}));
const date=value=>value instanceof Date&&Number.isFinite(+value);
function invalid(){throw Object.assign(new Error('Saved deletion cannot be verified.'),{status:503});}
async function describe(db,row){
 const original=row.original;
 if(row.version!==1||!original||original.kind!=='sale-deletion'||original.token!==row._id||
  !Array.isArray(original.salesBefore)||!original.salesBefore.length||original.salesBefore.length>1000||
  !date(row.createdAt)||!['prepared','reserved','review','stopped','completed'].includes(row.state))invalid();
 if(!same(original.customerBefore?._id,row.customer_id)||!same(original.customerBefore?.license,row.license)||!same(original.customerBefore?.branch_id,row.branch_id))invalid();
 const sales=original.salesBefore.map(sale=>{
  if(!sale?._id||!same(sale.license,row.license)||!same(sale.branch_id,row.branch_id)||!same(sale.customer_id||sale.customer,row.customer_id))invalid();
  return {id:String(sale._id),reference:String(sale.sales_id||sale.invoice_number||sale._id).slice(0,128)};
 });
 if(row.state==='completed'&&(!date(row.result?.completedAt)||!Array.isArray(row.result?.saleIds)||
  !same(row.result.saleIds.map(String),sales.map(sale=>sale.id))))invalid();
 const customer=await db.collection('customers').findOne({_id:row.customer_id,license:row.license,branch_id:row.branch_id},
  {projection:{'wallet_entry_lock.kind':1,'wallet_entry_lock.token':1}});
 const held=customer?.wallet_entry_lock?.kind==='sale-deletion'&&customer.wallet_entry_lock.token===row._id;
 return {id:row._id,state:row.state==='completed'?(held?'release_pending':'completed'):row.state==='stopped'&&!held?'stopped':'review',
  customer:String(original.customerBefore.name||'').slice(0,200),sales,requestedAt:row.createdAt.toISOString(),
  completedAt:row.state==='completed'?row.result.completedAt.toISOString():null};
}
async function read(db,scope,id){
 if(typeof id!=='string'||!/^[a-f0-9]{24}$/.test(id))throw Object.assign(new Error('Invalid request'),{status:400});
 const row=await db.collection('sale_deletion_journals').findOne({_id:id,license:scope.license,branch_id:scope.branchId});
 if(!row)throw Object.assign(new Error('Not found'),{status:404});
 return describe(db,row);
}
async function list(db,scope,query={}){
 const bad=()=>{throw Object.assign(new Error('Invalid filters'),{status:400});};
 if(Object.keys(query).some(k=>!['q','page','date'].includes(k)))bad();
 const q=query.q??'',page=query.page??'1',day=query.date??'';
 if(typeof q!=='string'||q.length>128||typeof page!=='string'||!/^[1-9][0-9]{0,3}$/.test(page)||typeof day!=='string')bad();
 const match={license:scope.license,branch_id:scope.branchId};
 if(q.trim()){
  const escaped=q.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  match.$or=['_id','original.customerBefore.name','original.salesBefore.sales_id','original.salesBefore.invoice_number'].map(key=>({[key]:{$regex:escaped,$options:'i'}}));
 }
 if(day){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))bad();
  const utc=new Date(day+'T00:00:00.000Z');if(!Number.isFinite(+utc)||utc.toISOString().slice(0,10)!==day)bad();
  const start=new Date(+utc-4*3600000);match.createdAt={$gte:start,$lt:new Date(+start+86400000)};
 }
 const [result]=await db.collection('sale_deletion_journals').aggregate([{$match:match},{$sort:{createdAt:-1,_id:-1}},
  {$facet:{rows:[{$skip:(Number(page)-1)*20},{$limit:20}],count:[{$count:'total'}]}}],{maxTimeMS:5000}).toArray();
 return {rows:await Promise.all(result.rows.map(row=>describe(db,row))),total:result.count[0]?.total||0,page:Number(page),pageSize:20};
}
module.exports={read,describe,list};
