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
  feed.cache(root,sign(data()));
  assert.equal(getExtensionUpdateHold(root,'1.9.5',publicKey),null);
  assert.match(getExtensionUpdateHold(root,'1.9.6',publicKey),/not published/);
  fs.writeFileSync(path.join(root,'example.test','current'),'3.0.0');
  assert.match(getExtensionUpdateHold(root,'1.9.5',publicKey),/Update example.test/);
  fs.writeFileSync(path.join(root,'.activation-request.json'),'{}');
  assert.match(getExtensionUpdateHold(root,'1.9.5',publicKey),/queued/);
});
