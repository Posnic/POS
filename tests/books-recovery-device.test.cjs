 'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
test('replacement keeps a protected held identity and exact claim after lost submission',async()=>{
 assert.match(path.basename(os.tmpdir()),/^books-owned-check-/);const root=fs.mkdtempSync(path.join(os.tmpdir(),'device-')),key=crypto.randomBytes(32),hash=v=>crypto.createHash('sha256').update(v).digest('hex');
 const safeStorage={isEncryptionAvailable:()=>true,encryptString(text){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,c.update(text),c.final(),c.getAuthTag()]);},decryptString(bytes){const c=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));c.setAuthTag(bytes.subarray(-16));return Buffer.concat([c.update(bytes.subarray(12,-16)),c.final()]).toString();}};
 const scope={databaseName:'shop',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)},invitation={workspaceId:'workspace',commandId:crypto.randomUUID(),secret:'pospair_'+crypto.randomBytes(32).toString('hex')};let lost=true;const bodies=[];
 const options={directory:path.join(root,'replacement'),safeStorage,origin:'https://books.example.invalid',sourceBundleHash:'c'.repeat(64),manifestHash:'d'.repeat(64),reviewHash:'e'.repeat(64),scopes:[scope],fetch:async(url,request)=>{bodies.push(request.body);if(lost)throw Error('Lost reply');const c=JSON.parse(request.body).proof.claim;return new Response(JSON.stringify({commandId:c.commandId,workspaceId:c.workspaceId,status:'claimed',createdAt:'2026-11-30T00:00:00.000Z',expiresAt:'2026-11-30T00:10:00.000Z',proposal:{claimId:c.claimId,installationId:c.installationId,licenseId:c.licenseId,branchId:c.branchId,claimHash:hash(JSON.stringify(c)),publicKeyHash:hash(Buffer.from(c.publicKey,'base64url'))}}));}};
 const make=()=>require('../src/books-recovery-device').create(options),input={scope,invitation,confirmed:true};assert.throws(()=>make().prepare({...input,confirmed:false}));assert.equal(fs.existsSync(options.directory),false);
 const selection=()=>require('../src/books-recovery-device').readSelection(options);assert.equal(selection(),null);
 const before=make().prepare(input);assert.deepEqual(make().prepare(input),before);assert.deepEqual(make().inspect(),before);const selected=selection();assert.equal(selected.state,'replacement_selection_saved');assert.equal(selected.workspaceId,invitation.workspaceId);assert.equal(selected.reviewHash,options.reviewHash);assert.ok(!JSON.stringify(selected).includes(invitation.secret));assert.throws(()=>require('../src/books-recovery-device').readSelection({...options,sourceBundleHash:'f'.repeat(64)}));assert.ok(!JSON.stringify(before).includes(invitation.secret));assert.equal(bodies.length,0);
 await assert.rejects(make().submit(),/Lost reply/);assert.deepEqual(make().inspect(),before);lost=false;const result=await make().submit();assert.equal(result.request.status,'awaiting_owner');assert.deepEqual(result.claim,before.claim);assert.equal(new Set(bodies).size,1);
 assert.throws(()=>make().prepare({...input,invitation:{...invitation,commandId:crypto.randomUUID()}}));assert.deepEqual(make().inspect(),result);

 // Reopen the previous single-device format as branch B of a larger case.
 const other={...scope,branchId:'f'.repeat(24)};
 const slots=()=>require('../src/books-recovery-slots').slots({...options,root,scopes:[other,scope]});
 const [a,b]=slots();
 assert.equal(b.directory,options.directory);
 assert.equal(b.intent,path.join(root,'approval-intent'));
 assert.equal(a.selection,null);
 assert.notEqual(a.intent,b.intent);
 const second=require('../src/books-recovery-device').create({...options,directory:a.directory,reviewHash:'1'.repeat(64),scopes:[other]});
 const added=second.prepare({scope:other,confirmed:true,invitation:{...invitation,commandId:crypto.randomUUID(),secret:'pospair_'+crypto.randomBytes(32).toString('hex')}});
 assert.notEqual(added.claim.device.publicKeyHash,result.claim.device.publicKeyHash);
 assert.deepEqual(slots().map(row=>row.selection.reviewHash),['1'.repeat(64),options.reviewHash]);
 assert.deepEqual(make().inspect(),result);
 assert.deepEqual(second.inspect(),added);
 fs.mkdirSync(a.intent);
 fs.renameSync(a.directory,path.join(root,'missing'));
 assert.throws(slots,/branch needs review/);
 fs.renameSync(path.join(root,'missing'),a.directory);
 assert.deepEqual(slots()[1],b);

 await second.submit();
 const claims=[added.claim,before.claim];
 const proposals=claims.map((claim,i)=>({origin:options.origin,binding:claim.binding,device:claim.device,
  request:{claimHash:claim.claimHash,recovery:{manifestHash:options.manifestHash,review:{reviewHash:slots()[i].selection.reviewHash}}}}));
 const directory=path.join(root,'new-profile'),pairingDirectory=path.join(directory,'books-pairing');
 fs.mkdirSync(directory);
 const activation={state:'activated',workspaceId:invitation.workspaceId,connectionIds:claims.map(c=>c.binding.connectionId)};
 const stage=()=>require('../src/books-recovery-profile').stage({directory:pairingDirectory,slots:slots(),proposals,activation,safeStorage,origin:options.origin});
 assert.equal(stage().branchCount,2);
 assert.throws(stage);
 const host=require('../src/books-pairing-host').create({directory,safeStorage,origin:options.origin});
 for(const [index,branch] of [other,scope].entries()){
  assert.equal(host.inspect(branch).identity.publicKeyHash,claims[index].device.publicKeyHash);
  assert.equal(host.inspect(branch).request.commandId,claims[index].binding.commandId);
  assert.equal(host.sourceConsent(branch).enabled,false);
  assert.equal(host.captureConsent(branch).enabled,false);
 }
 const backup=require('../src/books-connector-backup'),password=crypto.randomBytes(20).toString('hex');
 const archive=backup.seal({directory:pairingDirectory,safeStorage,isQuiescent:()=>true},password);
 // Measure KDF calls independently of CPU speed. Mutations, password
 // changes and work outside the current action must still be checked.
 const originalKdf=crypto.scryptSync,derived=[];
 crypto.scryptSync=(...args)=>{const key=originalKdf(...args);derived.push(key);return key;};
 try{
  const start=performance.now();
  for(let i=0;i<5;i++)backup.open(archive,password);
  const baseline=performance.now()-start;
  assert.equal(derived.length,5);
  const timed=performance.now();
  await backup.withinRecovery(async()=>{
   for(let i=0;i<5;i++){
    await Promise.resolve();
    const manifest=backup.open(Buffer.from(archive),password);
    assert.ok(manifest.files.length>0);manifest.files.length=0;
   }
   assert.equal(derived.length,6);
   console.log('Five archive reads (ms)',Math.round(baseline),Math.round(performance.now()-timed));
   const altered=Buffer.from(archive);altered[altered.length-1]^=1;
   assert.throws(()=>backup.open(altered,password));
   assert.throws(()=>backup.open(archive,password+'wrong'));
   await backup.withinRecovery(async()=>backup.open(archive,password));
   assert.equal(derived.length,8);
  });
  await assert.rejects(backup.withinRecovery(async()=>{backup.open(archive,password);throw Error('abort');}),/abort/);
  backup.open(archive,password);
  assert.equal(derived.length,10);
  assert.ok(derived.every(key=>key.every(byte=>byte===0)));
 }finally{crypto.scryptSync=originalKdf;}
 const restored={directory:path.join(root,'staged-backup'),safeStorage,origin:options.origin,scopes:[other,scope]};
 backup.stage(archive,password,restored);
 assert.equal(backup.inspectStaged(archive,password,restored).shops.length,2);

 const profiles=require('../src/books-recovery-profile').profiles({directory,safeStorage,origin:options.origin});
 fs.mkdirSync(path.join(directory,'books-recoveries'));
 const original=backup.open(archive,password);
 const publish={expected:pairingDirectory,activation:{...activation,requestHash:'d'.repeat(64)},slots:slots(),proposals,original,isQuiescent:()=>true};
 assert.throws(()=>profiles.publish({...publish,original:null}));
 assert.throws(()=>profiles.publish({...publish,isQuiescent:()=>false}));
 assert.equal(profiles.selected().directory,pairingDirectory);
 const switched=profiles.publish(publish);
 assert.notEqual(switched.directory,pairingDirectory);
 assert.throws(()=>profiles.publish(publish));
 assert.throws(()=>host.inspect(scope),/Restart POS/);
 assert.deepEqual(backup.snapshot({directory:pairingDirectory,safeStorage,isQuiescent:()=>true}),original);
 const reopened=require('../src/books-pairing-host').create({directory,safeStorage,origin:options.origin});
 for(const [index,branch] of [other,scope].entries()){
  assert.equal(reopened.inspect(branch).identity.publicKeyHash,claims[index].device.publicKeyHash);
  assert.equal(reopened.sourceConsent(branch).enabled,false);
  assert.equal(reopened.captureConsent(branch).enabled,false);
 }
 const link=path.join(directory,'books-recoveries','next-original.json');
 const record=fs.readFileSync(link);fs.writeFileSync(link,'partial');assert.throws(()=>reopened.inspect(scope));
 fs.writeFileSync(link,record);
 const pairing=path.join(options.directory,'books-pairing'),hold=path.join(pairing,'restore-hold.json');assert.ok(fs.existsSync(hold));const identity=path.join(pairing,'books-pairing-identity.json'),bytes=fs.readFileSync(identity);fs.unlinkSync(identity);assert.throws(()=>make().prepare(input));assert.equal(fs.existsSync(identity),false);fs.writeFileSync(identity,bytes);
 fs.writeFileSync(hold,'partial');assert.throws(()=>make().inspect());assert.throws(()=>selection());assert.throws(()=>make().prepare(input));assert.equal(fs.readFileSync(hold,'utf8'),'partial');
});
