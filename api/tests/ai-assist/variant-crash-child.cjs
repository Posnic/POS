'use strict';
const mongoose=require('mongoose'),express=require('express');
const assert=require('node:assert/strict');
(async()=>{
  assert.equal(process.env.NODE_ENV,'test');
  assert.match(process.env.MONGODB_URI,/^mongodb:\/\/127\.0\.0\.1:\d+\/assist_workflows\?replicaSet=/);
  await mongoose.connect(process.env.MONGODB_URI);
  const db=mongoose.connection.db,Base=require('../../src/models/base.model');
  Base.mongoClient=mongoose.connection.getClient();
  Base.database=db;
  global.fetch=async target=>{
    const u=new URL(target);
    assert.equal(u.origin,'https://assist.invalid');
    if(u.pathname.endsWith('/access'))return Response.json({cloud:true,voice:false,state:'community'});
    if(u.pathname.endsWith('/archive'))return new Response(null,{status:204});
    throw Error('Unexpected outbound request');
  };
  const app=express();
  app.use(express.json());
  app.use(require('../../src/db/request-db').attachDb);
  app.use('/api/ask-posnic/',require('../../src/routes/ask-posnic.routes'));
  const platform=require('../../src/services/ask-posnic-platform.service');
  const save=platform.saveMessage;
  platform.saveMessage=async function(...args){
    const data=args[3],session=args[4];
    if(data?.catalog_kind!=='variants'||data.intent!=='catalog_saved')return save.apply(this,args);
    assert.ok(session?.inTransaction());
    const ids=data.presentation.itemIds.map(id=>new mongoose.Types.ObjectId(id));
    process.send({staged:{
      items:await db.collection('items').countDocuments({_id:{$in:ids}},{session}),
      logs:await db.collection('stocklogs').countDocuments({view_item_id:{$in:ids}},{session}),
      audit:await db.collection('ask_posnic_audit').countDocuments({'detail.group':data.group},{session})
    }});
    await new Promise(()=>{}); // Parent terminates this process before commit.
  };
  process.on('disconnect',()=>process.exit(1));
  const server=app.listen(0,'127.0.0.1',()=>process.send({port:server.address().port}));
})().catch(error=>{console.error(error.message);process.exit(2)});
