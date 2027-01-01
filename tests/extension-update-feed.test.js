'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const feed = require('../src/extension-update-feed');
const {getExtensionUpdateHold} = require('../src/extension-update-policy');
const keys = crypto.generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({type:'spki',format:'pem'});
function sign(data) { const payload = JSON.stringify(data); return {payload, signature:crypto.sign(null,Buffer.from(payload),keys.privateKey).toString('base64')}; }
function data() { return {schemaVersion:1, expiresAt:new Date(Date.now()+86400000).toISOString(), extensions:[{id:'example.test',version:'2.0.0',url:'https://updates.example.test/package.zip',sha256:'a'.repeat(64),posnicVersions:'>=1.9.4'}],appReleases:[{version:'1.9.5',extensions:[{id:'example.test',versions:'>=1.0.0 <3'}]}]}; }
test('signed catalogue rejects tampering, expiry, invalid URLs and incompatible metadata',()=>{
  const envelope=sign(data()); assert.equal(feed.verify(envelope,publicKey).extensions.length,1);
  assert.throws(()=>feed.verify({...envelope,payload:envelope.payload.replace('2.0.0','3.0.0')},publicKey),/signature/);
  const expired=data();expired.expiresAt='2000-01-01';assert.throws(()=>feed.verify(sign(expired),publicKey),/expired/);
  const bad=data();bad.extensions[0].url='http://updates.example.test/p.zip';assert.throws(()=>feed.verify(sign(bad),publicKey),/URL/);
  bad.extensions[0].url='https://updates.example.test/p.zip';bad.extensions[0].posnicVersions='nonsense';assert.throws(()=>feed.verify(sign(bad),publicKey),/Invalid/);
});
test('download is bounded, requires HTTPS, refuses redirects and reports server errors',async()=>{
  let options;
  const bytes=await feed.download('https://example.test/feed',20,async(_url,opts)=>{options=opts;return new Response('test');});
  assert.equal(bytes.toString(),'test');assert.equal(options.redirect,'error');
  await assert.rejects(feed.download('http://example.test',20),/URL/);
  await assert.rejects(feed.download('https://example.test',2,async()=>new Response('oversize')),/limit/);
  await assert.rejects(feed.download('https://example.test',20,async()=>new Response('',{status:503})),/unavailable/);
});
test('verified exact desktop version permits updates, changed extensions and queued updates block install',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'posnic-update-proof-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'example.test'));
  fs.writeFileSync(path.join(root,'example.test','current'),'1.0.0');
  const original = sign(data());
  feed.cache(root,{catalogues:[{...original,extra:'discard'}]},publicKey);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'.update-catalogue.json'),'utf8')),{catalogues:[original]});
  feed.cache(root,{...original,extra:'discard'},publicKey);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'.update-catalogue.json'),'utf8')),original);
  assert.throws(()=>feed.cache(root,{...original,payload:'{}'},publicKey),/signature/);
  assert.throws(()=>feed.cache(root,{catalogues:[{catalogues:[]}]},publicKey),/signature/);
  const oversized=sign({...data(),notes:'x'.repeat(310000)});
  assert.throws(()=>feed.cache(root,{catalogues:[oversized,oversized]},publicKey),/cache limit/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'.update-catalogue.json'),'utf8')),original);
  assert.equal(getExtensionUpdateHold(root,'1.9.5',publicKey),null);
  assert.match(getExtensionUpdateHold(root,'1.9.6',publicKey),/not published/);
  fs.writeFileSync(path.join(root,'example.test','current'),'3.0.0');
  assert.match(getExtensionUpdateHold(root,'1.9.5',publicKey),/Update example.test/);
  fs.writeFileSync(path.join(root,'.activation-request.json'),'{}');
  assert.match(getExtensionUpdateHold(root,'1.9.5',publicKey),/queued/);
});

test('private catalogues merge signed releases but reject substitution and duplicate identities',()=>{
  const first=data(), second=data(); second.extensions[0].id='example.second';second.appReleases[0].extensions[0].id='example.second';
  const combined=feed.verify({catalogues:[sign(first),sign(second)]},publicKey);
  assert.equal(combined.extensions.length,2);assert.equal(combined.appReleases[0].extensions.length,2);
  assert.throws(()=>feed.verify({catalogues:[sign(first),sign(first)]},publicKey),/Duplicate/);
  assert.throws(()=>feed.verify({catalogues:[{catalogues:[]}]},publicKey),/Nested/);
  second.appReleases[0].extensions[0].id='example.test';
  assert.throws(()=>feed.verify({catalogues:[sign(second)]},publicKey),/compatibility/);
});
test('device token is sent only to the authenticated gateway release route; redirects cannot leak it',async()=>{
  const authorization={url:'https://cloud.example.test/v1/extension-releases/catalogue',token:'test-device-token'};
  let called=0;
  const fetcher=async(url,options)=>{called++;assert.equal(options.headers.authorization,'Bearer test-device-token');assert.equal(options.redirect,'error');return new Response('test');};
  await feed.download(authorization.url,20,fetcher,authorization);
  await assert.rejects(feed.download('https://evil.example.test/v1/extension-releases/a',20,fetcher,authorization),/authorized/);
  await assert.rejects(feed.download('https://cloud.example.test/other',20,fetcher,authorization),/authorized/);
  await assert.rejects(feed.download(authorization.url,20,fetcher,{...authorization,token:{}}),/credentials/);
  const prefix = 'https://cloud.example.test/v1/extension-releases/';
  const bundle = 'example.test/' + 'a'.repeat(64) + '/bundle';
  for (const suffix of ['other','catalogue?shop=other','example.test/short/bundle',bundle+'/extra',bundle+'?redirect=1'])
    await assert.rejects(feed.download(prefix+suffix,20,fetcher,authorization),/authorized/);
  await feed.download(prefix+bundle,20,fetcher,authorization);
  const recovery = prefix + bundle.replace('/bundle','/recovery');
  await feed.download(recovery,20,fetcher,authorization);
  for (const invalid of [recovery+'?shop=other',recovery+'/extra',recovery.replace('cloud.', 'other.')])
    await assert.rejects(feed.download(invalid,20,fetcher,authorization),/authorized/);
  assert.equal(called,3);
});
test('private source follows the selected shop profile and does not fall back on bad credentials',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'posnic-private-feed-'));
  const original=process.env.POSNIC_EXTENSIONS_PUBLIC_KEY;
  process.env.POSNIC_EXTENSIONS_PUBLIC_KEY=publicKey;
  t.after(()=>{fs.rmSync(root,{recursive:true,force:true});if(original===undefined)delete process.env.POSNIC_EXTENSIONS_PUBLIC_KEY;else process.env.POSNIC_EXTENSIONS_PUBLIC_KEY=original;});
  const file=path.join(root,'posnic-cloud.json');
  fs.writeFileSync(file,JSON.stringify({gatewayUrl:'https://cloud.example.test',deviceId:'one',deviceToken:'one-token'}));
  assert.equal(feed.configuration(file).authorization.token,'one-token');
  fs.writeFileSync(file,JSON.stringify({gatewayUrl:'https://cloud.example.test',deviceId:'two',deviceToken:'two-token'}));
  assert.equal(feed.configuration(file).authorization.token,'two-token');
  fs.writeFileSync(file,'{}');assert.throws(()=>feed.configuration(file),/Reconnect/);
});
