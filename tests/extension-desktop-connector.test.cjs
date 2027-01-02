'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {declaration,stage,provision,prepare}=require('../src/extension-desktop-connector');
const dependency={name:'sample-shipping',version:'1.2.3',archive:'desktop/connector.zip',manifest:'desktop/connector.json'};
const input={cloud:{deviceToken:'test-only',deviceId:'device',gatewayUrl:'https://gateway.test'},identity:{tenantDb:'shop'},extensionId:'example.sample-shipping',packageDigest:'a'.repeat(64),branchId:'b'.repeat(24)};
const result={tenantDb:'shop',cloudDeviceId:'device',extensionId:input.extensionId,packageDigest:input.packageDigest,branchId:input.branchId};
test('dependency declaration cannot inject URLs, traversal or install hooks',()=>{
 assert.deepEqual(declaration(dependency),dependency);
 for(const extra of [{archive:'../file.zip'},{url:'https://bad.test'},{postInstall:'run'},{name:'../escape'}])assert.throws(()=>declaration({...dependency,...extra}));
});
test('provision uses existing authenticated device and verifies every scope',async()=>{
 const fetcher=async(url,options)=>{assert.equal(url.href,'https://gateway.test/v1/extension-desktop/setup');assert.equal(options.headers.authorization,'Bearer test-only');assert.equal(options.redirect,'error');return Response.json(result);};
 assert.deepEqual(await provision({...input,fetcher}),result);
 for(const key of ['tenantDb','cloudDeviceId','extensionId','packageDigest','branchId'])await assert.rejects(provision({...input,fetcher:async()=>Response.json({...result,[key]:'wrong'})}),/scope_mismatch/);
 await assert.rejects(provision({...input,fetcher:async()=>new Response('x'.repeat(32769))}),/setup_invalid/);
});
test('native connector requires independent trusted signature',()=>{
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'connector-stage-'));
 try{
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
 const manifest={kind:'connector:sample-shipping',version:'1.2.3',files:[{path:'src/index.js',sha256:'a'.repeat(64)}]};
 manifest.signature=crypto.sign(null,Buffer.from(`version=${manifest.version}\nkind=${manifest.kind}\nsrc/index.js:${'a'.repeat(64)}`),privateKey).toString('base64');
 const args={profile,dependency,archive:Buffer.from('504b03040000','hex'),manifest,publicKey};
 stage(args);assert.ok(fs.existsSync(path.join(profile,'connector-runtime/incoming/sample-shipping/1.2.3/manifest.json')));
 assert.throws(()=>stage({...args,manifest:{...manifest,signature:Buffer.alloc(64).toString('base64')}}),/signature_invalid/);
 }finally{fs.rmSync(profile,{recursive:true,force:true});}
});
test('missing consent prevents setup and network access',async()=>{
 const profile=fs.mkdtempSync(path.join(os.tmpdir(),'connector-consent-'));let calls=0;
 try{const outcomes=await prepare({profile,publicKey:'unused',descriptors:[{id:input.extensionId,packageDigest:input.packageDigest,desktopConnector:dependency,accessPolicy:{permissions:[]}}],db:{collection:()=>({find:()=>({toArray:async()=>[{enabled:true}]})})},fetcher:async()=>{calls++;throw Error('must not call');}});
 assert.equal(calls,0);assert.equal(outcomes[0].state,'setup-required');assert.ok(!fs.existsSync(path.join(profile,'extension-connectors.json')));
 }finally{fs.rmSync(profile,{recursive:true,force:true});}
});

test('malformed device credentials cannot reach the gateway', async () => {
  let calls = 0;
  await assert.rejects(provision({
    ...input, cloud: { ...input.cloud, deviceToken: 'invalid\r\nheader' },
    fetcher: async () => { calls++; },
  }), /Invalid device credentials/);
  assert.equal(calls, 0);
});
