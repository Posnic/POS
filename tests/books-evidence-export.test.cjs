'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('desktop evidence export fences selection, cancellation and authorization before creating files',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const directory=fs.mkdtempSync(path.join(os.tmpdir(),'export-host-'));
 const crypto=require('node:crypto'),key=crypto.randomBytes(32),safeStorage={isEncryptionAvailable:()=>true,encryptString(value){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(value),c.final(),c.getAuthTag()]);},decryptString(value){const c=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));c.setAuthTag(value.subarray(-16));return Buffer.concat([c.update(value.subarray(12,-16)),c.final()]).toString();}};
 let select,checked=0;const host=require('../src/books-pairing-host').create({directory,origin:'https://books.example.invalid',safeStorage,chooseSavedEvidenceFile:()=>new Promise(resolve=>{select=resolve;}),chooseEvidenceFile:()=>new Promise(resolve=>{select=resolve;})});
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},input={passphrase:'test-password-only'};
 const cancelled=host.exportSourceEvidence(scope,input,async()=>checked++);
 await assert.rejects(host.exportSourceEvidence(scope,input,async()=>checked++));select(null);assert.deepEqual(await cancelled,{state:'cancelled'});assert.equal(checked,0);
 const file=path.join(directory,'evidence.posbooks');const denied=host.exportSourceEvidence(scope,input,async()=>{throw Error('revoked');});select(file);await assert.rejects(denied);assert.equal(fs.existsSync(file),false);
 const saved=host.exportSourceEvidence(scope,input,async()=>checked++);select(file);const result=await saved;assert.equal(result.state,'verified');assert.equal(result.originals,0);assert.equal(checked,1);assert.ok(fs.statSync(file).size>0);
 const read=host.checkSourceEvidence(scope,input,async()=>checked++);select(file);assert.deepEqual(await read,result);
 const refused=host.checkSourceEvidence(scope,input,async()=>{throw Error('revoked');});select(file);await assert.rejects(refused);
 const reviewPending=host.reviewSourceRetention(scope,input,async()=>checked++);select(file);const review=await reviewPending;assert.equal(review.state,'reviewed');assert.deepEqual(review.eligible,[]);
 const applyPending=host.applySourceRetention(scope,{...input,archiveHash:review.archiveHash,reviewHash:review.reviewHash},async()=>checked++);
 await new Promise(resolve=>setImmediate(resolve));select(file);assert.equal((await applyPending).state,'retained');
 const deniedApply=host.applySourceRetention(scope,{...input,archiveHash:review.archiveHash,reviewHash:review.reviewHash},async()=>{throw Error('revoked');});await new Promise(resolve=>setImmediate(resolve));select(file);await assert.rejects(deniedApply);
 const shop=crypto.createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
 for(const purpose of ['transfer','capture']){
  const store=require('../src/books-source-consent').create({directory:path.join(directory,'books-pairing','shops',shop),safeStorage,scope,purpose});
  const commandId=crypto.randomUUID();store.apply({commandId,connectionId:'c'.repeat(64),enabled:true,expectedRevision:null});
  await assert.rejects(host.applySourceRetention(scope,{...input,archiveHash:review.archiveHash,reviewHash:review.reviewHash},async()=>{}),/Stop collection/);
  store.apply({commandId:crypto.randomUUID(),connectionId:'c'.repeat(64),enabled:false,expectedRevision:commandId});
 }
 const original=fs.readFileSync(file);const repeat=host.exportSourceEvidence(scope,input,async()=>checked++);select(file);await assert.rejects(repeat,{code:'EEXIST'});assert.deepEqual(fs.readFileSync(file),original);
});
