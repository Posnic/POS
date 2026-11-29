'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient,ObjectId}=require('mongodb'),express=require('express'),{JSDOM}=require('jsdom');
test('customer recovery uses real HTTP/controller writes through response loss and restart',async()=>{
 let mongo,client,server,dom,view;const calls=[];let dropAfter=false,dropBefore=false,canWrite=true;
 try{
  mongo=await MongoMemoryServer.create();client=await MongoClient.connect(mongo.getUri());const db=client.db('wallet-flow');
  const license=new ObjectId(),branch=new ObjectId(),customer={_id:new ObjectId(),license,branch_id:branch,name:'Trading',balance:0};await db.collection('customers').insertOne(customer);
  class Connection{constructor(){}async getCollection(name){return db.collection(name);}}
  const file=path.resolve(__dirname,'../src/controllers/customers.controller.js'),loaded=new Module(file),realRequire=Module.createRequire(file);loaded.filename=file;
  const permissionFile=path.resolve(__dirname,'../src/controllers/base.controller.js'),permissionModule=new Module(permissionFile),permissionRequire=Module.createRequire(permissionFile);permissionModule.filename=permissionFile;permissionModule.require=name=>name==='../services/base.service'?{}:permissionRequire(name);permissionModule._compile(fs.readFileSync(permissionFile,'utf8'),permissionFile);
  const replacements={'./base.controller':permissionModule.exports,'../models/base.model':Connection,'../services/customer.service':class {},'../models/branch.model':{}};
  loaded.require=name=>replacements[name]||realRequire(name);loaded._compile(fs.readFileSync(file,'utf8'),file);const controller=loaded.exports;
  async function start(port=0){
   const app=express();app.use(express.json());app.use((req,res,next)=>{calls.push(req.method+' '+req.path);req.db=db;req.user={_id:'cashier',name:'Cashier',branch_name:'Main',license,branch_id:branch,branch_access:[],access:{customer:{write:canWrite}}};req.tenantContext={licenseId:license,branchId:branch};next();});
   app.use('/wallet-entries',require('../src/routes/direct-wallet-review').createRouter({protect:(req,res,next)=>next()}));
   app.use((req,res,next)=>{if(['POST','DELETE'].includes(req.method)){if(dropBefore){dropBefore=false;req.socket.destroy();return;}if(dropAfter){dropAfter=false;res.json=function(){req.socket.destroy();return res;};}}next();});
   app.post('/customers/transaction',controller.transaction);app.delete('/customers/deleteTransaction',controller.deleteTransaction);
   server=await new Promise(resolve=>{const http=app.listen(port,'127.0.0.1',()=>resolve(http));});return 'http://127.0.0.1:'+server.address().port+'/';
  }
  let base=await start();dom=new JSDOM('<main></main>',{url:base});
  const scope={server:base,actorId:'cashier',branchId:String(branch),customerId:String(customer._id)},container=dom.window.document.querySelector('main');
  const options={container,scope,currentScope:()=>scope,storage:dom.window.localStorage,locks:{request:async(k,o,fn)=>fn()},uuid:()=>require('node:crypto').randomUUID(),request:async(method,url,body)=>{const result=await fetch(base+url,{method,headers:body?{'content-type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined});return result.json();}};
  const create=require('../../frontend/static/script/js/modules/js/direct-wallet-recovery');view=create(options);
  async function done(){container.querySelector('[data-action=done]').click();for(let i=0;i<100&&dom.window.localStorage.length;i++)await new Promise(r=>setTimeout(r,5));assert.equal(dom.window.localStorage.length,0);await new Promise(r=>setImmediate(r));}
  canWrite=false;const denied=await fetch(base+'customers/transaction',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:scope.customerId,amount:10})});assert.equal(denied.status,403);assert.equal(await db.collection('transaction').countDocuments(),0);canWrite=true;
  dropAfter=true;await view.submit('add',{id:scope.customerId,amount:'50',type:'in'});assert.equal(await db.collection('transaction').countDocuments(),1);assert.equal((await db.collection('customers').findOne({_id:customer._id})).balance,50);
  const requests=calls.length;view.close();view=create(options);view.reopen();assert.equal(calls.length,requests);
  await view.check();assert.match(container.textContent,/Original entry saved/);await done();
  const entry=await db.collection('transaction').findOne({customer_id:customer._id});dropAfter=true;await view.submit('delete',{id:String(entry._id),customer_id:scope.customerId});assert.equal(await db.collection('transaction').countDocuments(),0);await view.check();assert.match(container.textContent,/Original entry saved/);await done();
  dropBefore=true;await view.submit('add',{id:scope.customerId,amount:'75',type:'in'});assert.equal(await db.collection('transaction').countDocuments(),0);
  const port=server.address().port;await new Promise(resolve=>server.close(resolve));server=null;assert.equal(await start(port),base);
  view.close();view=create(options);view.reopen();await view.check();assert.match(container.textContent,/needs review/);assert.equal(container.querySelector('[data-action=retry]'),null);assert.equal(await db.collection('transaction').countDocuments(),0);
  assert.equal((await db.collection('customers').findOne({_id:customer._id})).balance,0);assert.equal(dom.window.localStorage.length,1);
 }finally{view?.close();dom?.window.close();if(server)await new Promise(resolve=>server.close(resolve));await client?.close();await mongo?.stop();}
});
