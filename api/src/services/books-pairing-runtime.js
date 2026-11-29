'use strict';
const capabilities=new WeakMap();
function unavailable(){throw Object.assign(new Error('Books pairing is unavailable'),{code:'books_pairing_unavailable',status:503});}
function attach(app,host){
 if(!app||capabilities.has(app)||!host||!['inspect','prepare','submit','check'].every(k=>typeof host[k]==='function'))unavailable();
 capabilities.set(app,host);
}
async function invoke(req,action,input){
 const context=await require('./books-connector-settings').context(req);
 if(req.tenantContext.validated!==true||req.user.usertype==='api'||req.user.role==='api'||
  context.license?._bsontype!=='ObjectId'||req.tenantContext.branchId?._bsontype!=='ObjectId'||
  typeof req.db.databaseName!=='string'||!req.db.databaseName)throw Object.assign(new Error('Validated shop required'),{code:'books_pairing_access_denied',status:403});
 const host=capabilities.get(req.app);if(!host||!['inspect','prepare','submit','check','retire'].includes(action)||typeof host[action]!=='function')unavailable();
 const scope=Object.freeze({databaseName:req.db.databaseName,licenseId:context.license.toHexString(),branchId:context.branchId});
 return host[action](scope,input);
}
module.exports={attach,invoke};
