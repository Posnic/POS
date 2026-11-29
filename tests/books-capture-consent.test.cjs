'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const store=require('../src/books-source-consent');
test('collection and transfer consent have independent histories and reject swapped protected records',()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'capture-consent-'));
 // Deterministic protection isolates format/purpose checks; native keystore is tested separately.
 const safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)};
 const options={directory,safeStorage,scope},capture=()=>store.create({...options,purpose:'capture'}),transfer=()=>store.create(options);
 const enable={commandId:randomUUID(),connectionId:'c'.repeat(64),enabled:true,expectedRevision:null};
 assert.equal(capture().current().enabled,false);transfer().apply(enable);assert.equal(capture().current().enabled,false);
 const collect={...enable,commandId:randomUUID()};capture().apply(collect);
 const stop={...collect,commandId:randomUUID(),enabled:false,expectedRevision:collect.commandId};capture().apply(stop);
 assert.equal(capture().apply(collect).current.enabled,false);assert.equal(transfer().current().enabled,true);
 assert.equal(store.discover({...options,purpose:'capture'}).saved.revision,stop.commandId);
 assert.equal(store.discover(options).saved.revision,enable.commandId);
 const captureFile=path.join(directory,'books-capture-consent.json'),transferFile=path.join(directory,'books-source-consent.json');
 const original=fs.readFileSync(captureFile),other=fs.readFileSync(transferFile);fs.writeFileSync(captureFile,other);
 assert.throws(()=>capture().current());assert.throws(()=>store.discover({...options,purpose:'capture'}));fs.writeFileSync(captureFile,original);fs.writeFileSync(transferFile,original);assert.throws(()=>transfer().current());fs.writeFileSync(transferFile,other);
 const staged=JSON.parse(safeStorage.decryptString(Buffer.from(original.toString(),'base64'))),next={...collect,commandId:randomUUID(),expectedRevision:stop.commandId};staged.history.push(next);
 fs.writeFileSync(captureFile+'.pending',safeStorage.encryptString(JSON.stringify(staged)).toString('base64'));
 assert.throws(()=>capture().current());assert.equal(transfer().current().enabled,true);assert.throws(()=>capture().apply(stop));capture().apply(next);assert.equal(capture().current().enabled,true);
 assert.throws(()=>store.create({...options,purpose:'anything'}));
});
