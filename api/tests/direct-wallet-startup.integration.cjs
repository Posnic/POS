'use strict';
// Normal server and authentication, with an isolated seeded shop. No installed data.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {randomBytes,randomUUID}=require('node:crypto');
const {MongoMemoryServer}=require('mongodb-memory-server'),{MongoClient,ObjectId}=require('mongodb');
test('normal server login scopes wallet writes and original-result reads', {timeout:90000},async()=>{
 let mongo,client,child;let output='';
 const api=path.resolve(__dirname,'..');
 assert.equal(fs.existsSync(path.join(api,'.env')),false,'Refuse a checkout with real API configuration');
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/, 'Run through the owned-check-process cleanup wrapper');
 const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'wallet-startup-'));
 try{
  mongo=await MongoMemoryServer.create();const uri=mongo.getUri('wallet_startup');
  client=await MongoClient.connect(uri);const db=client.db('wallet_startup');
  const license=new ObjectId(),branch=new ObjectId(),actor=new ObjectId(),customer=new ObjectId();
  const password=randomBytes(24).toString('hex'),email='wallet-startup@example.invalid';
  await db.collection('branches').insertOne({_id:branch,license,branch_name:'Acceptance'});
  await db.collection('users').insertOne({_id:actor,email,password:await require('bcryptjs').hash(password,10),role:'admin',usertype:'admin',activate:true,license,default_branch_id:branch,branch_access:[{branch_id:branch}],access:{}});
  await db.collection('customers').insertOne({_id:customer,license,branch_id:branch,name:'Acceptance',balance:0});
  const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
  const env={};for(const key of ['PATH','Path','SystemRoot','WINDIR','TEMP','TMP','TMPDIR'])if(process.env[key])env[key]=process.env[key];
  Object.assign(env,{NODE_ENV:'test',HOST:'127.0.0.1',PORT:String(port),MONGODB_URI:uri,JWT_SECRET:randomBytes(32).toString('hex'),SESSION_SECRET:randomBytes(32).toString('hex'),ENCRYPTION_KEY:randomBytes(16).toString('hex'),ENCRYPTION_IV:randomBytes(8).toString('hex'),POSNIC_UPLOADS_DIR:path.join(scratch,'uploads'),FILE_UPLOAD_PATH:path.join(scratch,'uploads')});
  child=spawn(process.execPath,[path.join(api,'server.js')],{cwd:scratch,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output=(output+chunk).slice(-12000);});
  const base='http://127.0.0.1:'+port;
  let ready=false;for(let i=0;i<250;i++){
   assert.equal(child.exitCode,null,'Server exited: '+output.replaceAll(password,'[redacted]'));
   try{await fetch(base+'/auth/login',{signal:AbortSignal.timeout(500)});ready=true;break;}catch{}
   await new Promise(r=>setTimeout(r,100));
  }assert.ok(ready,'Server did not listen');
  const login=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});
  assert.equal(login.status,200);assert.equal((await login.json()).type,'success');
  const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');assert.match(cookie,/jwt=/);
  const endpoint='/wallet-entries/'+customer;
  assert.equal((await fetch(base+endpoint+'/context')).status,401);
  const context=await fetch(base+endpoint+'/context',{headers:{cookie,'x-branch-id':String(branch)}});assert.equal(context.status,200);
  const body=await context.json(),csrf=context.headers.get('x-csrf-token');
  const data=body.data||body;assert.ok(data.serverInstance);assert.ok(csrf);
  const original={id:String(customer),amount:'25',type:'in',requestId:randomUUID(),requestVersion:2,serverInstance:data.serverInstance};
  const headers={cookie,'content-type':'application/json','x-branch-id':String(branch)};
  assert.equal((await fetch(base+'/customers/transaction',{method:'POST',headers,body:JSON.stringify(original)})).status,403);
  headers['x-xsrf-token']=csrf;
  for(let i=0;i<2;i++){const saved=await fetch(base+'/customers/transaction',{method:'POST',headers,body:JSON.stringify(original)});assert.equal(saved.status,200,JSON.stringify(await saved.json()));}
  assert.equal(await db.collection('transaction').countDocuments(),1);
  assert.equal((await db.collection('customers').findOne({_id:customer})).balance,25);
  const review=await fetch(base+endpoint+'/'+original.requestId,{headers});assert.equal(review.status,200);const result=await review.json();assert.equal((result.data||result).state,'saved');
  const entry=await db.collection('transaction').findOne({customer_id:customer});assert.ok(entry);
  const removal={id:String(entry._id),customer_id:String(customer),requestId:randomUUID(),requestVersion:2,serverInstance:data.serverInstance};
  for(let i=0;i<2;i++){const removed=await fetch(base+'/customers/deleteTransaction',{method:'DELETE',headers,body:JSON.stringify(removal)});assert.equal(removed.status,200,JSON.stringify(await removed.json()));}
  assert.equal(await db.collection('transaction').countDocuments(),0);
  assert.equal((await db.collection('customers').findOne({_id:customer})).balance,0);
  assert.equal((await fetch(base+endpoint+'/context',{headers:{...headers,'x-branch-id':String(new ObjectId())}})).status,403);
  await db.collection('users').updateOne({_id:actor},{$set:{role:'staff',usertype:'staff',access:{customer:{read:true,write:false}}}});
  assert.equal((await fetch(base+endpoint+'/context',{headers})).status,403);
  assert.equal((await fetch(base+'/customers/transaction',{method:'POST',headers,body:JSON.stringify({...original,requestId:randomUUID()})})).status,403);
  assert.equal(await db.collection('transaction').countDocuments(),0);
 }finally{
  if(child&&child.exitCode===null){const closed=once(child,'close');child.kill();await closed;}
  await client?.close();await mongo?.stop();
  // The owning check runner removes this directory after all child processes exit.
 }
});
