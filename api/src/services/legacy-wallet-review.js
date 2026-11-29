'use strict';
const {BSON}=require('mongodb');
const {isDeepStrictEqual}=require('node:util');
const decimal=require('../utils/wallet-decimal');
const same=(a,b)=>isDeepStrictEqual(BSON.EJSON.serialize(a,{relaxed:false}),BSON.EJSON.serialize(b,{relaxed:false}));
const date=value=>value instanceof Date&&Number.isFinite(+value);
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function invalid(){throw Object.assign(Error('Saved wallet settlement cannot be verified.'),{status:503});}
async function describe(db,row){
 const original=row.original,customer=original?.customerBefore;
 if(row.version!==1||!uuid.test(row._id)||original?.version!==1||original.kind!=='legacy-wallet-settlement'||original.id!==row._id||
  !date(row.createdAt)||!same(row.createdAt,original.startedAt)||!['prepared','reserved','stopped','completed'].includes(row.state)||
  !customer||!same(customer._id,row.customer_id)||!same(customer.license,row.license)||!same(customer.branch_id,row.branch_id)||
  !Array.isArray(original.salesBefore)||!original.salesBefore.length||original.salesBefore.length>100)invalid();
 try{decimal.amount(customer.balance);}catch{invalid();}
 const sales=original.salesBefore.map(sale=>{
  if(!sale?._id||!same(sale.license,row.license)||!same(sale.branch_id,row.branch_id)||!same(sale.customer_id||sale.customer,row.customer_id))invalid();
  try{decimal.amount(sale.payment_pending);if(sale.payment_pending<=0)invalid();}catch{invalid();}
  return {id:String(sale._id),reference:String(sale.sales_id||sale.invoice_number||sale._id).slice(0,128),amount:sale.payment_pending};
 });
 if(new Set(sales.map(s=>s.id)).size!==sales.length)invalid();
 if(row.state==='completed'){
  if(!date(row.result?.completedAt)||+row.result.completedAt<+row.createdAt||!same(row.result.saleIds,original.salesBefore.map(s=>s._id)))invalid();
  try{decimal.amount(row.result.balance);}catch{invalid();}
 }
 // Execution history stays on its originating installation. Read current holds
 // only to distinguish saved completion from remaining release work; never write.
 const scope={license:row.license,branch_id:row.branch_id};
 const heldCustomer=await db.collection('customers').findOne({...scope,_id:row.customer_id,'wallet_entry_lock.kind':original.kind,'wallet_entry_lock.id':row._id},{projection:{_id:1}});
 const heldSale=await db.collection('sales').findOne({...scope,'wallet_entry_lock.kind':original.kind,'wallet_entry_lock.id':row._id},{projection:{_id:1}});
 const held=!!(heldCustomer||heldSale);
 return {id:row._id,state:row.state==='completed'?(held?'release_pending':'completed'):row.state==='stopped'&&!held?'stopped':'review',
  customer:String(customer.name||'').slice(0,200),sales,balanceBefore:customer.balance,
  savedBalance:row.state==='completed'?row.result.balance:null,requestedAt:row.createdAt.toISOString(),
  completedAt:row.state==='completed'?row.result.completedAt.toISOString():null};
}
async function read(db,scope,id){
 if(typeof id!=='string'||!uuid.test(id))throw Object.assign(Error('Invalid request'),{status:400});
 const row=await db.collection('legacy_wallet_settlement_journals').findOne({_id:id,license:scope.license,branch_id:scope.branchId});
 if(!row)throw Object.assign(Error('Not found'),{status:404});
 return describe(db,row);
}
async function list(db,scope,query={}){
 const bad=()=>{throw Object.assign(new Error('Invalid filters'),{status:400});};
 if(Object.keys(query).some(k=>!['q','page','date','customer'].includes(k)))bad();
 const q=query.q??'',page=query.page??'1',day=query.date??'';
 if(typeof q!=='string'||q.length>128||typeof page!=='string'||!/^[1-9][0-9]{0,3}$/.test(page)||typeof day!=='string')bad();
 if(typeof query.customer!=='string'||!/^[a-f0-9]{24}$/.test(query.customer))bad();
 const match={license:scope.license,branch_id:scope.branchId,customer_id:new (require('mongodb').ObjectId)(query.customer)};
 if(q.trim()){
  const escaped=q.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  match.$or=['_id','original.salesBefore.sales_id','original.salesBefore.invoice_number'].map(key=>({[key]:{$regex:escaped,$options:'i'}}));
 }
 if(day){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))bad();
  const utc=new Date(day+'T00:00:00.000Z');if(!Number.isFinite(+utc)||utc.toISOString().slice(0,10)!==day)bad();
  const start=new Date(+utc-4*3600000);match.createdAt={$gte:start,$lt:new Date(+start+86400000)};
 }
 const [result]=await db.collection('legacy_wallet_settlement_journals').aggregate([{$match:match},{$sort:{createdAt:-1,_id:-1}},
  {$facet:{rows:[{$skip:(Number(page)-1)*20},{$limit:20}],count:[{$count:'total'}]}}],{maxTimeMS:5000}).toArray();
 return {rows:await Promise.all(result.rows.map(row=>describe(db,row))),total:result.count[0]?.total||0,page:Number(page),pageSize:20};
}
module.exports={read,describe,list};
