'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/setup-mongodb.js'),'utf8');
function fixture({credentials=null,fail=null,port='49123'}={}){
 const calls=[],context={process:{env:{POSNIC_USER_DATA:'isolated',POSNIC_MONGO_PORT:port}},URL,DB_NAME:'PosnicPro',loadCredentials:()=>credentials,console:{log(){},warn(){},error(){}},startMongoDBService:()=>{throw Error('System service must not start');},MongoClient:class{constructor(uri){calls.push(['create',uri]);}async connect(){calls.push(['connect']);if(fail==='connect')throw Error();}db(){return {listCollections:()=>({toArray:async()=>{calls.push(['read']);if(fail==='read')throw Error();return [];}})};}async close(){calls.push(['close']);}}};
 vm.createContext(context);vm.runInContext(source.slice(source.indexOf('async function checkMongoDBInstalled()'),source.indexOf('async function isFirstTimeSetup()')),context);vm.runInContext(source.slice(source.indexOf('async function setupMongoDB()'),source.indexOf('module.exports =')),context);return {context,calls};
}
test('isolated setup only reads the selected loopback port and always closes failed clients',async()=>{
 for(const fail of [null,'connect','read']){const f=fixture({fail});assert.equal(await f.context.checkMongoDBInstalled(),fail===null);assert.equal(f.calls[0][1],'mongodb://127.0.0.1:49123/PosnicPro');assert.equal(f.calls.filter(c=>c[0]==='create').length,1);assert.equal(f.calls.at(-1)[0],'close');}
});
test('foreign, old-port, multi-host and malformed isolated credentials are never contacted',async()=>{
 for(const credentials of ['mongodb://127.0.0.1:27017/PosnicPro','mongodb://example.invalid:49123/PosnicPro','mongodb://127.0.0.1:49123,localhost:49124/db','not a URI','mongodb+srv://localhost/db']){const f=fixture({credentials});assert.equal(await f.context.checkMongoDBInstalled(),false);assert.equal(f.calls.length,0);}
 const f=fixture({port:'invalid'});assert.equal(await f.context.getWorkingMongoUri(),null);assert.equal(f.calls.length,0);
});

test('isolated normal setup does not accept unverified stored credentials through its fast path',async()=>{
 const f=fixture({credentials:'mongodb://127.0.0.1:27017/PosnicPro'});const result=await f.context.setupMongoDB();assert.equal(result.success,false);assert.equal(f.calls.length,0);
});
