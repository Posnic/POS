'use strict';
// Internal orchestration only; public activation requires writer and installation acceptance.
function create({db,now}){
 const sale=require('./books-receipt-sale').create({db,now});
 const invoice=require('./books-receipt-invoice').create({db});
 const customer=require('./books-receipt-customer').create({db});
 const journal=require('./books-receipt-journal').create({db,now});
 const fail=message=>{throw Object.assign(new Error(message),{code:'books_receipt_conflict',status:409});};
 function checked(context){
  if(context?.licenseKind!==undefined){
   if(!['string','objectId'].includes(context.licenseKind))fail('Invalid license type');
   if(context.licenseKind==='objectId'&&typeof context.license==='string'&&!/^[a-f0-9]{24}$/.test(context.license))fail('Invalid native license');
   const actual=context.license?._bsontype==='ObjectId'?'objectId':typeof context.license==='string'?'string':null;
   if(actual!==context.licenseKind)fail('License type conflicts with authenticated identity');
  }
  return context;
 }
 async function recover(context,id,commandId){
  context=checked(context);
  const state=await journal.outcome(context,id,commandId);
  if(state.review.values.actor.id!==context.actorId)fail('Use the original payment actor');
  if(state.state==='projected')return sale.finalize(context,id,commandId);
  if(state.state==='stopped'){
   await customer.releaseStopped(context,id,commandId);await invoice.releaseStopped(context,id,commandId);await sale.releaseStopped(context,id,commandId);return state;
  }
  if(state.state!=='accepted')fail('Review and confirm the original receipt before accepting money');
  try{
   await sale.apply(context,id,commandId);await invoice.apply(context,id,commandId);await customer.apply(context,id,commandId);
   return await sale.finalize(context,id,commandId);
  }catch(error){
   // Another recovery may have completed the same immutable command meanwhile.
   const latest=await journal.outcome(context,id,commandId);
   if(latest.state==='projected')return sale.finalize(context,id,commandId);
   throw error;
  }
 }
 return {
  prepare:async(context,...args)=>sale.prepare(checked(context),...args),outcome:async(context,...args)=>journal.outcome(checked(context),...args),recover,
  async accept(context,id,commandId,reviewHash,confirmed){
   context=checked(context);
   const state=await journal.outcome(context,id,commandId);
   if(confirmed!==true||state.review.reviewHash!==reviewHash||state.review.values.actor.id!==context.actorId)fail('Confirm the original review as the original payment actor');
   if(state.state==='stopped')fail('The original receipt was stopped');
   if(state.state==='prepared'){
    try{await sale.reserve(context,id,commandId);await invoice.reserve(context,id,commandId);await customer.reserve(context,id,commandId);}
    catch(error){const latest=await journal.outcome(context,id,commandId);if(!['accepted','projected'].includes(latest.state))throw error;}
   }
   await sale.accept(context,id,commandId,reviewHash,confirmed);
   return recover(context,id,commandId);
  },
  async stop(context,id,commandId,reviewHash){
   context=checked(context);
   await journal.stop(context,id,commandId,reviewHash);
   return recover(context,id,commandId);
  }
 };
}
module.exports={create};
