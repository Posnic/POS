const { test } = require('@jest/globals');
const assert=require('node:assert/strict');
const models=require('../src/services/ai-assist-models');
test('assigned model IDs are authorized per Cloud request and isolated from other requests',async()=>{
  const id='a'.repeat(32);
  function request(cloud,assigned){
    const req={assistAccess:{cloud,assignedModels:assigned?[{id,label:'Test model',provider:'openai'}]:[]},body:{assist_model:id}};
    let status;
    const res={status(code){status=code;return this;},json(){return status;}};
    return models.authorize(req,res,async()=>{await new Promise(r=>setImmediate(r));return models.selectedProfile();});
  }
  const result=await Promise.all([request(true,true),request(true,false),request(false,true)]);
  assert.deepEqual(result,[id,403,403]);
  assert.equal(models.selectedProfile(),undefined);
});
