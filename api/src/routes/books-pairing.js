'use strict';
const express=require('express'),runtime=require('../services/books-pairing-runtime');
function createRouter({protect}){
 if(typeof protect!=='function')throw Error('Pairing requires normal authentication');
 const router=express.Router();router.use(protect);router.use(express.json({limit:'2kb',strict:true}));
 async function run(req,res,action){
  res.set('Cache-Control','no-store');
  try{
   let input;
   if(action==='prepare'){
    if(!req.body||Object.keys(req.body).sort().join(',')!=='confirmed,invitation'||req.body.confirmed!==true) return res.status(400).json({type:'error',code:'confirmation_required'});
    input=req.body.invitation;
   }else if(action==='retire'){
    if(!req.body||Object.keys(req.body).sort().join(',')!=='commandId,confirmed'||req.body.confirmed!==true||typeof req.body.commandId!=='string'||! /^[a-f0-9-]{36}$/.test(req.body.commandId))return res.status(400).json({type:'error',code:'confirmation_required'});
    input=req.body.commandId;
   }else if(action!=='inspect'&&(!req.body||Object.keys(req.body).join(',')!=='confirmed'||req.body.confirmed!==true))return res.status(400).json({type:'error',code:'confirmation_required'});
   const result=await runtime.invoke(req,action,input);res.json({type:'success',data:result});
  }catch(error){res.status(error.status===403?403:503).json({type:'error',code:error.status===403?'access_denied':'pairing_unavailable'});}
 }
 router.get('/',(req,res)=>run(req,res,'inspect'));
 for(const action of ['prepare','submit','check','retire'])router.post('/'+action,(req,res)=>run(req,res,action));
 return router;
}
module.exports={createRouter};
