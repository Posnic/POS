'use strict';
const {checkPermission}=require('../utils/check-permission');
const express=require('express'),{ObjectId}=require('mongodb');
const {scoped}=require('../services/books-receipt-context');
function createRouter({protect}){
 if(typeof protect!=='function')throw Error('Wallet entry review requires authentication');
 const router=express.Router();router.use(protect);
 router.get('/:customer/:id',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
   const {user,tenant}=scoped(req);
   if(!checkPermission('customer','write',user)||!user._id||user.api_token===true||req.isScopedApiToken===true||String(user.usertype||user.role||'').toLowerCase()==='api')return res.status(403).json({type:'error',code:'access_denied'});
   if(!/^[a-f0-9]{24}$/.test(req.params.customer)||(req.params.id!=='context'&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(req.params.id)))return res.status(400).json({type:'error',code:'invalid_request'});
   const customer=await req.db.collection('customers').findOne({_id:new ObjectId(req.params.customer),license:tenant.licenseId,branch_id:tenant.branchId});
   if(!customer)return res.status(404).json({type:'error',code:'review_unavailable'});
   const serverInstance=require('../services/direct-wallet-instance').current(req.app);
   if(req.params.id==='context')return res.json({type:'success',data:{customerId:req.params.customer,serverInstance}});
   const history=customer.direct_wallet_entry_results;
   if(history!==undefined&&!Array.isArray(history))throw Error('Invalid history');
   const results=(history||[]).filter(row=>row?.id===req.params.id),lock=customer.wallet_entry_lock;
   if(results.length>1||(results.length&&lock?.id===req.params.id))throw Error('Conflicting states');
   const original=results[0]||(lock?.id===req.params.id?lock:null);
   if(original&&original.actorId!==String(user._id))return res.status(403).json({type:'error',code:'access_denied'});
   if(original&&(original.kind!=='direct-wallet-entry'||!['add','delete'].includes(original.operation)||!/^[a-f0-9]{64}$/.test(original.requestHash||'')))throw Error('Invalid original');
   if(results.length&&(!Number.isFinite(original.balance)||original.balance<0))throw Error('Invalid balance');
   res.json({type:'success',data:{serverInstance,id:req.params.id,customerId:req.params.customer,state:results.length?'saved':original?'review':'missing',operation:original?.operation||null,savedBalance:results.length?original.balance:null}});
  }catch(error){res.status(error.status===403?403:503).json({type:'error',code:'review_unavailable'});}
 });
 return router;
}
module.exports={createRouter};
