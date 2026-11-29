'use strict';
const {createHash}=require('node:crypto');
// Only the desktop host supplies connection authority. Never accepts a URI,
// database or branch from an HTTP query or renderer callback.
function create({getUri,getPort,MongoClient,ObjectId,readPage}){
 return async function read(scope,query){
  if(!scope||Object.keys(scope).sort().join(',')!=='branchId,databaseName,licenseId'||typeof scope.databaseName!=='string'||! /^[A-Za-z0-9_-]{1,63}$/.test(scope.databaseName)||!['licenseId','branchId'].every(k=>typeof scope[k]==='string'&&/^[a-f0-9]{24}$/.test(scope[k])))throw Error('Invalid capture scope');
  const uri=getUri(),url=new URL(uri),port=Number(getPort());
  if(url.protocol!=='mongodb:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!Number.isInteger(port)||port<1||port>65535||Number(url.port||27017)!==port)throw Error('Capture requires the current local database');
  const client=new MongoClient(uri,{serverSelectionTimeoutMS:3000,socketTimeoutMS:10000});
  try{
   await client.connect();const db=client.db(scope.databaseName);
   const selected={license:scope.licenseId,key:createHash('sha256').update(JSON.stringify([scope.databaseName,scope.licenseId,scope.branchId])).digest('hex'),query:{license:{$in:[new ObjectId(scope.licenseId),scope.licenseId]},branch_id:{$in:[new ObjectId(scope.branchId),scope.branchId]}}};
   return await readPage(db,selected,query);
  }finally{await client.close();}
 };
}
module.exports={create};
