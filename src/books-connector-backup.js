'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const magic=Buffer.from('POSNIC-BOOKS-CONNECTOR-1\n'),limit=256*1024*1024;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const fail=()=>{throw Object.assign(new Error('Connector recovery bundle could not be verified'),{code:'books_connector_backup_invalid'});};
function kind(name){
 if(name==='books-pairing-identity.json'||/^shops\/[a-f0-9]{64}\/books-pairing-identity\.json$/.test(name))return 'identity';
 if(/^shops\/[a-f0-9]{64}\/books-shop-scope\.json$/.test(name))return 'record';
 if(/^shops\/[a-f0-9]{64}\/(?:books-(?:source|capture)-consent\.json(?:\.pending)?|books-pairing-request-[a-f0-9]{64}\.json(?:\.[a-f0-9]{64})?(?:\.result|\.retired)?)$/.test(name))return 'record';
 if(/^shops\/[a-f0-9]{64}\/sources\/[a-f0-9]{64}\.json(?:\.receipt)?$/.test(name))return 'record';
 if(/^shops\/[a-f0-9]{64}\/sources-history\/[a-f0-9]{64}\.json$/.test(name))return 'record';
 fail();
}
function validate(bundle){
 if(!bundle||Object.keys(bundle).sort().join(',')!=='files,version'||bundle.version!==1||!Array.isArray(bundle.files)||!bundle.files.length||bundle.files.length>200000)fail();
 let total=0;const seen=new Set();for(const row of bundle.files){
  if(!row||Object.keys(row).sort().join(',')!=='kind,path,sha256,text'||typeof row.path!=='string'||seen.has(row.path)||row.kind!==kind(row.path)||typeof row.text!=='string'||row.sha256!==hash(row.text))fail();seen.add(row.path);
  total+=Buffer.byteLength(row.text);if(total>limit||Buffer.byteLength(row.text)>4*1024*1024)fail();JSON.parse(row.text);
 }
 if(!seen.has('books-pairing-identity.json'))fail();return bundle;
}
function snapshot({directory,safeStorage,isQuiescent}){
 if(typeof isQuiescent!=='function'||isQuiescent()!==true||!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();
 require('./books-pairing-identity').create({directory,safeStorage}).inspect();
 const files=[];let total=0;
 function walk(relative){const absolute=path.join(directory,relative),stat=fs.lstatSync(absolute);if(stat.isSymbolicLink())fail();
  if(stat.isDirectory()){
   if(relative&&!/^(?:shops|shops\/[a-f0-9]{64}(?:\/(?:sources|sources-history))?)$/.test(relative))fail();
   for(const entry of fs.readdirSync(absolute).sort())walk(relative?relative+'/'+entry:entry);return;
  }
  const type=kind(relative);if(!stat.isFile()||stat.size>4*1024*1024||files.length>=200000)fail();total+=stat.size;if(total>limit)fail();
  const disk=fs.readFileSync(absolute,'utf8'),encoded=type==='identity'?JSON.parse(disk).ciphertext:disk;if(typeof encoded!=='string')fail();
  const bytes=Buffer.from(encoded,'base64');if(bytes.toString('base64')!==encoded)fail();const text=safeStorage.decryptString(bytes);JSON.parse(text);
  files.push({path:relative,kind:type,text,sha256:hash(text)});
 }
 walk('');if(isQuiescent()!==true)fail();return validate({version:1,files});
}
function derive(passphrase,salt){if(typeof passphrase!=='string'||passphrase.length<12||Buffer.byteLength(passphrase)>1024)fail();return crypto.scryptSync(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
function seal(options,passphrase){
 const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),key=derive(passphrase,salt);let plain;
 try{plain=Buffer.from(JSON.stringify(snapshot(options)));if(plain.length>limit)fail();const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(magic);const body=Buffer.concat([cipher.update(plain),cipher.final()]);return Buffer.concat([magic,salt,iv,cipher.getAuthTag(),body]);}finally{key.fill(0);plain?.fill(0);}
}
// Keep at most one derived key for the lifetime of one native recovery action.
// Each read still authenticates and validates the complete archive and returns
// a new manifest. Never share the key with another action or a later timer.
const recoveryAction=new (require('node:async_hooks').AsyncLocalStorage)();
async function withinRecovery(work){
 const state={closed:false};
 return recoveryAction.run(state,async()=>{
  try{return await work();}
  finally{
   state.closed=true;
   state.key?.fill(0);
   state.key=state.passphrase=state.salt=null;
  }
 });
}
function archiveKey(passphrase,salt){
 const state=recoveryAction.getStore();
 if(!state||state.closed)return derive(passphrase,salt);
 if(state.key&&state.passphrase===passphrase&&state.salt.equals(salt))return Buffer.from(state.key);
 const key=derive(passphrase,salt);
 state.key?.fill(0);
 state.key=Buffer.from(key);state.salt=Buffer.from(salt);state.passphrase=passphrase;
 return key;
}
function open(bytes,passphrase){
 if(!Buffer.isBuffer(bytes)||bytes.length<magic.length+45||bytes.length>limit+magic.length+44||!bytes.subarray(0,magic.length).equals(magic))fail();const start=magic.length,key=archiveKey(passphrase,bytes.subarray(start,start+16));let plain;
 try{const cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(start+16,start+28));cipher.setAAD(magic);cipher.setAuthTag(bytes.subarray(start+28,start+44));plain=Buffer.concat([cipher.update(bytes.subarray(start+44)),cipher.final()]);return validate(JSON.parse(plain.toString('utf8')));}catch{fail();}finally{key.fill(0);plain?.fill(0);}
}
function stage(bytes,passphrase,options){return stageManifest(open(bytes,passphrase),hash(bytes),options);}
function stageManifest(bundle,bundleHash,{directory,safeStorage}){
 validate(bundle);if(typeof bundleHash!=='string'||!/^[a-f0-9]{64}$/.test(bundleHash))fail();
 if(typeof directory!=='string'||!path.isAbsolute(directory)||!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();
 const root=path.resolve(directory);
 // Exclusively create a new directory. Never merge with an existing installation.
 fs.mkdirSync(root,{mode:0o700});
 function write(file,text){let fd;try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,text);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}}
 write(path.join(root,'restore-hold.json'),JSON.stringify({version:1,state:'validation_required',bundleHash:bundleHash}));
 for(const row of bundle.files){
  const target=path.resolve(root,...row.path.split('/'));if(!target.startsWith(root+path.sep))fail();
  fs.mkdirSync(path.dirname(target),{recursive:true});
  const encrypted=safeStorage.encryptString(row.text).toString('base64');
  write(target,row.kind==='identity'?JSON.stringify({version:1,ciphertext:encrypted}):encrypted);
  const disk=fs.readFileSync(target,'utf8'),encoded=row.kind==='identity'?JSON.parse(disk).ciphertext:disk;
  if(safeStorage.decryptString(Buffer.from(encoded,'base64'))!==row.text)fail();
 }
 const identity=require('./books-pairing-identity').create({directory:root,safeStorage}).inspect();if(identity.state!=='prepared')fail();
 return {state:'validation_required',files:bundle.files.length,bundleHash:bundleHash,identity};
}
// Trusted caller supplies the original shop scopes. Never infer database ownership
// from a restored claim, and never remove the hold based on these local checks.
function inspectStaged(bytes,passphrase,options){return inspectManifest(open(bytes,passphrase),hash(bytes),options);}
function inspectManifest(bundle,bundleHash,{directory,safeStorage,origin,scopes}){
 validate(bundle);if(typeof bundleHash!=='string'||!/^[a-f0-9]{64}$/.test(bundleHash))fail();
 if(typeof directory!=='string'||!path.isAbsolute(directory)||!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text'||!Array.isArray(scopes))fail();
 const root=path.resolve(directory),expected=new Map(bundle.files.map(row=>[row.path,row]));let hold;
 function walk(relative){
  const target=path.join(root,relative),stat=fs.lstatSync(target);if(stat.isSymbolicLink())fail();
  if(stat.isDirectory()){
   if(relative&&!/^(?:shops|shops\/[a-f0-9]{64}(?:\/(?:sources|sources-history))?)$/.test(relative))fail();
   for(const name of fs.readdirSync(target))walk(relative?relative+'/'+name:name);return;
  }
  if(!stat.isFile()||stat.size>4*1024*1024)fail();
  const disk=fs.readFileSync(target,'utf8');
  if(relative==='restore-hold.json'){hold=JSON.parse(disk);return;}
  const row=expected.get(relative);if(!row)fail();
  const encoded=row.kind==='identity'?JSON.parse(disk).ciphertext:disk;if(typeof encoded!=='string')fail();
  const encrypted=Buffer.from(encoded,'base64');if(encrypted.toString('base64')!==encoded||safeStorage.decryptString(encrypted)!==row.text)fail();expected.delete(relative);
 }
 walk('');
 if(expected.size||!hold||Object.keys(hold).sort().join(',')!=='bundleHash,state,version'||hold.version!==1||hold.state!=='validation_required'||hold.bundleHash!==bundleHash)fail();
 const identity=require('./books-pairing-identity').create({directory:root,safeStorage});if(identity.inspect().state!=='prepared')fail();
 const shops=new Set(bundle.files.filter(row=>row.path.startsWith('shops/')).map(row=>row.path.split('/')[1])),mapped=new Map();
 for(const scope of scopes){
  if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||!['licenseId','branchId'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{24}$/.test(scope[k])))fail();
  const id=hash(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId]));if(mapped.has(id)||!shops.has(id))fail();mapped.set(id,scope);
 }
 if(mapped.size!==shops.size)fail();
 const results=[];
 for(const [id,scope] of mapped){
  const identity=require('./books-pairing-identity').create({directory:root,safeStorage,shop:id});
  if(identity.inspect().state!=='prepared')fail();
  const shopDirectory=path.join(root,'shops',id),options={directory:shopDirectory,safeStorage,identity,origin,licenseId:scope.licenseId,branchId:scope.branchId};
  const registered=require('./books-shop-scope').create({directory:shopDirectory,safeStorage}).read();if(registered&&JSON.stringify(registered)!==JSON.stringify({databaseName:scope.databaseName,licenseId:scope.licenseId,branchId:scope.branchId}))fail();
  const pairing=require('./books-pairing-sender').create(options).inspectRecovery();
  const queue=require('./books-source-queue').create({...options,directory:path.join(shopDirectory,'sources')}).inspectRecovery(pairing.connections);
  const consent={};for(const purpose of ['transfer','capture'])consent[purpose]=require('./books-source-consent').create({directory:shopDirectory,safeStorage,scope,purpose}).inspectRecovery(pairing.connections.map(row=>row.connectionId));
  results.push({shop:id,pairing,queue,consent});
 }
 return {state:'validation_required',bundleHash:bundleHash,shops:results};
}
function readFile(file){
 if(typeof file!=='string'||!path.isAbsolute(file))fail();
 const before=fs.lstatSync(file);if(!before.isFile()||before.isSymbolicLink()||before.size<magic.length+45||before.size>limit+magic.length+44)fail();
 let fd;try{
  fd=fs.openSync(file,'r');const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.size!==before.size||stat.ino!==before.ino||stat.dev!==before.dev)fail();
  const bytes=Buffer.alloc(stat.size);let offset=0;
  while(offset<bytes.length){const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!count)fail();offset+=count;}
  const after=fs.fstatSync(fd),current=fs.lstatSync(file);
  if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||!current.isFile()||current.isSymbolicLink()||current.ino!==stat.ino||current.dev!==stat.dev||current.size!==stat.size||current.mtimeMs!==stat.mtimeMs)fail();
  return bytes;
 }finally{if(fd!==undefined)fs.closeSync(fd);}
}
function summary(bytes,bundle){return {files:bundle.files.length,shops:new Set(bundle.files.filter(row=>row.path.startsWith('shops/')).map(row=>row.path.split('/')[1])).size,sha256:hash(bytes),bytes:bytes.length};}
function checkFile(file,passphrase){const bytes=readFile(file);return summary(bytes,open(bytes,passphrase));}
function reviewFile(file,passphrase){
 const bytes=readFile(file),bundle=open(bytes,passphrase),shops=new Set(bundle.files.filter(row=>row.path.startsWith('shops/')).map(row=>row.path.split('/')[1])),scopes=[];
 for(const row of bundle.files.filter(row=>row.path.endsWith('/books-shop-scope.json'))){
  const value=JSON.parse(row.text),scope=value?.scope;
  if(!value||Object.keys(value).sort().join(',')!=='scope,version'||value.version!==1||!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||!['licenseId','branchId'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{24}$/.test(scope[k])))fail();
  if(hash(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId]))!==row.path.split('/')[1])fail();scopes.push(scope);
 }
 if(!scopes.length||scopes.length!==shops.size)fail();return {summary:summary(bytes,bundle),scopes};
}
function save(options,file,passphrase){
 if(typeof file!=='string'||!path.isAbsolute(file))fail();
 const bytes=seal(options,passphrase);let fd;
 try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
 const saved=readFile(file);if(!saved.equals(bytes))fail();
 return summary(saved,open(saved,passphrase));
}
function stageFile(file,passphrase,{expectedHash,...options}){
 if(typeof expectedHash!=='string'||!/^[a-f0-9]{64}$/.test(expectedHash))fail();
 const bytes=readFile(file);if(hash(bytes)!==expectedHash)fail();
 return stage(bytes,passphrase,options);
}
module.exports={withinRecovery,snapshot,seal,open,validate,stage,inspectStaged,save,checkFile,stageFile,reviewFile,stageManifest,inspectManifest,readEncryptedFile:readFile};
