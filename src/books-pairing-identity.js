'use strict';
// Local outbound-connector credential. Not an accounting execution authority.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function fail(){throw Object.assign(new Error('Protected Books pairing identity unavailable'),{code:'books_pairing_identity_unavailable'});}
function create({directory,safeStorage,shop}){
 // Existing installations share the installation identity. A recovered
 // branch can instead have its own protected signing identity.
 if(shop!==undefined){
  if(typeof shop!=='string'||! /^[a-f0-9]{64}$/.test(shop))fail();
  const parent=path.join(directory,'shops'),branch=path.join(parent,shop);
  try{
   for(const folder of [directory,parent,branch]){
    const stat=fs.lstatSync(folder);if(!stat.isDirectory()||stat.isSymbolicLink())fail();
   }
   const stat=fs.lstatSync(path.join(branch,'books-pairing-identity.json'));
   if(!stat.isFile()||stat.isSymbolicLink())fail();
   directory=branch;
  }catch(e){if(e.code!=='ENOENT')throw e;}
 }
 const file=path.join(directory,'books-pairing-identity.json');let pinned;
 function protection(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function read(){
  protection();let record,privateKey,publicKey;
  try{
   const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)fail();
   const envelope=JSON.parse(fs.readFileSync(file,'utf8'));
   if(Object.keys(envelope).sort().join(',')!=='ciphertext,version'||envelope.version!==1||typeof envelope.ciphertext!=='string'||!envelope.ciphertext)fail();
   const bytes=Buffer.from(envelope.ciphertext,'base64');if(bytes.toString('base64')!==envelope.ciphertext)fail();
   record=JSON.parse(safeStorage.decryptString(bytes));
   if(Object.keys(record).sort().join(',')!=='installationId,privateKey,version'||record.version!==1||!uuid(record.installationId)||typeof record.privateKey!=='string')fail();
   const der=Buffer.from(record.privateKey,'base64url');if(der.toString('base64url')!==record.privateKey)fail();
   privateKey=crypto.createPrivateKey({key:der,type:'pkcs8',format:'der'});
   if(privateKey.asymmetricKeyType!=='ed25519')fail();
   publicKey=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'});
  }catch{fail();}
  const identity={installationId:record.installationId,publicKey:publicKey.toString('base64url'),publicKeyHash:digest(publicKey)};
  const stamp=JSON.stringify(identity);if(pinned!==undefined&&pinned!==stamp)fail();pinned=stamp;
  return {identity,privateKey};
 }
 function inspect(){protection();try{fs.lstatSync(file);}catch(e){if(e.code==='ENOENT'&&pinned===undefined)return {state:'unprepared'};fail();}return {state:'prepared',...read().identity};}
 function prepare(){
  protection();try{fs.lstatSync(file);return read().identity;}catch(e){if(e.code!=='ENOENT')throw e;}
  // A removed identity in the same process must not silently rotate the key.
  if(pinned!==undefined)fail();
  const pair=crypto.generateKeyPairSync('ed25519');
  const record={version:1,installationId:crypto.randomUUID(),privateKey:pair.privateKey.export({type:'pkcs8',format:'der'}).toString('base64url')};
  const encoded=JSON.stringify({version:1,ciphertext:safeStorage.encryptString(JSON.stringify(record)).toString('base64')});
  fs.mkdirSync(directory,{recursive:true});let descriptor;
  try{descriptor=fs.openSync(file,'wx',0o600);fs.writeFileSync(descriptor,encoded,'utf8');fs.fsyncSync(descriptor);}
  catch(e){if(e.code!=='EEXIST')throw e;}finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
  return read().identity;
 }
 function signClaim(input){
  if(!input||Object.keys(input).sort().join(',')!=='branchId,claimId,commandId,issuer,licenseId,secret,workspaceId')fail();
  let origin;try{origin=new URL(input.issuer);}catch{fail();}
  if(origin.protocol!=='https:'||origin.origin!==input.issuer||typeof input.workspaceId!=='string'||!input.workspaceId||input.workspaceId.length>256||
    !uuid(input.commandId)||!uuid(input.claimId)||typeof input.secret!=='string'||!/^pospair_[a-f0-9]{64}$/.test(input.secret)||
    !['licenseId','branchId'].every(k=>typeof input[k]==='string'&&/^[a-f0-9]{24}$/.test(input[k])))fail();
  const {identity,privateKey}=read();
  const claim={version:'posnic.books-pairing-claim/1',issuer:input.issuer,workspaceId:input.workspaceId,commandId:input.commandId,invitationHash:digest(input.secret),claimId:input.claimId,installationId:identity.installationId,licenseId:input.licenseId,branchId:input.branchId,publicKey:identity.publicKey};
  return {claim,signature:crypto.sign(null,Buffer.from(JSON.stringify(claim)),privateKey).toString('base64url')};
 }
 function signSource(input){
  if(!input||Object.keys(input).sort().join(',')!=='branchId,commandId,connectionId,issuer,licenseId,record,workspaceId')fail();
  let issuer;try{issuer=new URL(input.issuer);}catch{fail();}
  if(issuer.protocol!=='https:'||issuer.origin!==input.issuer||!uuid(input.commandId)||! /^[a-f0-9]{64}$/.test(input.connectionId)||typeof input.workspaceId!=='string'||!input.workspaceId||input.workspaceId.length>256||!['licenseId','branchId'].every(k=>typeof input[k]==='string'&&/^[a-f0-9]{24}$/.test(input[k])))fail();
  const r=input.record;
  if(!r||Object.keys(r).sort().join(',')!=='revision,sourceId,sourceJson'||typeof r.sourceJson!=='string'||Buffer.byteLength(r.sourceJson)>262144||digest(r.sourceJson)!==r.revision||!r.sourceId||Object.keys(r.sourceId).sort().join(',')!=='kind,value'||!['string','objectId'].includes(r.sourceId.kind)||typeof r.sourceId.value!=='string'||!r.sourceId.value||r.sourceId.value.length>256||(r.sourceId.kind==='objectId'&&!/^[a-f0-9]{24}$/.test(r.sourceId.value)))fail();
  let parsed;try{parsed=JSON.parse(r.sourceJson);}catch{fail();}
  if(parsed.schema!=='posnic.sale-source.v1'||parsed.values?.license!==input.licenseId||parsed.values?.branch_id!==input.branchId||parsed.values?._id!==r.sourceId.value||parsed.sourceId?.kind!==r.sourceId.kind||parsed.sourceId?.value!==r.sourceId.value)fail();
  const {identity,privateKey}=read();
  const payload={version:'posnic.books-source/1',issuer:input.issuer,connectionId:input.connectionId,commandId:input.commandId,workspaceId:input.workspaceId,licenseId:input.licenseId,branchId:input.branchId,installationId:identity.installationId,record:{sourceId:{kind:r.sourceId.kind,value:r.sourceId.value},revision:r.revision,sourceJson:r.sourceJson}};
  return {payload,signature:crypto.sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString('base64url')};
 }
 const recoveryMagic=Buffer.from('POSNIC-BOOKS-IDENTITY-1\n');
 function recoveryKey(passphrase,salt){if(typeof passphrase!=='string'||passphrase.length<12||Buffer.byteLength(passphrase)>1024)fail();return crypto.scryptSync(passphrase,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
 function exportRecovery(passphrase){
  const current=read(),salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),key=recoveryKey(passphrase,salt);
  const plain=Buffer.from(JSON.stringify({version:1,identity:current.identity,privateKey:current.privateKey.export({type:'pkcs8',format:'der'}).toString('base64url')}));
  try{const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(recoveryMagic);const body=Buffer.concat([cipher.update(plain),cipher.final()]);return Buffer.concat([recoveryMagic,salt,iv,cipher.getAuthTag(),body]);}finally{plain.fill(0);key.fill(0);}
 }
 function restoreRecovery(bytes,passphrase){
  protection();if(pinned!==undefined||!Buffer.isBuffer(bytes)||bytes.length<recoveryMagic.length+45||bytes.length>16384||!bytes.subarray(0,recoveryMagic.length).equals(recoveryMagic))fail();
  // Restoration targets a fresh identity directory, never a live connector.
  try{const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.readdirSync(directory).length)fail();}catch(e){if(e.code!=='ENOENT')throw e;}
  const start=recoveryMagic.length,key=recoveryKey(passphrase,bytes.subarray(start,start+16));let plain,row,privateKey;
  try{
   const cipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(start+16,start+28));cipher.setAAD(recoveryMagic);cipher.setAuthTag(bytes.subarray(start+28,start+44));plain=Buffer.concat([cipher.update(bytes.subarray(start+44)),cipher.final()]);row=JSON.parse(plain.toString('utf8'));
   if(Object.keys(row).sort().join(',')!=='identity,privateKey,version'||row.version!==1||!row.identity||Object.keys(row.identity).sort().join(',')!=='installationId,publicKey,publicKeyHash'||!uuid(row.identity.installationId)||typeof row.privateKey!=='string')fail();
   const der=Buffer.from(row.privateKey,'base64url');if(der.toString('base64url')!==row.privateKey)fail();privateKey=crypto.createPrivateKey({key:der,type:'pkcs8',format:'der'});if(privateKey.asymmetricKeyType!=='ed25519')fail();
   const publicKey=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'});if(publicKey.toString('base64url')!==row.identity.publicKey||digest(publicKey)!==row.identity.publicKeyHash)fail();
  }catch{fail();}finally{plain?.fill(0);key.fill(0);}
  const record={version:1,installationId:row.identity.installationId,privateKey:row.privateKey};
  const encoded=JSON.stringify({version:1,ciphertext:safeStorage.encryptString(JSON.stringify(record)).toString('base64')});
  fs.mkdirSync(directory,{recursive:true});let fd;try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,encoded);fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
  const restored=read().identity;if(JSON.stringify(restored)!==JSON.stringify(row.identity))fail();return restored;
 }
 return Object.freeze({inspect,prepare,signClaim,signSource,exportRecovery,restoreRecovery});
}
module.exports={create};
