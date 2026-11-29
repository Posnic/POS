'use strict';
const express=require('express');
const runtime=require('../services/books-receipt-runtime');
const settings=require('../services/books-connector-settings');
function createRouter({protect}){
 if(typeof protect!=='function')throw Error('Installation setup requires authentication');
 const router=express.Router();router.use(protect);router.use(express.json({limit:'1kb'}));
 async function handle(req,res,prepare){
  res.set('Cache-Control','no-store');
  try{
   await settings.context(req);
   if(prepare&&(req.body?.confirmed!==true||Object.keys(req.body).some(key=>key!=='confirmed')))
    return res.status(400).json({type:'error',code:'confirmation_required'});
   const result=await (prepare?runtime.prepare(req.app):runtime.setupStatus(req.app));
   return res.json({type:'success',data:result});
  }catch(error){
   const code=error.code==='books_authority_restart_required'?'restart_required':
    error.status===403?'access_denied':'identity_unavailable';
   return res.status(error.status===403?403:503).json({type:'error',code});
  }
 }
 router.get('/',(req,res)=>handle(req,res,false));
 router.post('/',(req,res)=>handle(req,res,true));
 return router;
}
module.exports={createRouter};
