 'use strict';
// Local connector scope metadata; never sync credentials or execution state.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function fail(){throw Object.assign(new Error('Connector shop scope needs review'),{code:'books_shop_scope_unavailable'});}
function normalize(scope){if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||!scope.databaseName||scope.databaseName.length>128||scope.databaseName!==scope.databaseName.trim()||!['licenseId','branchId'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{24}$/.test(scope[k])))fail();return {databaseName:scope.databaseName,licenseId:scope.licenseId,branchId:scope.branchId};}
const digest=scope=>crypto.createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex');
function create({directory,safeStorage}){
 const file=path.join(directory,'books-shop-scope.json');
 function protect(){if(!safeStorage?.isEncryptionAvailable()||safeStorage.getSelectedStorageBackend?.()==='basic_text')fail();}
 function read(){protect();let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>8192)fail();
  const text=fs.readFileSync(file,'utf8'),bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)fail();
  const row=JSON.parse(safeStorage.decryptString(bytes));if(!row||Object.keys(row).sort().join(',')!=='scope,version'||row.version!==1)fail();const scope=normalize(row.scope);if(digest(scope)!==path.basename(directory))fail();return scope;
 }
 function remember(value){protect();const scope=normalize(value);if(digest(scope)!==path.basename(directory))fail();const existing=read();if(existing){if(JSON.stringify(existing)!==JSON.stringify(scope))fail();return existing;}
  fs.mkdirSync(directory,{recursive:true});let fd;try{fd=fs.openSync(file,'wx',0o600);fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify({version:1,scope})).toString('base64'));fs.fsyncSync(fd);}catch(e){if(e.code!=='EEXIST')throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}
  const saved=read();if(JSON.stringify(saved)!==JSON.stringify(scope))fail();return saved;
 }
 return Object.freeze({read,remember});
}
module.exports={create};
