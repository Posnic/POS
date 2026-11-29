'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{create}=require('../src/books-capture-reader');
test('capture reader confines database authority to the configured local port and closes failed connections',async()=>{
 const scope={databaseName:'shop_one',licenseId:'a'.repeat(24),branchId:'b'.repeat(24)};let uri='mongodb://127.0.0.1:47018/PosnicPro',closed=0,opened=0,fail=false,selected;
 class Client{constructor(){opened++;}async connect(){if(fail)throw Error('Unavailable');}db(name){assert.equal(name,scope.databaseName);return {};}async close(){closed++;}}
 class ObjectId{constructor(value){this.value=value;}}
 const read=create({getUri:()=>uri,getPort:()=>47018,MongoClient:Client,ObjectId,readPage:async(db,s,q)=>{selected=s;return q;}});
 assert.deepEqual(await read(scope,{cursor:null}),{cursor:null});assert.equal(closed,1);assert.equal(selected.query.license.$in[1],scope.licenseId);assert.equal(selected.query.branch_id.$in[1],scope.branchId);assert.match(selected.key,/^[a-f0-9]{64}$/);
 fail=true;await assert.rejects(read(scope,{}));assert.equal(closed,2);
 for(const bad of ['mongodb://remote.example:47018/x','mongodb://127.0.0.1:27017/x','mongodb+srv://localhost/x','mongodb://localhost:47018,remote.example:47018/x']){uri=bad;await assert.rejects(read(scope,{}));}assert.equal(opened,2);
 uri='mongodb://127.0.0.1:47018/x';await assert.rejects(read({...scope,databaseName:'../other'},{}));await assert.rejects(read({...scope,branchId:'*'},{}));assert.equal(opened,2);
});
