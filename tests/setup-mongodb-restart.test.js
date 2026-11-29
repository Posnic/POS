'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const filename=path.resolve(__dirname,'../src/setup-mongodb.js');
function fixture({isolated=true,saved=true,broken=false}={}){
 const uri='mongodb://owner:test-password@127.0.0.1:47123/PosnicPro?authSource=admin';
 const env={POSNIC_MONGO_PORT:'47123',MONGODB_URI:'mongodb://127.0.0.1:47123/PosnicPro',...(isolated?{POSNIC_ISOLATED_SHOP:'1'}:{})};
 const connections=[];
 class MongoClient{
  constructor(value){this.uri=value;connections.push(value);}
  async connect(){if(saved&&this.uri!==uri)throw Error('authentication required');}
  async close(){}
  db(){return {listCollections:()=>({toArray:async()=>[]}),collection:()=>({countDocuments:async()=>saved?1:0})};}
 }
 const moduleStub={exports:{}};
 const requireMock=name=>{
  if(name==='electron')return {app:{isPackaged:false,getPath:()=>'/selected-profile'}};
  if(name==='mongodb'||name.endsWith('mongodb'))return {MongoClient};
  if(name==='./credentials-store')return {read(){if(broken)throw Error('unreadable key');return saved?{uri,username:'owner',wasPlaintext:false}:null;}};
  if(name==='fs')return {...fs,existsSync:file=>saved&&String(file).endsWith('.mongodb-credentials.json')};
  return require(name);
 };
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{URL,require:requireMock,module:moduleStub,__dirname:path.dirname(filename),process:{env},console:{log(){},warn(){},error(){}}});
 return {setup:moduleStub.exports.setupMongoDB,env,uri,connections};
}
test('isolated restart retains decrypted URI through setup and user-count queries',async()=>{
 const f=fixture();const result=await f.setup();assert.equal(result.success,true);assert.equal(result.needsWizard,false);
 assert.equal(result.userCount,1);assert.equal(f.env.MONGODB_URI,f.uri);assert.ok(f.connections.length>=2);assert.ok(f.connections.every(uri=>uri===f.uri));
});
test('normal startup fast path retains authenticated connection',async()=>{
 const f=fixture({isolated:false});const result=await f.setup();assert.equal(result.mongoUri,f.uri);assert.equal(result.needsWizard,false);
});
test('fresh isolated profile still opens setup without saved credentials',async()=>{
 const f=fixture({saved:false});const result=await f.setup();assert.equal(result.success,true);assert.equal(result.needsWizard,true);
});
test('unreadable saved credentials do not open installation wizard',async()=>{
 const f=fixture({broken:true});const result=await f.setup();assert.equal(result.success,false);assert.equal(result.needsWizard,false);
});
