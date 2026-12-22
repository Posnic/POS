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

const policyChange=process.env.CHECK_DATE_POLICY==='1' && process.env.CHECK_HISTORICAL_SYNC==='modern';

const gap=process.env.CHECK_DATE_POLICY==='gap' && process.env.CHECK_HISTORICAL_SYNC==='modern';

async function waitMessage(channel){
    const signal=AbortSignal.timeout(120000);
    const [message]=await once(channel,'message',{signal});
    return message;
}

async function pickDate({page,key,capture},minute) {
    const trigger='#sale-time', panel='#sale-time-editor', input=panel+' input';
    const open=async()=>{
        await page.focus(trigger);
        await key('Enter');
        await page.waitForSelector(panel+'[open]',{visible:true});
        assert.ok(await page.$eval(input,el=>el===document.activeElement));
    };
    const choose=async value=>{
        await page.$eval(input,(el,value)=>{
            el.value=value;
            el.dispatchEvent(new Event('input',{bubbles:true}));
            el.dispatchEvent(new Event('change',{bubbles:true}));
        },value);
        await page.click(panel+' .primary');
    };
    await open();
    await choose('2099-12-01T18:00');
    assert.ok(await page.$eval(input,el=>el.validity.rangeOverflow));
    await key('Escape');
    await page.waitForSelector(panel+':not([open])');
    assert.equal(await page.$eval(trigger,el=>el.hasAttribute('data-chosen')),false);
    await open();
    await choose(minute);
    await open();
    assert.equal(await page.$eval(input,el=>el.value),minute);
    await page.click('#sale-time-now');
    assert.equal(await page.$eval(trigger,el=>el.hasAttribute('data-chosen')),false);
    await open();
    await capture('sale-clock');
    const narrow=!process.argv.includes('--electron');
    console.log('Checking date editor themes',narrow?'320px':'desktop');
    if(narrow) await page.setViewport({width:320,height:740,hasTouch:true});
    await require('./correction-themes.cjs')(page,capture,panel,['h2','input','button','.primary'],'clock-');
    if(narrow) await page.setViewport({width:1024,height:768,hasTouch:true});
    await choose(gap?'2024-03-10T02:30':minute);
    await page.waitForSelector(trigger+'[data-chosen]');
    assert.ok(await page.$eval(trigger,(el,zone)=>el.textContent.includes(zone),gap?'America/New_York':'Asia/Kathmandu'));
    assert.ok(await page.$eval(trigger,el=>document.activeElement===el));
    await capture('dated-payment');
    if(gap){
        await page.click('#confirm');
        await page.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.includes('No sale was saved'));
        assert.ok(await page.$eval(trigger,el=>el===document.activeElement));
        assert.ok(await page.$eval('#confirm',el=>el.disabled));
        await capture('date-gap');
        await open();
        await key('Escape');
        await page.waitForSelector(panel+':not([open])');
        assert.ok(await page.$eval('#confirm',el=>el.disabled));
        await open();
        await choose(minute);
        await page.waitForSelector('#confirm:enabled');
        assert.ok(await page.$eval('#cash [role=alert]',el=>!el.textContent));
        await capture('date-corrected');
        console.log('PASS skipped minute rejected, cancellation stays blocked and valid time restores review');
    }
    console.log('PASS selected Modern sale time, rejected future date, cancel, reset and focus',minute);
}

async function revokeDate({page,db,state,capture,key}) {
    const result=await db.collection('branches').updateOne({},{$set:{allow_sale_date_edit:'false'}});
    assert.equal(result.matchedCount,1);
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    await page.click('#confirm');
    const refusal=await (await response).json();
    console.log('Date policy response',refusal.data?.code,refusal.message,refusal.data?.submission_outcome);
    await page.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.length>0 &&
        document.querySelector('#cash [role=alert] button'),{timeout:5000});
    await capture('date-refusal');
    assert.equal(refusal.data.submission_outcome,'not_saved');
    assert.deepEqual(await state('Declined time'),{docs:[],stock:10,logs:0,ledger:0});
    const shift=await db.collection('cashregister').findOne({});
    assert.equal(shift.register_sales?.length || 0,0);
    assert.equal(await page.$eval('#cash-given',el=>el.value),'74.00');
    assert.equal(refusal.data.code,'sale_time_policy');
    assert.ok(await page.$eval('#cash [role=alert] button',el=>el===document.activeElement));
    assert.ok(await page.$eval('#sale-time',el=>el.disabled));
    assert.ok(await page.$eval('#confirm',el=>el.disabled));
    await key('Enter');
    await page.waitForSelector('#confirm:enabled');
    assert.ok(await page.$eval('#cash-given',el=>el===document.activeElement && el.value==='74.00'));
    assert.ok(await page.$eval('#sale-time',el=>el.hidden));
    assert.equal(await db.collection('sales').countDocuments(),0);
    await capture('date-reset');
    assert.ok(await page.$eval('#cash [role=alert]',el=>!el.textContent));
    return Date.now();
}

