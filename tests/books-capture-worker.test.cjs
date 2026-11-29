'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{create}=require('../src/books-capture-worker');
test('collection scheduler bounds retries, shares passes, drains stop and starts a fresh scanner on re-enable',async()=>{
 let count=0,passes=0,fail=true,release;const timers=new Map();let seq=0;
 const worker=create({setTimer:(fn,ms)=>{timers.set(++seq,{fn,ms});return seq;},clearTimer:id=>timers.delete(id),createCapture(){count++;let state='idle';return {status:()=>({state}),async runOnce(){passes++;if(release)await release.promise;state=fail?'needs_attention':'waiting';},async stop(){if(release)await release.promise;state='stopped';}};}});
 assert.equal(timers.size,0);worker.start();worker.start();assert.equal(count,1);assert.equal([...timers.values()][0].ms,60000);
 const first=worker.runOnce();assert.equal(worker.runOnce(),first);await first;assert.equal(passes,1);assert.equal([...timers.values()][0].ms,120000);
 for(let i=0;i<5;i++)await worker.runOnce();assert.equal([...timers.values()][0].ms,900000);fail=false;await worker.runOnce();assert.equal([...timers.values()][0].ms,60000);
 let finish;release={promise:new Promise(r=>finish=r)};const pass=worker.runOnce();await Promise.resolve();let stopped=false;const stop=worker.stop().then(()=>stopped=true);await Promise.resolve();assert.equal(stopped,false);assert.throws(()=>worker.start());finish();await Promise.all([pass,stop]);assert.equal(timers.size,0);release=null;worker.start();assert.equal(count,2);await worker.stop();assert.equal(timers.size,0);
});
test('host resumes collection without enabling sending and refuses enabling without a trusted reader',async()=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'capture-host-')),scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},safeStorage={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 const name=crypto.createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
 const change={commandId:crypto.randomUUID(),connectionId:'c'.repeat(64),enabled:true,expectedRevision:null};
 require('../src/books-source-consent').create({directory:path.join(directory,'books-pairing','shops',name),scope,safeStorage,purpose:'capture'}).apply(change);
 const options={directory,safeStorage,origin:'https://example.invalid',fetch:()=>{throw Error('Unexpected network');}};
 const absent=require('../src/books-pairing-host').create(options);await assert.rejects(absent.changeCaptureConsent(scope,change),/reader/);await absent.stopSourceDispatchers();
 const host=require('../src/books-pairing-host').create({...options,readSourcePage:()=>{throw Error('Unexpected scan');}});
 try{await host.startSourceDispatchers();assert.equal(host.sourceDispatcherStatus().workers.length,0);assert.equal(host.sourceCaptureStatus().workers.length,1);assert.equal(host.sourceCaptureStatus().workers[0].running,true);
  const disabled={...change,commandId:crypto.randomUUID(),enabled:false,expectedRevision:change.commandId};await host.changeCaptureConsent(scope,disabled);assert.equal(host.sourceCaptureStatus().workers[0].running,false);assert.equal(host.sourceConsent(scope).enabled,false);
 }finally{await host.stopSourceDispatchers();assert.equal(host.sourceCaptureStatus().closed,true);}
});
