'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
function fixture(){
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const root=fs.mkdtempSync(path.join(os.tmpdir(),'coverage-')),key=crypto.randomBytes(32);
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(text){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(text),c.final(),c.getAuthTag()]);},decryptString(bytes){const c=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));c.setAuthTag(bytes.subarray(-16));return Buffer.concat([c.update(bytes.subarray(12,-16)),c.final()]).toString();}};
 const context={sourceBundleHash:'a'.repeat(64),manifestHash:'b'.repeat(64),scopes:[{databaseName:'private-shop',licenseId:'c'.repeat(24),branchId:'d'.repeat(24)},{databaseName:'private-shop',licenseId:'c'.repeat(24),branchId:'e'.repeat(24)}]};
 let authorized=true;const options={directory:path.join(root,'decision'),safeStorage,readContext:async()=>context,authorize:async scopes=>{assert.equal(scopes.length,context.scopes.length);if(!authorized)throw Error('revoked');}};
 const make=()=>require('../src/books-recovery-coverage').create(options);
 return {root,context,options,make,revoke(){authorized=false;},input:review=>({commandId:crypto.randomUUID(),reviewHash:review.reviewHash,businessDataReviewed:true,offlineWorkReviewed:true,branchesReviewed:true})};
}
test('coverage requires all acknowledgements, survives restart and preserves the original command',async()=>{
 const f=fixture(),before=await f.make().review();assert.equal(before.scopes.length,2);assert.equal((await f.make().check()).state,'coverage_missing');assert.equal(fs.existsSync(f.options.directory),false);
 const input=f.input(before);for(const field of ['businessDataReviewed','offlineWorkReviewed','branchesReviewed'])await assert.rejects(f.make().save({...input,[field]:false}));assert.equal(fs.existsSync(f.options.directory),false);
 const saved=await f.make().save(input);assert.equal(saved.branchCount,2);assert.deepEqual(await f.make().check(),saved);assert.deepEqual(await f.make().save(input),saved);
 await assert.rejects(f.make().save({...input,commandId:crypto.randomUUID()}));const bytes=fs.readFileSync(path.join(f.options.directory,'coverage.json'));assert.ok(!bytes.includes(Buffer.from('private-shop')));assert.deepEqual(await f.make().check(),saved);
 f.context.scopes.reverse();assert.deepEqual(await f.make().check(),saved);f.revoke();await assert.rejects(f.make().check(),/revoked/);assert.deepEqual(fs.readFileSync(path.join(f.options.directory,'coverage.json')),bytes);
});
test('changed backup, reconciled evidence or branch set never inherits a saved review',async()=>{
 for(const field of ['sourceBundleHash','manifestHash','scopes']){
  const f=fixture(),input=f.input(await f.make().review());await f.make().save(input);
  if(field==='scopes')f.context.scopes.pop();else f.context[field]='f'.repeat(64);
  await assert.rejects(f.make().check());await assert.rejects(f.make().save(input));
 }
});
test('corrupt evidence and weak protection are refused without replacement',async()=>{
 const f=fixture();await f.make().save(f.input(await f.make().review()));const file=path.join(f.options.directory,'coverage.json');fs.writeFileSync(file,'partial');await assert.rejects(f.make().check());await assert.rejects(f.make().save(f.input({reviewHash:'a'.repeat(64)})));assert.equal(fs.readFileSync(file,'utf8'),'partial');
 f.options.safeStorage.getSelectedStorageBackend=()=> 'basic_text';await assert.rejects(f.make().review());
});
test('context changed during confirmation fails and cannot become a valid saved review',async()=>{
 const f=fixture(),input=f.input(await f.make().review());let reads=0;f.options.readContext=async()=>{if(++reads===2)f.context.manifestHash='f'.repeat(64);return f.context;};await assert.rejects(f.make().save(input));await assert.rejects(f.make().check());
});

test('interrupted directory creation is held rather than reported as a missing review',async()=>{
 const f=fixture();fs.mkdirSync(f.options.directory);await assert.rejects(f.make().check());await assert.rejects(f.make().review());assert.deepEqual(fs.readdirSync(f.options.directory),[]);
});
