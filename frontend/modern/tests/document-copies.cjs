'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const express=require('../../../api/node_modules/express');
const {reconcile}=require('../../../api/src/services/document-summaries');

// The authenticated app runs in a disposable MongoMemoryServer shop.
// Load the independently checked out test services only for this exercise.
exports.exercise=async ({page,db,capture,key,errors,invoices,touch})=>{
    const root=process.env.POSNIC_GATEWAY_ROOT;
    const host=db.client.options.hosts[0].toString();
    assert.match(host,/^127\.0\.0\.1:\d+$/);
    const {MongoClient}=require(require.resolve('mongodb',{paths:[path.join(root,'apps/sync-agent')]}));
    const {createSyncRouter}=require(path.join(root,'apps/sync-gateway/src/routes/sync'));
    const {pullCollection,pushCollection}=require(path.join(root,'apps/sync-agent/src/sync'));
    const {SyncState}=require(path.join(root,'apps/sync-agent/src/state'));
    const client=await MongoClient.connect('mongodb://'+host);
    let server;
    try{
        const {_id:branch_id,license}=await db.collection('branches').findOne({});
        const newId=()=>new branch_id.constructor();
        const kind=invoices?'invoice':'quote',name=kind+'s',lane='document_summaries';
        const number=i=>(invoices?'INV':'QUO')+'-'+String(i).padStart(6,'0');
        const panel='#'+kind+'-browser',input='#'+kind+'-query',row=panel+' .qb-rows button';
        const {visible,press,search,rows,evaluateBounds,themes}=require('./document-browser.cjs')({
            page,key,touch,capture,panel,input,row
        });
        const source=db.client.db(invoices?'issuer':'cloud');
        await db.client.db('cloud').collection('branches').insertOne({_id:branch_id,license});
        const app=express();
        app.use(express.json());
        app.use((req,res,next)=>{
            const id=req.get('authorization')?.slice(7);
            if(!['issuer','peer'].includes(id))return res.sendStatus(401);
            req.device={tenantDb:'cloud',deviceId:id,branches:[String(branch_id)]};
            next();
        });
        app.use('/v1/sync',createSyncRouter(client));
        server=app.listen(0,'127.0.0.1');
        await new Promise(resolve=>server.once('listening',resolve));
        const args=(id,database)=>[database,new SyncState(database),{
            gatewayUrl:'http://127.0.0.1:'+server.address().port,deviceToken:id
        },lane];
        async function sync(){
            await reconcile(source,name);
            if(invoices)await pushCollection(...args('issuer',client.db('issuer')));
            await pullCollection(...args('peer',client.db(db.databaseName)));
        }
        const records=Array.from({length:15},(_,i)=>({
            _id:newId(),branch_id,license,[kind+'_id']:number(i),
            created_date:new Date(Date.UTC(2026,1,1+i,10)),status:invoices?'unpaid':'open',total:100+i,
            customer_name:'Private fixture',share:{key:'private'},items:[{item_name:'private'}],
        }));
        await source.collection(name).insertMany(records);
        await sync();
        const copy=await db.collection(lane).findOne({number:number(0)});
        assert.ok(copy);
        await db.collection(lane).insertMany([{license:newId()},{branch_id:newId()},{deleted:true},{_syncMeta:undefined}]
            .map((extra,i)=>{
                const entry={...copy,_id:name+':'+newId(),number:'HIDDEN-'+i,...extra};
                if(!entry._syncMeta)delete entry._syncMeta;
                return entry;
            }));
        const check=body=>page.evaluate(({body,invoices})=>new Promise(resolve=>PosnicPro.post({
            url:invoices?'sales/modern/invoices':'sales/modern/quotations',data:JSON.stringify(body),quietStatuses:[403,404,422]
        },data=>resolve({data}),xhr=>resolve({status:xhr.status}))),{body,invoices});
        await visible('#saved-'+name);
        await page.click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        if(touch){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
        const before=await cart();
        await press('#saved-'+name);
        await page.waitForSelector(panel+' [id$="-retry"]:not([hidden]),'+panel+' .qb-source:not([hidden])');
        if(await page.$(panel+' [id$="-retry"]:not([hidden])'))await press('#'+kind+'-retry');
        const remote=panel+' [data-source=copies]',local=panel+' [data-source=local]';
        await visible(remote);
        const lang=await page.evaluate(()=>document.documentElement.lang);
        if(['ar','ta'].includes(lang)){
            const pack=require('../../../languages/'+lang+'.json');
            assert.equal(await page.$eval(remote,el=>el.textContent),pack.lang_document_copies);
        }
        const opposite=await page.evaluate(invoices=>new Promise(resolve=>PosnicPro.post({
            url:invoices?'sales/modern/quotations':'sales/modern/invoices',data:JSON.stringify({copies:true}),quietStatuses:[403]
        },()=>resolve(200),xhr=>resolve(xhr.status))),invoices);
        assert.equal(opposite,403,'Disabled document feature is forbidden');
        assert.equal((await check({copies:true,search:'HIDDEN'})).data.rows.length,0);
        for(const doc of await db.collection(lane).find({number:/^HIDDEN/}).toArray())
            assert.equal((await check({copies:true,id:doc._id})).status,404);
        assert.equal((await check({id:copy._id})).status,404);
        const payload=await check({copies:true,id:copy._id});
        assert.deepEqual(Object.keys(payload.data).sort(),['changed','copy','id','number','status','total']);
        assert.equal((await check({copies:true,search:'.*'})).data.rows.length,0);
        assert.equal((await check({copies:true,from:'2026-02-14',sort:'total_asc'})).data.rows[0].number,number(13));
        await press(remote);
        await rows(12);
        await evaluateBounds();
        assert.ok(await page.$(panel+' .qb-summary[hidden]'));
        if(touch)assert.ok(await page.$eval(input,el=>el.clientWidth>=245),'Full-width search');
        await capture('copies');
        await press(panel+' footer button:last-of-type');
        await rows(3);
        await search('#'+number(0));
        await rows(1);
        assert.equal(await page.$eval(row+' bdi',el=>el.innerText),number(0));
        const total=await page.$eval(row+' strong',el=>el.innerText);
        await page.focus(row);
        await key('Enter');
        const detail=panel+' .qb-detail';
        await visible(detail+' h3');
        assert.equal(await page.$(detail+' button'),null);
        assert.doesNotMatch(await page.$eval(detail,el=>el.innerText),/private|walk-in/i);
        await themes('read-only',['.qb-detail small','.qb-detail strong']);
        await source.collection(name).updateOne({_id:records[0]._id},{$set:{total:320}});
        await sync();
        await key('Escape');
        await rows(1);
        await page.waitForFunction((s,old)=>document.activeElement===document.querySelector(s) &&
            document.activeElement.querySelector('strong').innerText!==old,{},row,total);
        assert.equal((await check({copies:true,id:copy._id})).data.total,320);
        await press(row);
        await visible(detail+' h3');
        await source.collection(name).deleteOne({_id:records[0]._id});
        await sync();
        await key('Escape');
        await page.waitForFunction(s=>document.activeElement===document.querySelector(s),{},input);
        await rows(0);
        assert.equal((await check({copies:true,id:copy._id})).status,404);
        await capture('deleted');
        await press(local);
        await page.waitForFunction(s=>document.querySelector(s).value==='',{},input);
        await key('Escape');
        assert.equal(await cart(),before);
        for(const collection of [name,'sales','stocklogs','transactions'])
            assert.equal(await db.collection(collection).countDocuments(),0,collection);
        assert.deepEqual(errors,[]);
        console.log('PASS',name,'read-only peer, scope, paged search, refreshed total, deletion, focus and cart');
    }finally{
        server?.close();
        await client.close();
    }
};
