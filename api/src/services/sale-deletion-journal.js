"use strict";
function conflict(){throw Object.assign(new Error('Original deletion result could not be verified. Keep the customer reservation.'),{statusCode:409});}
async function prepare(db,scope,lock){
 const journals=db.collection('sale_deletion_journals');
 const key={_id:lock.token,license:scope.license,branch_id:scope.branch_id,customer_id:scope._id};
 await journals.insertOne({...key,version:1,original:lock,state:'prepared',createdAt:new Date()});
 return {
  async reserved(){
   const result=await journals.updateOne({...key,state:'prepared'},{$set:{state:'reserved'}});
   if(!result.matchedCount)conflict();
  },
  async finish({completed=false,started=false}={}){
   const state=completed?'completed':started?'review':'stopped';
   const result=await journals.updateOne({...key,state:{$in:['prepared','reserved','review']}},{$set:{state,
    ...(state==='completed'?{result:{saleIds:lock.salesBefore.map(row=>row._id),completedAt:new Date()}}:{})}});
   if(!result.matchedCount){const saved=await journals.findOne(key);if(saved?.state!==state)conflict();}
   return state;
  }
 };
}
module.exports={prepare};
