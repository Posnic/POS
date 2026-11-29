"use strict";
const express=require('express');
const {scoped}=require('../services/books-receipt-context');
const BaseController=require('../controllers/base.controller');
const review=require('../services/sale-deletion-review');
function createRouter({protect}){
 if(typeof protect!=='function')throw Error('Deletion review requires authentication');
 const router=express.Router(),permissions=new BaseController();router.use(protect);
 router.get('/:id',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
   const {user,tenant}=scoped(req);
   if(String(user.usertype||user.role||'').toLowerCase()==='api'||user.api_token===true||req.isScopedApiToken===true||!permissions.checkPermission('sales','delete',user))
    return res.status(403).json({type:'error',code:'access_denied'});
   const data=await review.read(req.db,{license:tenant.licenseId,branchId:tenant.branchId},req.params.id);
   res.json({type:'success',data});
  }catch(error){const status=[400,403,404].includes(error.status)?error.status:503;res.status(status).json({type:'error',code:status===403?'access_denied':'review_unavailable'});}
 });
 return router;
}
module.exports={createRouter};
