'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('desktop evidence export fences selection, cancellation and authorization before creating files',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const directory=fs.mkdtempSync(path.join(os.tmpdir(),'export-host-'));
 let select,checked=0;const host=require('../src/books-pairing-host').create({directory,origin:'https://books.example.invalid',safeStorage:{isEncryptionAvailable:()=>true},chooseSavedEvidenceFile:()=>new Promise(resolve=>{select=resolve;}),chooseEvidenceFile:()=>new Promise(resolve=>{select=resolve;})});
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},input={passphrase:'test-password-only'};
 const cancelled=host.exportSourceEvidence(scope,input,async()=>checked++);
 await assert.rejects(host.exportSourceEvidence(scope,input,async()=>checked++));select(null);assert.deepEqual(await cancelled,{state:'cancelled'});assert.equal(checked,0);
 const file=path.join(directory,'evidence.posbooks');const denied=host.exportSourceEvidence(scope,input,async()=>{throw Error('revoked');});select(file);await assert.rejects(denied);assert.equal(fs.existsSync(file),false);
 const saved=host.exportSourceEvidence(scope,input,async()=>checked++);select(file);const result=await saved;assert.equal(result.state,'verified');assert.equal(result.originals,0);assert.equal(checked,1);assert.ok(fs.statSync(file).size>0);
 const read=host.checkSourceEvidence(scope,input,async()=>checked++);select(file);assert.deepEqual(await read,result);
 const refused=host.checkSourceEvidence(scope,input,async()=>{throw Error('revoked');});select(file);await assert.rejects(refused);
 const original=fs.readFileSync(file);const repeat=host.exportSourceEvidence(scope,input,async()=>checked++);select(file);await assert.rejects(repeat,{code:'EEXIST'});assert.deepEqual(fs.readFileSync(file),original);
});
