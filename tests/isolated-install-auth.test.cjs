'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../api/src/services/install.service.js'),'utf8').replace(/\r\n/g,'\n');
test('isolated installation never reads or rewrites system MongoDB configuration',async()=>{
 const method=source.slice(source.indexOf('  async _enableMongoDBAuth()'),source.lastIndexOf('\n}\n'));
 for(const env of [{POSNIC_USER_DATA:'selected'},{POSNIC_ISOLATED_SHOP:'1'}]){
  const object=vm.runInNewContext('({'+method+'})',{process:{env},require(){throw Error('System config access forbidden');},console:{log(){},error(){}}});assert.equal(await object._enableMongoDBAuth(),true);
 }
});

test('failed isolated authentication never borrows credentials from another checkout',async()=>{
 const start=source.indexOf('  async _setupMongoDBAuth('),end=source.indexOf('  async _saveDBCredentialsToEnv(',start),section=source.slice(start,end),method=section.slice(0,section.lastIndexOf('  /**'));
 let closes=0,files=0;const uris=[];
 const object=vm.runInNewContext('({'+method+'})',{process:{env:{POSNIC_USER_DATA:'isolated',POSNIC_MONGO_PORT:'49123'}},console:{log(){},error(){}},require(name){if(name==='path')return path;if(name==='fs')return {existsSync(){files++;throw Error('Foreign file');}};if(name==='mongodb')return {MongoClient:class {constructor(uri){uris.push(uri);}async connect(){throw Error('offline');}async close(){closes++;}}};throw Error(name);}});
 await assert.rejects(object._setupMongoDBAuth('fixture','fixture'),/authentication setup failed/);assert.equal(files,0);assert.equal(uris.length,2);assert.equal(closes,2);assert.ok(uris.every(uri=>new URL(uri).port==='49123'));
});