exports.source=async options=>{
    const express=api('express');
    const {createSyncRouter}=require(path.join(root,'apps/sync-gateway/src/routes/sync'));
    const client=await MongoClient.connect(process.env.MONGODB_URI);
    const a=client.db(),cloud=client.db('history_cloud'),state=new SyncState(a);
    const deviceA=randomUUID(),deviceB=randomUUID();
    let server,child,finished,config;
    const historical=['1','wall','modern'].includes(process.env.CHECK_HISTORICAL_SYNC);
    const checkpoint=new Date(Date.now()-60000);
    const issued=new Date(checkpoint.getTime()-36*3600000);
    issued.setUTCSeconds(0,0);
    let resetAt;
    async function sync(sale){
        if(policyChange){
            assert.ok(+sale.date>=resetAt && +sale.date<=Date.now());
            issued.setTime(+sale.date);
            console.log('PASS confirmed server time after date refusal');
        }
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
        if(historical){
            assert.equal(+sale.date,+issued);
            console.log('Business date before checkpoint',sale.date<checkpoint,'revision after checkpoint',sale.updated_date>checkpoint);
        }
        await pushCollection(a,state,config,'sales');
        const initial=await cloud.collection('sales').findOne({});
        assert.ok(initial,'a newly written sale must cross the previous sales checkpoint');
        assert.equal(initial.sales_total,74);
        if(historical){
            assert.ok(initial.updated_date>checkpoint);
            assert.equal(+initial.date,+issued);
            await pushCollection(a,state,config,'stocklogs');
            const log=await cloud.collection('stocklogs').findOne({});
            assert.ok(log,'the matching stock movement must cross its checkpoint');
            assert.equal(+log.date,+issued);
            assert.ok(log.updated_date>checkpoint);
        }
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
        if(historical){
            // Synthetic date input at the transport boundary. Keep the real
            // billing flow, sale service, database and sync agent in the test.
            for(const name of ['sales','stocklogs'])await state.setPushSince(name,{ts:checkpoint,id:new ObjectId()});
            const {time_zone}=await a.collection('branches').findOne({});
            const input=process.env.CHECK_HISTORICAL_SYNC==='wall'
                ? api('moment-timezone')(issued).tz(time_zone).format('YYYY/MM/DD hh:mm A')
                : new Date(+issued + 345*60000).toISOString().slice(0,-1)+'+05:45';
            console.log('Historical test clock',process.env.CHECK_HISTORICAL_SYNC,time_zone,Intl.DateTimeFormat().resolvedOptions().timeZone);
            if(process.env.CHECK_HISTORICAL_SYNC==='modern'){
                const minute=api('moment-timezone')(issued).tz(time_zone).format('YYYY-MM-DDTHH:mm');
                options.beforePayment=async()=>{
                    await pickDate(options,minute);
                    if(policyChange)resetAt=await revokeDate(options);
                };
            }else await options.page.evaluate(date=>{
                const post=PosnicPro.post;
                PosnicPro.post=function(params,...rest){
                    if(params.url==='sales'){
                        PosnicPro.post=post;
                        params={...params,data:JSON.stringify({...JSON.parse(params.data),date})};
                    }
                    return post.call(this,params,...rest);
                };
            },input);
        }
        await require('./discount-correction.cjs')({...options,sync});
        await pushCollection(a,state,config,'sales');
        if(historical){
            await pushCollection(a,state,config,'stocklogs');
            assert.equal(await cloud.collection('stocklogs').countDocuments(),2);
        }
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
    const historical=['1','wall','modern'].includes(process.env.CHECK_HISTORICAL_SYNC);
    const pull=async()=>{
        await pullCollection(b,state,config,'sales');
        if(historical)await pullCollection(b,state,config,'stocklogs');
    };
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
        if(historical && !policyChange)assert.ok(+before.updated_date-Number(before.date)>35*3600000);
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
        if(historical)await state.setPullSince('stocklogs',null);
        await pull();
        await check(34,'replayed');
        if(historical){
            const logs=await db.collection('stocklogs').find({}).toArray();
            assert.equal(logs.length,2);
            assert.deepEqual(logs.map(row=>row.action).sort(),['Add','subtract']);
            console.log('PASS dated receipt and both movements after reconnect');
        }
        assert.equal(await db.collection('sales').countDocuments(),1);
    }finally{await client.close();}
};
