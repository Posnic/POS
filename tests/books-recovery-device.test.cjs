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
 const pairing=path.join(options.directory,'books-pairing'),hold=path.join(pairing,'restore-hold.json');assert.ok(fs.existsSync(hold));const identity=path.join(pairing,'books-pairing-identity.json'),bytes=fs.readFileSync(identity);fs.unlinkSync(identity);assert.throws(()=>make().prepare(input));assert.equal(fs.existsSync(identity),false);fs.writeFileSync(identity,bytes);
 fs.writeFileSync(hold,'partial');assert.throws(()=>make().inspect());assert.throws(()=>selection());assert.throws(()=>make().prepare(input));assert.equal(fs.readFileSync(hold,'utf8'),'partial');
});
