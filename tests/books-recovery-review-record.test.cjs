 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
test('review evidence survives reopening and refuses changed, corrupt or unmatched copies',()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const root=fs.mkdtempSync(path.join(os.tmpdir(),'reviews-')),key=crypto.randomBytes(32);
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(text){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(text),c.final(),c.getAuthTag()]);},decryptString(bytes){const c=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));c.setAuthTag(bytes.subarray(-16));return Buffer.concat([c.update(bytes.subarray(12,-16)),c.final()]).toString();}};
 const body={version:'posnic.books-recovery-review/1',state:'reviewed_held',workspaceId:'private-workspace',connections:[{commandId:crypto.randomUUID()}]},review={...body,reviewHash:crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')};
 const comparison={state:'reconciled_comparison_held',matched:true,sourceBundleHash:'a'.repeat(64),manifestHash:'b'.repeat(64),serverReviews:[review]},options={directory:path.join(root,'records'),safeStorage},make=()=>require('../src/books-recovery-review-record').create(options),input={sourceBundleHash:comparison.sourceBundleHash,manifestHash:comparison.manifestHash,workspaceId:body.workspaceId,reviewHash:review.reviewHash};
 assert.throws(()=>make().save({...comparison,matched:false}));assert.equal(fs.existsSync(options.directory),false);make().save(comparison);
 const scope={licenseId:'a'.repeat(24),branchId:'b'.repeat(24)};
 const slots=[{scope,shop:'shop-b',selection:null},{scope:{...scope,branchId:'c'.repeat(24)},shop:'shop-c',selection:{}}];
 function addReview(){
  const item={...body,connections:[{...scope,commandId:crypto.randomUUID()}]};
  const signed={...item,reviewHash:crypto.createHash('sha256').update(JSON.stringify(item)).digest('hex')};
  make().save({...comparison,serverReviews:[signed]});
  return signed;
 }
 const sibling=addReview();
 assert.deepEqual(make().remaining({...input,slots}).map(row=>[row.shop,row.review]),[['shop-b',sibling]]);
 assert.deepEqual(make().remaining({...input,slots,manifestHash:'e'.repeat(64)}),[]);
 assert.deepEqual(make().remaining({...input,slots:slots.map(row=>({...row,selection:{}}))}),[]);
 addReview();
 assert.deepEqual(make().remaining({...input,slots}),[]);
 const file=path.join(options.directory,review.reviewHash+'.json'),bytes=fs.readFileSync(file);assert.ok(!bytes.includes(Buffer.from(body.workspaceId)));assert.deepEqual(make().read(input),review);make().save(comparison);assert.deepEqual(fs.readFileSync(file),bytes);
 for(const field of ['sourceBundleHash','manifestHash','workspaceId','reviewHash'])assert.throws(()=>make().read({...input,[field]:'c'.repeat(64)}));
 assert.throws(()=>make().save({...comparison,manifestHash:'c'.repeat(64)}));assert.deepEqual(fs.readFileSync(file),bytes);
 fs.writeFileSync(file,'partial');assert.throws(()=>make().read(input));assert.throws(()=>make().save(comparison));assert.equal(fs.readFileSync(file,'utf8'),'partial');
 assert.throws(()=>make().save({...comparison,serverReviews:[{...review,connections:[]}]}));
});
