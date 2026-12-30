'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { seal } = require('../src/portable-backup');
const { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = require('@zip.js/zip.js');
const { subtle } = crypto.webcrypto;
const branch = 'a'.repeat(24);
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

test('a browser can open the confirmed encrypted ZIP and verify its checksum', async () => {
  const keys = await subtle.generateKey({
    name:'RSA-OAEP', modulusLength:3072, publicExponent:new Uint8Array([1,0,1]), hash:'SHA-256'
  },false,['encrypt','decrypt']);
  const publicKey = Buffer.from(await subtle.exportKey('spki',keys.publicKey)).toString('base64url');
  const request = {publicKey,branches:[branch]};
  const files = new Map();
  const collections = Object.entries({branches:[{_id:branch}],sales:[{branch_id:branch,total:19}]}).map(([name,docs])=>{
    const json = JSON.stringify(docs);
    const data = zlib.gzipSync(json);
    files.set(name+'.json.gz',data);
    return {name,hash:hash(json),size:data.length,documents:docs.length};
  });
  const manifest = {format:'ejson',version:'2.0',totalDocuments:2,collections,
    totalSize:collections.reduce((n,c)=>n+c.size,0),dataHash:hash(collections.map(c=>c.name+':'+c.hash).sort().join('|'))};
  const text = JSON.stringify(manifest);
  const read = name => files.get(name);
  const {archive,envelope} = await seal(text,read,request);
  const result = JSON.parse(Buffer.from(await subtle.decrypt({name:'RSA-OAEP'},keys.privateKey,Buffer.from(envelope,'base64url'))));
  assert.equal(result.sha256,hash(archive));
  assert.equal(archive.includes(Buffer.from(text)),false);
  const zip = new ZipReader(new Uint8ArrayReader(archive),{useWebWorkers:false});
  try {
    const entries = await zip.getEntries();
    assert.deepEqual(entries.map(e=>e.filename),['branches.json.gz','sales.json.gz','manifest.json']);
    for (const e of entries) {
      assert.equal(e.encrypted,true);
      const data=await e.getData(new Uint8ArrayWriter(),{password:result.password,checkSignature:true});
      assert.ok(Buffer.from(data).equals(e.filename==='manifest.json'?Buffer.from(text):read(e.filename)));
    }
  } finally { await zip.close(); }
  await assert.rejects(seal(text,read,{publicKey,branches:['b'.repeat(24)]}));
  await assert.rejects(seal(text,read,{publicKey,branches:[branch,'b'.repeat(24)]}));
  await assert.rejects(seal(text,read,{publicKey:'',branches:[branch]}));
  await assert.rejects(seal(text,()=>zlib.gzipSync('[]'),request));
  await assert.rejects(seal(text.replace('sales','CON'),read,request));
  await assert.rejects(seal(text.replace('sales','../sales'),read,request));
  const build = detail => {
    const json = JSON.stringify([{branch_id:branch, detail}]);
    const data = zlib.gzipSync(json);
    files.set('sales.json.gz',data);
    Object.assign(collections[1],{hash:hash(json),size:data.length});
    manifest.totalSize = collections[0].size + data.length;
    manifest.dataHash = hash(collections.map(c=>c.name+':'+c.hash).sort().join('|'));
    return seal(JSON.stringify(manifest),read,request);
  };
  const other = 'b'.repeat(24);
  await build({branch_access:[{branch_id:{$oid:branch}}],branchIds:[branch]});
  for (const detail of [
    {branch_access:[{branch_id:{$oid:other}}]}, {branchId:other},
    {branch_ids:[branch,other]}, {target_branch_id:other}, {branch_id:[branch]}
  ]) await assert.rejects(build(detail),/Portable backup unavailable/);

});
