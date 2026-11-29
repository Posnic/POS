"use strict";
const {createHash}=require('node:crypto');
const {ObjectId,BSON}=require('mongodb');
const {isDeepStrictEqual}=require('node:util');
const quantity=require('../helpers/selling-units').stockQuantity;
function fail(){throw Object.assign(new Error('Original stock restoration needs review.'),{statusCode:409});}
// Internal only. The original customer reservation supplies the sale/line plan.
// Receipts share the existing installation-local stock receipt exclusion.
async function apply(db,admission,saleId,lineIndex,currentLine){
 const customer=await db.collection('customers').findOne({...admission.scope,wallet_entry_lock:admission.lock});
 const lock=customer?.wallet_entry_lock;
 if(lock?.kind!=='sale-deletion'||lock.version!==2||typeof lock.stockLogEnabled!=='boolean'||!Array.isArray(lock.salesBefore)||!Number.isInteger(lineIndex)||lineIndex<0)fail();
 const sale=lock.salesBefore.find(row=>String(row._id)===String(saleId)),line=sale?.items?.[lineIndex];
 if(!line||!isDeepStrictEqual(BSON.EJSON.serialize(line,{relaxed:false}),BSON.EJSON.serialize(currentLine,{relaxed:false})))fail();
 const raw=line.item_id||line.item||line.id;if(!ObjectId.isValid(String(raw)))fail();
 const itemId=new ObjectId(String(raw));
 const delta=quantity(line,line.item_quantity??line.quantity??0);
 if(!Number.isFinite(delta)||delta<=0)fail();
 const token=createHash('sha256').update(['sale-deletion',sale.license,sale.branch_id,lock.token,saleId,lineIndex].join(':')).digest('hex');
 const digest=createHash('sha256').update(JSON.stringify([String(itemId),delta])).digest('hex');
 const field='extension_stock_effects.'+token,items=db.collection('items');
 for(let attempt=0;attempt<8;attempt++){
  const item=await items.findOne({_id:itemId,license:sale.license});if(!item)fail();
  const prior=item.extension_stock_effects?.[token];
  if(prior){if(prior.digest!==digest||prior.kind!=='sale-deletion'||!Number.isFinite(prior.before)||!Number.isFinite(prior.after))fail();return prior;}
  if(![true,'true'].includes(item.track_inventory))fail();
  if(item.extension_stock_effects!=null&&(typeof item.extension_stock_effects!=='object'||Array.isArray(item.extension_stock_effects)))fail();
  if(Object.keys(item.extension_stock_effects||{}).length>=10000)fail();
  const before=Number(item.available_quantity||0),after=before+delta;
  if(!Number.isFinite(before)||!Number.isFinite(after))fail();
  const at=new Date();
  const log=lock.stockLogEnabled ? {
   operationId:token.slice(0,24),stocklog:true,branch_id:sale.branch_id,view_item_id:itemId,
   item_barcode_id:item.barcode_id||'',item_name:line.item_name||line.name||item.name||'',
   item_quantity:delta,process:'Delete Sale',reference:sale.sales_id||sale.invoice_number||String(saleId),
   opening_balance:before,closing_balance:after,count:String(delta),date:at,action:'Add',
   changed_by_userid:lock.actor?.id||null,changed_by:lock.actor?.name||'System'
  } : null;
  const receipt={kind:'sale-deletion',digest,applied:true,before,after,delta,log};
  const result=await items.updateOne({_id:itemId,$expr:{$eq:['$$ROOT',{$literal:item}]}},
   {$set:{available_quantity:after,updated_date:new Date(),[field]:receipt}});
  if(result.matchedCount)return receipt;
 }
 fail();
}
module.exports={apply};
