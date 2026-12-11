const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs'),path=require('path'),os=require('os'),net=require('net');
const {once}=require('events');
const Manager=require('../src/mongodb-manager');
const {MongoClient}=require('mongodb');
const {ownsMongo}=require('../src/local-mongo-ownership');
test('real isolated database restarts after process termination and retains its original record',{skip:!process.env.TEST_MONGOD,timeout:45000},async()=>{
 const root=fs.mkdtempSync(path.join(process.env.TEST_DB_TEMP||os.tmpdir(),'posnic-recovery-test-'));
 const data=path.join(root,'data');fs.mkdirSync(data);
 const listener=net.createServer().listen(0,'127.0.0.1');await once(listener,'listening');const port=listener.address().port;await new Promise(r=>listener.close(r));
 const previousUri=process.env.MONGODB_URI;
 const previous=process.env.POSNIC_MONGO_PORT;process.env.POSNIC_MONGO_PORT=String(port);
 let uri=`mongodb://127.0.0.1:${port}/RecoveryFixture`;
 const m=new Manager();m.mongoPath=process.env.TEST_MONGOD;m.dataPath=data;m.logPath=path.join(root,'mongodb.log');m.credentialsPath=path.join(root,'absent-credentials.json');
 const spawn=m._spawnMongod.bind(m);m._spawnMongod=(args=[])=>spawn([...args,'--wiredTigerCacheSizeGB','0.25','--wiredTigerEngineConfigString','log=(file_max=10MB,prealloc=false)']);
 m._ownsRunningMongo=()=>ownsMongo({port,dataPath:data,uri});
 let client,completed;
 try {
  await m.start();client=new MongoClient(uri);await client.connect();
  await client.db().collection('proof').insertOne({_id:'retained',value:19},{writeConcern:{w:1,j:true}});
  assert.equal(await ownsMongo({port,dataPath:root,uri}),false);
  assert.equal(await ownsMongo({port,dataPath:data,uri}),true);
  await client.db('admin').command({createUser:'recoveryFixture',pwd:'synthetic-test-only',roles:[{role:'root',db:'admin'}],writeConcern:{w:1,j:true}});
  fs.writeFileSync(m.credentialsPath,'{}');
  uri=`mongodb://recoveryFixture:synthetic-test-only@127.0.0.1:${port}/RecoveryFixture?authSource=admin`;
  process.env.MONGODB_URI=uri;
  await client.close();client=null;
  const ready=new Promise((resolve,reject)=>{completed=resolve;m.onUnexpectedExit=require('../src/database-restart')({start:()=>m.start(),stopping:()=>false,wait:async()=>{},status:s=>{if(s==='ready')resolve();},failed:reject});});
  const pid=m.mongoProcess.pid;m.mongoProcess.kill('SIGKILL');await ready;
  assert.notEqual(m.mongoProcess.pid,pid);
  client=new MongoClient(uri);await client.connect();
  assert.equal((await client.db().collection('proof').findOne({_id:'retained'})).value,19);
 } finally {
  m.onUnexpectedExit=null;if(client)await client.close();await m.stop();if(completed)completed();
  if(previousUri===undefined)delete process.env.MONGODB_URI;else process.env.MONGODB_URI=previousUri;
  if(previous===undefined)delete process.env.POSNIC_MONGO_PORT;else process.env.POSNIC_MONGO_PORT=previous;
  fs.rmSync(root,{recursive:true,force:true});
 }
});
