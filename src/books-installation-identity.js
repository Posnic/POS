'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
function unavailable(){throw Object.assign(new Error('Protected Books installation identity is unavailable'),{code:'books_authority_unavailable'});}
const valid=value=>typeof value==='string'&&/^books-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
function create({directory,safeStorage}){
 const file=path.join(directory,'books-installation-identity.json');let pinned=null;
 function protection(){
  if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')unavailable();
 }
 function read(){
  protection();let value;
  try{
   const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>16384)unavailable();
   const envelope=JSON.parse(fs.readFileSync(file,'utf8'));
   if(envelope.version!==1||typeof envelope.ciphertext!=='string'||!envelope.ciphertext.length||!/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(envelope.ciphertext))unavailable();
   value=JSON.parse(safeStorage.decryptString(Buffer.from(envelope.ciphertext,'base64')));
   if(value.version!==1||!valid(value.authority))unavailable();
  }catch{unavailable();}
  if(pinned===null)pinned=value.authority;
  return Object.freeze({version:1,authority:value.authority,requiresRestart:pinned!==value.authority});
 }
 function prepare(){
  protection();
  // Only ENOENT permits creation. Corrupt, inaccessible or copied encrypted
  // evidence must never be silently replaced with a new execution identity.
  try{fs.lstatSync(file);return read();}catch(error){if(error.code!=='ENOENT')throw error;}
  const value={version:1,authority:'books-'+randomUUID()};
  const encoded=JSON.stringify({version:1,ciphertext:safeStorage.encryptString(JSON.stringify(value)).toString('base64')});
  fs.mkdirSync(directory,{recursive:true});let descriptor;
  try{
   descriptor=fs.openSync(file,'wx',0o600);
   fs.writeFileSync(descriptor,encoded,'utf8');fs.fsyncSync(descriptor);
  }catch(error){if(error.code!=='EEXIST')throw error;}
  finally{if(descriptor!==undefined)fs.closeSync(descriptor);}
  return read();
 }
 function inspect(){
  protection();
  try{fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return {state:'unprepared'};unavailable();}
  return {state:'prepared',...read()};
 }
 return Object.freeze({read,prepare,inspect});
}
module.exports={create};
