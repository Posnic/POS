'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),express=require('express'),{ObjectId}=require('mongodb');
const runtime=require('../src/services/books-receipt-runtime');
for(const [moduleName,suffix] of [['customer-wallet-requests','wallet-request-context'],['customer-wallet-settlements','wallet-settlement-context']])test(moduleName+' requires explicit typed tenant scope',async()=>{
 const license=new ObjectId(),branch=new ObjectId(),customer=new ObjectId(),actor=new ObjectId(),app=express();let mode='valid',reads=0;
 const db={collection(){return new Proxy({},{get(){reads++;throw Error('No ledger access expected');}});}};
 runtime.attach(app,async()=>({version:1,requiresRestart:false,authority:'books-11111111-1111-4111-8111-111111111111'}));
 app.use(require('../src/routes/'+moduleName).createRouter({protect(req,res,next){
  req.db=db;req.user={_id:actor,license,branch_id:branch,branch_access:[{branch_id:branch}],access:{customer:{read:true,write:true}}};
  req.tenantContext={licenseId:license,branchId:branch};
  if(mode==='missing tenant')delete req.tenantContext;
  if(mode==='typed license')req.tenantContext.licenseId=String(license);
  if(mode==='typed branch')req.tenantContext.branchId=String(branch);
  if(mode==='missing branches')delete req.user.branch_access;
  if(mode==='legacy api')req.user.role='api';
  if(mode==='all branches')req.user.branch_access=[];
  next();
 }}));
 const server=await new Promise(resolve=>{const handle=app.listen(0,'127.0.0.1',()=>resolve(handle));});
 try{const url='http://127.0.0.1:'+server.address().port+'/'+customer+'/'+suffix;
  assert.equal((await fetch(url)).status,200);
  for(mode of ['missing tenant','typed license','typed branch','missing branches','legacy api'])assert.equal((await fetch(url)).status,403,mode);
  mode='all branches';assert.equal((await fetch(url)).status,200);assert.equal(reads,0);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
