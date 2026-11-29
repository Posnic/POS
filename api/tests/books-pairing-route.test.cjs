'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),express=require('express'),{ObjectId}=require('mongodb');
test('pairing uses protected host capability and validated shop scope',async()=>{
 const app=express(),license=new ObjectId(),branch=new ObjectId(),calls=[];let denied=false,token=false,validated=true,foreign=false;
 app.locals.booksPairingHost={prepare(){throw Error('Untrusted capability');}};
 app.use('/books-pairing',require('../src/routes/books-pairing').createRouter({protect:(req,_res,next)=>{
  req.db={databaseName:'isolated-shop'};req.user={license,usertype:'admin',access:{branch:{write:!denied}},api_token:token,branch_access:[{branch_id:branch}]};
  req.tenantContext={licenseId:license,branchId:foreign?new ObjectId():branch,validated};next();
 }}));
 const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
 const base='http://127.0.0.1:'+server.address().port+'/books-pairing';
 const post=(action,body)=>fetch(base+'/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 try{
  assert.equal((await fetch(base)).status,503);
  const host=Object.fromEntries(['inspect','prepare','submit','check','retire'].map(action=>[action,async(scope,input)=>{calls.push({action,scope,input});return {status:'fixture'};}]));
  const runtime=require('../src/services/books-pairing-runtime');runtime.attach(app,host);assert.throws(()=>runtime.attach(app,host));
  assert.equal((await fetch(base)).status,200);
  const invitation={issuer:'https://pairing.example.invalid',commandId:'fixture'};
  assert.equal((await post('prepare',{confirmed:true,invitation,licenseId:'other'})).status,400);
  assert.equal((await post('prepare',{confirmed:false,invitation})).status,400);
  assert.equal((await post('prepare',{confirmed:true,invitation})).status,200);
  assert.deepEqual(calls.at(-1).scope,{databaseName:'isolated-shop',licenseId:license.toHexString(),branchId:branch.toHexString()});
  const commandId=require('node:crypto').randomUUID();
  assert.equal((await post('retire',{confirmed:true})).status,400);
  assert.equal((await post('retire',{confirmed:true,commandId})).status,200);assert.equal(calls.at(-1).input,commandId);
  const count=calls.length;
  denied=true;assert.equal((await post('retire',{confirmed:true,commandId})).status,403);assert.equal((await post('submit',{confirmed:true})).status,403);denied=false;
  token=true;assert.equal((await post('check',{confirmed:true})).status,403);token=false;
  validated=false;assert.equal((await fetch(base)).status,403);validated=true;
  foreign=true;assert.equal((await post('prepare',{confirmed:true,invitation})).status,403);
  assert.equal(calls.length,count);
 }finally{await new Promise(r=>server.close(r));}
});
