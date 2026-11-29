'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
test('protected opt-in binds scope and preserves disable across historical enable retries',()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const directory=fs.mkdtempSync(path.join(os.tmpdir(),'consent-')),key=crypto.randomBytes(32);
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(value){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([c.update(value),c.final()]);return Buffer.concat([iv,c.getAuthTag(),bytes]);},decryptString(bytes){const d=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(12,28));return Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString();}};
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},create=(override={})=>require('../src/books-source-consent').create({directory,safeStorage,scope,...override});
 const enabled={commandId:crypto.randomUUID(),connectionId:'c'.repeat(64),enabled:true,expectedRevision:null};assert.equal(create().current().enabled,false);
 const first=create().apply(enabled);assert.equal(first.current.enabled,true);assert.deepEqual(create().apply({...enabled}),first);
 assert.throws(()=>create().apply({...enabled,enabled:false}));
 const disabled={commandId:crypto.randomUUID(),connectionId:enabled.connectionId,enabled:false,expectedRevision:enabled.commandId};create().apply(disabled);assert.equal(create().current().enabled,false);
 const retried=create().apply(enabled);assert.equal(retried.original.enabled,true);assert.equal(retried.current.enabled,false);
 assert.throws(()=>create().apply({...enabled,commandId:crypto.randomUUID()}));assert.throws(()=>create({scope:{...scope,branchId:'d'.repeat(24)}}).current());
 const file=path.join(directory,'books-source-consent.json');assert.ok(!fs.readFileSync(file,'utf8').includes('shop'));
 // Simulate a complete staged next revision left before atomic replacement.
 const next={commandId:crypto.randomUUID(),connectionId:'e'.repeat(64),enabled:true,expectedRevision:disabled.commandId};const saved=JSON.parse(safeStorage.decryptString(Buffer.from(fs.readFileSync(file,'utf8'),'base64')));
 saved.history.push(next);fs.writeFileSync(file+'.pending',safeStorage.encryptString(JSON.stringify(saved)).toString('base64'));
 const pendingBytes=fs.readFileSync(file+'.pending');
 assert.throws(()=>create().inspectRecovery([]));assert.throws(()=>create().inspectRecovery([next.connectionId]));
 assert.deepEqual(create().inspectRecovery([enabled.connectionId,next.connectionId]),create().inspectRecovery());
 const recovery=create().inspectRecovery();assert.equal(recovery.current.enabled,false);assert.equal(recovery.pending.enabled,true);assert.equal(recovery.pending.revision,next.commandId);assert.deepEqual(fs.readFileSync(file+'.pending'),pendingBytes);
 const conflicting=structuredClone(saved);conflicting.history[0].enabled=false;fs.writeFileSync(file+'.pending',safeStorage.encryptString(JSON.stringify(conflicting)).toString('base64'));assert.throws(()=>create().inspectRecovery());fs.writeFileSync(file+'.pending',pendingBytes);
 assert.throws(()=>create().current());assert.throws(()=>create().apply(disabled));assert.equal(create().apply(next).current.connectionId,next.connectionId);assert.equal(fs.existsSync(file+'.pending'),false);
 fs.writeFileSync(file+'.pending','partial');assert.throws(()=>create().inspectRecovery());assert.throws(()=>create().current());assert.throws(()=>create().apply(next));assert.equal(fs.readFileSync(file+'.pending','utf8'),'partial');
});
