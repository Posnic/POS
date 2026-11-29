'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{create}=require('../src/books-source-supervisor');
const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)};
test('supervisor resumes opt-in once, serializes disable/re-enable and drains on shutdown',async()=>{
 let enabled=true,created=0,running=false,stops=0,release;const worker={start(){running=true;},status(){return {running};},async stop(){stops++;running=false;if(release)await release.promise;}};
 const host=create({readConsent:()=>({enabled}),createWorker:()=>{created++;return worker;}});
 await host.reconcile(scope);assert.equal(created,0);await host.start([scope,scope]);assert.equal(created,1);assert.equal(running,true);
 let finish;release={promise:new Promise(r=>finish=r)};enabled=false;const disable=host.reconcile(scope);await new Promise(r=>setImmediate(r));assert.equal(running,false);enabled=true;const enable=host.reconcile(scope);assert.equal(created,1);finish();await Promise.all([disable,enable]);assert.equal(running,true);
 release=null;await host.stop();assert.equal(running,false);assert.equal(stops,2);await host.reconcile(scope);assert.equal(running,false);await assert.rejects(host.start([scope]));
});
test('disabled and unreadable consent never creates workers; corrupt active consent stops its worker',async()=>{
 let enabled=false,bad=false,running=false;const host=create({readConsent(){if(bad)throw Error();return {enabled};},createWorker:()=>({start(){running=true;},stop(){running=false;},status:()=>({running})})});
 await host.start([scope]);assert.equal(host.status().workers.length,0);bad=true;await assert.rejects(host.reconcile(scope));assert.equal(running,false);bad=false;enabled=true;await host.reconcile(scope);assert.equal(running,true);bad=true;await assert.rejects(host.reconcile(scope));assert.equal(running,false);await host.stop();
});
test('host discovers only enabled consent in its bound directory and retains corrupt evidence',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'host-discovery-')),safeStorage={isEncryptionAvailable:()=>true,encryptString:value=>Buffer.from(value),decryptString:bytes=>bytes.toString()};
 const shops=path.join(directory,'books-pairing','shops'),name=crypto.createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
 const consent=require('../src/books-source-consent').create({directory:path.join(shops,name),safeStorage,scope});consent.apply({commandId:crypto.randomUUID(),connectionId:'c'.repeat(64),enabled:true,expectedRevision:null});
 const corrupt=path.join(shops,'d'.repeat(64));fs.mkdirSync(corrupt);fs.writeFileSync(path.join(corrupt,'books-source-consent.json'),'broken');
 const mismatch=path.join(shops,'e'.repeat(64));fs.mkdirSync(mismatch);fs.copyFileSync(path.join(shops,name,'books-source-consent.json'),path.join(mismatch,'books-source-consent.json'));
 const host=require('../src/books-pairing-host').create({directory,safeStorage,origin:'https://example.invalid',fetch:()=>{throw Error('Unexpected transfer');}});
 try{const resumed=await host.startSourceDispatchers();assert.equal(resumed.held.length,2);assert.equal(host.sourceDispatcherStatus().workers.length,1);assert.equal(host.sourceDispatcherStatus().workers[0].running,true);assert.equal(fs.readFileSync(path.join(corrupt,'books-source-consent.json'),'utf8'),'broken');await host.startSourceDispatchers();assert.equal(host.sourceDispatcherStatus().workers.length,1);}finally{await host.stopSourceDispatchers();}
});
