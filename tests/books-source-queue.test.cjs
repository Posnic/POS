'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
test('protected source queue retains original bytes through loss, restart, duplicate delivery and corrupted evidence',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const root=fs.mkdtempSync(path.join(os.tmpdir(),'source-queue-')),directory=path.join(root,'queue'),key=crypto.randomBytes(32),hash=v=>crypto.createHash('sha256').update(v).digest('hex');
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(value){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,Buffer.concat([cipher.update(value),cipher.final()]),cipher.getAuthTag()]);},decryptString(value){const cipher=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));cipher.setAuthTag(value.subarray(-16));return Buffer.concat([cipher.update(value.subarray(12,-16)),cipher.final()]).toString();}};
 const identity=require('../src/books-pairing-identity').create({directory:root,safeStorage});identity.prepare();
 const origin='https://books.example.invalid',licenseId='a'.repeat(24),branchId='b'.repeat(24),connectionId='c'.repeat(64),workspaceId='workspace';let mode='lost';const calls=[];
 const create=()=>require('../src/books-source-queue').create({directory,safeStorage,identity,origin,licenseId,branchId,fetch:async(url,options)=>{
  assert.equal(url,origin+'/v1/pos-pairing/sources');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');calls.push(options.body);
  if(mode==='lost')throw Error('Lost reply');if(mode==='revoked')return new Response('',{status:403});
  const p=JSON.parse(options.body).payload,r=p.record;
  return new Response(JSON.stringify({commandId:mode==='wrong'?crypto.randomUUID():p.commandId,connectionId,workspaceId,revision:r.revision,sourceKey:hash(JSON.stringify([workspaceId,licenseId,r.sourceId.kind,r.sourceId.value,r.revision])),state:'received',receivedAt:'2026-11-29T10:00:00.000Z'}));
 }});
 const sourceId={kind:'string',value:'private-sale'},sourceJson=JSON.stringify({schema:'posnic.sale-source.v1',sourceId,values:{_id:sourceId.value,license:licenseId,branch_id:branchId,sales_id:'SALE-105'}}),record={sourceId,sourceJson,revision:hash(sourceJson)};
 let queue=create();assert.deepEqual(queue.list(),[]);const saved=queue.enqueue({connectionId,workspaceId,record});assert.equal(saved.state,'pending');assert.equal(saved.saleNumber,'SALE-105');assert.equal(calls.length,0);
 assert.deepEqual(queue.enqueue({connectionId,workspaceId,record}),saved);
 await assert.rejects(queue.deliver(saved.id));queue=create();assert.deepEqual(queue.list(),[saved]);assert.equal(calls.length,1);
 mode='wrong';await assert.rejects(queue.deliver(saved.id));assert.equal(queue.inspect(saved.id).state,'pending');
 mode='revoked';await assert.rejects(queue.deliver(saved.id));assert.equal(queue.inspect(saved.id).state,'pending');
 mode='valid';const results=await Promise.all([queue.deliver(saved.id),create().deliver(saved.id)]);assert.deepEqual(results[0],results[1]);assert.equal(new Set(calls).size,1);
 let count=calls.length;assert.deepEqual(await create().deliver(saved.id),results[0]);assert.equal(calls.length,count);assert.equal(create().list()[0].state,'received');
 for(const name of fs.readdirSync(directory))assert.ok(!fs.readFileSync(path.join(directory,name),'utf8').includes('private-sale'));
 assert.throws(()=>queue.enqueue({connectionId,workspaceId:'other',record}));
 const receipt=path.join(directory,saved.id+'.json.receipt'),bytes=fs.readFileSync(receipt);fs.writeFileSync(receipt,'invalid');await assert.rejects(queue.deliver(saved.id));assert.equal(calls.length,count);fs.writeFileSync(receipt,bytes);
 fs.writeFileSync(path.join(directory,saved.id+'.json'),'invalid');assert.throws(()=>create().list());await assert.rejects(queue.deliver(saved.id));assert.equal(calls.length,count);
});
