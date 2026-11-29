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
module.exports={read,describe};
