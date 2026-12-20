'use strict';
// POSNIC_GATEWAY_ROOT selects a separate checkout for this local regression.
// Start two real signed-in apps. Only the loopback sync device identities are fixtures.
const assert=require('node:assert/strict');
const path=require('node:path');
const {once}=require('node:events');
const {fork}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));
const root=process.env.POSNIC_GATEWAY_ROOT;
const agent=require('node:module').createRequire(path.join(root,'apps/sync-agent/package.json'));
const {MongoClient,ObjectId}=agent('mongodb');
const {SyncState}=agent('./src/state');
const {pushCollection,pullCollection}=agent('./src/sync');

async function waitMessage(channel){
    const signal=AbortSignal.timeout(120000);
    const [message]=await once(channel,'message',{signal});
    return message;
}

exports.source=async options=>{
    const express=api('express');
    const {createSyncRouter}=require(path.join(root,'apps/sync-gateway/src/routes/sync'));
    const client=await MongoClient.connect(process.env.MONGODB_URI);
    const a=client.db(),cloud=client.db('history_cloud'),state=new SyncState(a);
    const deviceA=randomUUID(),deviceB=randomUUID();
    let server,child,finished,config;
    async function sync(sale){
        await cloud.collection('branches').insertOne({_id:new ObjectId(String(sale.branch_id))});
        const app=express();
        app.use(express.json());
        app.use((req,res,next)=>{
            const token=req.get('authorization')?.replace('Bearer ','');
            if(![deviceA,deviceB].includes(token))return res.sendStatus(401);
            req.device={deviceId:token===deviceA?'a':'b',tenantDb:cloud.databaseName,branches:[String(sale.branch_id)]};
            next();
        });
        app.use('/v1/sync',createSyncRouter(client));
        server=app.listen(0,'127.0.0.1');
        await once(server,'listening');
        config={deviceToken:deviceA,gatewayUrl:'http://127.0.0.1:'+server.address().port};
        await pushCollection(a,state,config,'sales');
        assert.equal((await cloud.collection('sales').findOne({})).sales_total,74);
        child=fork(path.join(__dirname,'authenticated.cjs'),['--electron','--hold-paid-history-peer'],{
            windowsHide:true,env:{...process.env,TEST_HISTORY_BRANCH:String(sale.branch_id),
                TEST_HISTORY_LICENSE:String(sale.license)}
        });
        finished=once(child,'exit').then(([code])=>code);
        assert.equal(await Promise.race([waitMessage(child),finished]),'ready');
        child.send({deviceToken:deviceB,gatewayUrl:config.gatewayUrl});
        assert.equal(await Promise.race([waitMessage(child),finished]),'disconnected');
    }
    try{
        await require('./discount-correction.cjs')({...options,sync});
        await pushCollection(a,state,config,'sales');
        assert.equal((await cloud.collection('sales').findOne({})).sales_total,34);
        assert.equal(await cloud.collection('sales').countDocuments(),1);
        child.send('reconnect');
        assert.equal(await finished,0);
        console.log('PASS two signed-in tills, one receipt after reconnect and replay');
    }finally{
        if(child?.connected)child.disconnect();
        server?.closeAllConnections();
        if(server)await new Promise(resolve=>server.close(resolve));
        await client.close();
    }
};

exports.peer=async({page,db,key,capture})=>{
    const settings=waitMessage(process);
    process.send('ready');
    const config=await settings;
    const client=await MongoClient.connect(process.env.MONGODB_URI);
    const b=client.db(),state=new SyncState(b);
    const pull=()=>pullCollection(b,state,config,'sales');
    const button='#receipt-picker li button';
    async function press(selector){
        await page.waitForSelector(selector,{visible:true});
        await page.focus(selector);
        await key('Enter');
    }
    async function check(amount,scene){
        const [sale]=await db.collection('sales').find({}).toArray();
        assert.equal(sale.sales_total,amount);
        const response=page.waitForResponse(r=>r.url().includes('receipt_picker=true'));
        await press(scene==='initial'?'#browse-receipts':'#receipt-picker form .primary');
        const {data}=await (await response).json();
        assert.equal(data.total,1);
        assert.equal(data.summary.count,1);
        assert.equal(data.summary.currencies[0].total,amount);
        assert.equal(data.list[0].currencyCode,'INR');
        assert.equal(data.summary.currencies[0].currencyCode,'INR');
        await page.waitForFunction((s,n)=>document.querySelector(s)?.innerText.includes(n),{},button,amount+'.00');
        assert.ok((await page.$eval(button,el=>el.innerText)).includes(sale.sales_id));
        await capture(scene);
        await preview(amount,scene);
        console.log('PASS peer',scene,amount);
    }
    async function preview(amount,scene){
        await press(button);
        const frame=await (await page.waitForSelector('#saved-receipt iframe',{visible:true})).contentFrame();
        await frame.waitForSelector('.rd-totals');
        assert.ok((await frame.evaluate(()=>document.body.innerText)).includes(amount+'.00'));
        assert.equal(await page.$('#correct-bill:not([hidden])'),null,'another shift cannot correct this sale');
        await frame.evaluate(()=>document.querySelector('.rd-totals').scrollIntoView({block:'center'}));
        await capture(scene+'-receipt');
        await key('Escape');
        await page.waitForSelector('#saved-receipt:not([open])');
    }
    try{
        await pull();
        const before=await db.collection('sales').findOne({});
        assert.equal(before.items[0].pricing.currency.currencyCode,'INR');
        await press('#find-receipt');
        await check(74,'initial');
        const reconnect=waitMessage(process);
        process.send('disconnected');
        assert.equal(await reconnect,'reconnect');
        const filter='#receipt-picker input[name=number]';
        await page.type(filter,'#'+before.sales_id);
        await check(74,'offline');
        await pull();
        // Sync can update the record while a cashier is reading an older list.
        await preview(34,'after-pull');
        await page.waitForFunction(()=>document.activeElement.matches('#receipt-picker li button') &&
            document.activeElement.innerText.includes('34.00'),{timeout:10000});
        await capture('after-preview');
        const restored=await page.$eval(button,el=>el.innerText);
        assert.match(restored,/34[.]00/);
        assert.equal(await page.$eval(filter,el=>el.value),'#'+before.sales_id);
        assert.match(await page.$eval('#receipt-picker [role=status]',el=>el.innerText),/34[.]00/);
        assert.equal(await page.evaluate(()=>document.activeElement.matches('#receipt-picker li button')),true);
        await check(34,'reconnected');
        const after=await db.collection('sales').findOne({});
        assert.deepEqual(after._id,before._id);
        assert.deepEqual(after.date,before.date);
        assert.ok(after.updated_date>before.updated_date);
        await state.setPullSince('sales',null);
        await pull();
        await check(34,'replayed');
        assert.equal(await db.collection('sales').countDocuments(),1);
    }finally{await client.close();}
};
