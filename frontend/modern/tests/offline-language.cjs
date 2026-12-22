'use strict';
// Exercise the actual built worker and checkout translator in a fresh Chrome profile.
const assert=require('node:assert/strict');
const path=require('node:path');
const {once}=require('node:events');
const puppeteer=require('../../../api/node_modules/puppeteer');
const express=require('../../../api/node_modules/express');

(async()=>{
    const app=express();
    let connected=true;
    app.use((req,res,next)=>{
        if(!connected)return req.socket.destroy();
        res.set('Cache-Control','no-store');
        next();
    });
    app.get('/',(_,res)=>res.send('<!doctype html><html lang="en"><title>Offline language fixture</title></html>'));
    app.get('/api/fixture',(_,res)=>res.json({online:true}));
    app.use(express.static(path.resolve(__dirname,'../../public')));
    const server=app.listen(0,'127.0.0.1');
    let browser;
    try{
        await once(server,'listening');
        browser=await puppeteer.launch({headless:true});
        const page=await browser.newPage();
        await page.goto('http://127.0.0.1:'+server.address().port+'/');
        await page.evaluate(async()=>{
            await navigator.serviceWorker.register('/sw.js');
            await navigator.serviceWorker.ready;
        });
        await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
        const read=()=>page.evaluate(async()=>{
            const {checkoutText}=await import('/script/modern/language.mjs');
            const labels=[];
            for(const code of ['ta','ar']){
                const t=await checkoutText(code,{get:()=>null},'/');
                labels.push(t('lang_browse_receipts','Browse receipts'));
            }
            const online=await fetch('/api/fixture').then(r=>r.ok,()=>false);
            return {labels,online};
        });
        const expected=['ta','ar'].map(code=>require('../../../languages/'+code+'.json').lang_browse_receipts);
        assert.deepEqual(await read(),{labels:expected,online:true});
        await page.waitForFunction(async()=>!!await caches.match('/languages/ta.json') && !!await caches.match('/languages/ar.json'));
        connected=false;
        const lost=await read();
        console.log('Disconnected',lost);
        assert.deepEqual(lost,{labels:expected,online:false});
        assert.equal(await page.evaluate(async()=>!!await caches.match('/api/fixture')),false);
        connected=true;
        assert.deepEqual(await read(),{labels:expected,online:true});
        console.log('PASS language discovery and both translations survive connection loss while API remains network-only');
    }finally{
        if(browser)await browser.close();
        server.close();
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
