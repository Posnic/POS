'use strict';

// Exercise a real interrupted checkout against an offline replica. Only the
// loopback device authentication is replaced. Reopen the connections at
// each phase to check durable checkpoints, not an in-memory queue.
const assert=require('node:assert/strict');
const path=require('node:path');
const {once}=require('node:events');
const {randomUUID}=require('node:crypto');

module.exports=async function syncEdit(phase,sale) {
    const root=process.env.POSNIC_GATEWAY_ROOT;
    const agent=require('node:module').createRequire(path.join(root,'apps/sync-agent/package.json'));
    const {MongoClient,ObjectId}=agent('mongodb');
    const {SyncState}=agent('./src/state');
    const {pushCollection,pullCollection}=agent('./src/sync');
    const {createSyncRouter}=require(path.join(root,'apps/sync-gateway/src/routes/sync'));
    const express=require('../../../api/node_modules/express');
    assert.match(process.env.MONGODB_URI,/^mongodb:\/\/127\.0\.0\.1:\d+\/new_sale_review(?:\?|$)/);
    const client=await MongoClient.connect(process.env.MONGODB_URI);
    const a=client.db(),cloud=client.db('edit_cloud'),b=client.db('edit_peer'),other=client.db('edit_other');
    const branch=String(sale.branch_id);
    const id=new ObjectId(String(sale._id));
    const credentials=[randomUUID(),randomUUID(),randomUUID()];
    const foreign=String(new ObjectId());
    let server;
    try{
        if(phase==='held')await cloud.collection('branches').insertOne({_id:new ObjectId(branch)});
        const app=express();
        app.use(express.json({limit:'25mb'}));
        app.use((req,res,next)=>{
            const device=credentials.indexOf(req.get('authorization')?.replace('Bearer ',''));
            if(device<0)return res.sendStatus(401);
            req.device={deviceId:'edit-'+device,tenantDb:cloud.databaseName,branches:[device===2?foreign:branch]};
            next();
        });
        app.use('/v1/sync',createSyncRouter(client));
        server=app.listen(0,'127.0.0.1');
        await once(server,'listening');
        const config=i=>({deviceToken:credentials[i],gatewayUrl:'http://127.0.0.1:'+server.address().port});
        const lanes=['sales','items','stocklogs','cashregister'];
        for(const lane of lanes){
            await pushCollection(a,new SyncState(a),config(0),lane);
            if(phase!=='pending'&&phase!=='publishing')await pullCollection(b,new SyncState(b),config(1),lane);
            await pullCollection(other,new SyncState(other),config(2),lane);
        }
        assert.equal(await other.collection('sales').countDocuments({_id:id}),0);
        for(const db of [cloud,b]){
            const bill=await db.collection('sales').findOne({_id:id});
            assert.equal(bill.hold_edit_pending,undefined);
            assert.equal(bill.payment_status,phase==='paid'||(phase==='publishing'&&db===cloud)?'Paid':'Unpaid');
            const product=await db.collection('items').findOne({name:'Croissant'});
            assert.equal(product.extension_stock_effects,undefined);
            assert.equal(product.available_quantity,phase==='paid'||(['pending','publishing'].includes(phase)&&db===cloud)?7:9);
            const drawer=await db.collection('cashregister').findOne({});
            assert.equal(drawer.hold_projection_locks,undefined);
            assert.equal(await db.collection('stocklogs').countDocuments({hold_projection_locks:{$exists:true}}),0);
            assert.equal(await db.collection('sale_hold_commands').countDocuments(),0);
            assert.equal(drawer.register_sales.length,1);
            assert.equal(drawer.register_sales[0].register_amount,phase==='paid'?120:0);
            assert.equal(await db.collection('stocklogs').countDocuments(),phase==='paid'?2:1);
        }
        if(phase==='paid'){
            for(const lane of lanes){
                assert.equal(await pushCollection(a,new SyncState(a),config(0),lane),0);
                assert.equal(await pullCollection(b,new SyncState(b),config(1),lane),0);
            }
        }
        console.log('PASS hold edit sync',phase,'cloud, peer, drawer, stock logs, private receipts and branch isolation');
    }finally{
        if(server)await new Promise(resolve=>server.close(resolve));
        await client.close();
    }
};
