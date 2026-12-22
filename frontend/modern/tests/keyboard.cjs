// Run in a fresh Node process from the repository root.
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('../../../api/node_modules/puppeteer');
const express = require('../../../api/node_modules/express');
const desktop = process.argv.includes('--electron');
const client=desktop?'electron':'chrome';
async function test(shop, origin) {
    const browser = await puppeteer.launch(desktop ? {
        executablePath: require('electron'), headless: false, ignoreDefaultArgs: true,
        args: [path.join(__dirname, 'window.cjs'), '--remote-debugging-port=0'],
        waitForInitialPage: false
    } : { headless: true });
    try {
        console.log(client, await browser.version());
        const target = await browser.waitForTarget(t => t.type() === 'page');
        const page = await target.page();
        // The offscreen Electron test host has no OS-level active window.
        if (desktop) await page.emulateFocusedPage(true);
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
        await page.exposeFunction('preview', shop.preview);
        await page.exposeFunction('pay', async (...args)=>{
            await shop.pay(...args);
            const sale=await shop.db.collection('sales').findOne({},{sort:{_id:-1}});
            return {_id:String(sale._id),sale_number:sale.sales_id};
        });
        await page.setViewport({width:1366,height:768});
        await page.goto(origin);
        await page.evaluate(async (catalog,customers,remote)=>{
            const {mountSale}=await import('/modern/new-sale.mjs');
            window.prints=[];
            window.dispose=mountSale(document.querySelector('main'),{
                shop:'Willow Café',registerName:'Till 01',locale:'en-IN',currency:'INR',catalog,customers,
                products:remote ? term=>new Promise(resolve=>{
                    (window.queries??=[]).push(term);
                    window[term]=()=>resolve(catalog.filter(item=>item.sku===term));
                }) : undefined,
                preview,pay,readReceipt:async id=>{window.prints.push(id);throw Error('Simulated offline printer');},
                findCustomers:async()=>customers,createCustomer:async()=>{},customerFields:['phone'],
                classic:()=>window.dispose(),lookup:async code=>catalog.filter(i=>i.sku===code),
                loadDenominations:async()=>[500,200,100,50,20,10,5,2,1],
                keyboardActions:[{target:'sale.actions.v1',id:'wrap',label:'Gift wrapping',invoke:()=>{window.wrapped=true;}}],
                bindings:window.createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'],{get:key=>key})
            });
        },shop.catalog,shop.customers,process.argv.includes('--remote-search'));
        const press=key=>page.keyboard.press(key);
        const shot=async name=>{
            if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,client+'-'+name+'.png')});
        };
        const ready=()=>page.waitForSelector('#kb-save:enabled');
        const tabTo=async selector=>{
            for(let i=0;i<70;i++){
                if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
                await press('Tab');
            }
            throw Error('Cannot tab to '+selector);
        };
        await tabTo('.layout-choice');
        await press('ArrowDown');
        await press('F2');
        const scan=async code=>{
            await page.keyboard.type(code,{delay:35});
            await press('Enter');
            await ready();
        };
        const chord=async(mod,key)=>{
            await page.keyboard.down(mod);
            await press(key);
            await page.keyboard.up(mod);
        };
        const empty=()=>page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
            document.activeElement.id==='product-query');
        if(process.argv.includes('--remote-search')){
            const queries=await page.evaluate(()=>{
                const input=document.querySelector('#product-query');
                for(const code of ['P0','P1']){
                    input.value=code;
                    input.dispatchEvent(new Event('input',{bubbles:true}));
                    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
                }
                return window.queries;
            });
            assert.deepEqual(queries,['P0','P1']);
            await page.evaluate(()=>window.P1());
            await ready();
            await page.evaluate(()=>window.P0());
            await new Promise(resolve=>setTimeout(resolve,180));
            assert.deepEqual(await page.evaluate(()=>window.queries),queries);
            assert.equal(await page.$$eval('.lines > *',rows=>rows.length),1);
            assert.match(await page.$eval('.lines',el=>el.innerText),/Cinnamon Roll/);
            assert.deepEqual(errors,[]);
            console.log('Immediate submission, stale response and duplicate lookup guards passed');
            return;
        }
        const cadence=process.argv.includes('--one-per-second');
        if(cadence || process.argv.includes('--minute')){
            const timings=[];
            const started=performance.now();
            let count=0;
            while(cadence ? count<60 : performance.now()-started<59000){
                if(cadence)await new Promise(resolve=>setTimeout(resolve,Math.max(0,started+count*1000-performance.now())));
                const begin=performance.now();
                await scan(count%2?'P1':'P0');
                if(count%3===2)await scan('P3');
                const priced=performance.now();
                if(count%2)await press('F7');
                else await chord('Shift','F9');
                await empty();
                const done=performance.now();
                timings.push({input:priced-begin,commit:done-priced,total:done-begin});
                assert.ok(done-started<60000);
                count++;
                if(!cadence)await new Promise(resolve=>setTimeout(resolve,850));
            }
            await new Promise(resolve=>setTimeout(resolve,Math.max(0,60000-performance.now()+started)));
            const elapsed=performance.now()-started;
            const orders=await shop.db.collection('sales').find().sort({_id:1}).toArray();
            assert.equal(orders.length,count);
            const requests=await page.evaluate(()=>window.prints);
            assert.deepEqual(requests,orders.filter((_,i)=>i%2).map(sale=>String(sale._id)));
            for(const [i,sale] of orders.entries())assert.equal(Number(sale.sales_total),(i%2?60:40)+(i%3===2?70:0));
            const logs=await shop.db.collection('stocklogs').countDocuments();
            assert.equal(logs,count+Math.floor(count/3));
            assert.deepEqual(errors,[]);
            const stats={};
            for(const key of ['input','commit','total']){
                const samples=timings.map(entry=>entry[key]).sort((a,b)=>a-b);
                stats[key]={p50:samples[Math.ceil(count*.5)-1],p95:samples[Math.ceil(count*.95)-1],max:samples[count-1]};
            }
            console.log(JSON.stringify({cadence,elapsed,count,requests:requests.length,logs,errors,stats}));
            return;
        }
        await shot('empty');
        await page.keyboard.type('P');
        await press('ArrowDown');
        await press('ArrowDown');
        assert.match(await page.evaluate(()=>document.activeElement.innerText),/Cinnamon Roll/);
        await shot('results');
        await press('ArrowUp');
        await press('Enter');
        await ready();
        await shot('first');
        await scan('P1');
        await scan('P3');
        await shot('sale');
        await require('./keyboard-colour.cjs')(page,shot);
        await page.click('.lines>div:first-child .line-heading b');
        assert.ok(await page.$('.lines>div:first-child[data-current] [role=spinbutton]:focus'));
        await page.hover('.lines>div:last-child');
        assert.ok(await page.$('.lines>div:first-child[data-current]'));
        const customerDelta=await page.evaluate(()=>{
            const center=id=>{const r=document.querySelector(id).getBoundingClientRect();return r.top+r.height/2;};
            return Math.abs(center('#choose-customer')-center('#new-customer'));
        });
        assert.ok(customerDelta<1);
        await page.select('.layout-choice','modern');
        assert.ok(await page.$('.keyboard-sale[data-view=modern]'));
        assert.ok(await page.$eval('.shelf button',b=>b.getBoundingClientRect().width>0));
        await tabTo('.layout-choice');
        await press('Home');
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),3);
        assert.ok(!await page.$('.keyboard-sale'));
        await tabTo('.layout-choice');
        await press('ArrowDown');
        await press('F2');
        await ready();
        await chord('Alt','/');
        await tabTo('#edit-keys');
        await press('Enter');
        await press('End');
        await page.waitForSelector('#key-choice');
        const selectAction=async id=>{
            await tabTo('#key-action');
            await press('Home');
            const index=await page.$eval('#key-action',(el,id)=>[...el.options].findIndex(o=>o.value===id),id);
            assert.ok(index>=0);
            for(let i=0;i<index;i++)await press('ArrowDown');
            await press('Tab');
        };
        await selectAction('page:keyboard-sale.ext-wrap');
        await press('F6');
        assert.ok(await page.$eval('#key-save',e=>e.disabled));
        await chord('Alt','w');
        await tabTo('#key-save');
        await press('Enter');
        await press('Escape');
        await chord('Alt','w');
        assert.equal(await page.evaluate(()=>window.wrapped),true);
        await press('F2');
        await page.setViewport({width:1024,height:768});
        await shot('small');
        await page.setViewport({width:1366,height:768});
        await press('ArrowUp');
        const selected=()=>page.$eval('.lines [data-current] [role=spinbutton]',el=>el.getAttribute('aria-label'));
        assert.equal(await selected(),'Quantity for Cinnamon Roll');
        await press('ArrowDown');
        assert.equal(await selected(),'Quantity for Danish Pastry');
        await press('ArrowUp');
        for(const key of ['ArrowRight','+','ArrowLeft','-','NumpadAdd','NumpadSubtract'])await press(key);
        await ready();
        assert.equal(await page.$eval('.lines [data-current] [role=spinbutton]',el=>el.textContent),'1');
        await page.keyboard.type('18');
        assert.equal(await page.$eval('#quantity-value',el=>el.value),'18');
        await shot('replace');
        await press('Enter');
        await page.waitForFunction(expected=>document.querySelector('.lines [data-current] [role=spinbutton]')?.textContent===expected &&
            document.activeElement.id==='product-query' && document.querySelector('#kb-save:enabled'),{},'18');
        await chord('Alt','y');
        await page.keyboard.type('0');
        await press('Enter');
        await page.waitForSelector('#quantity-value[aria-invalid=true]');
        await press('Escape');
        await page.waitForSelector('#ask-quantity:not([open])');
        await press('F2');
        await press('Enter');
        await page.keyboard.type('2');
        await press('Enter');
        await page.waitForFunction(expected=>document.querySelector('.lines [data-current] [role=spinbutton]')?.textContent===expected &&
            document.activeElement.id==='product-query' && document.querySelector('#kb-save:enabled'),{},'2');
        await shot('edited');
        await press('F9');
        await page.waitForSelector('#cash[open]');
        await tabTo('#cash-count summary');
        await press('Enter');
        await page.waitForSelector('#cash-count input');
        await press('Tab');
        await press('1');
        await shot('count');
        assert.equal(await page.$eval('#cash-given',e=>e.value),'500.00');
        assert.match(await page.$eval('#change-result',e=>e.textContent),/270/);
        await press('x');
        assert.ok(await page.$eval('#confirm',e=>e.disabled));
        await press('Backspace');
        await press('Enter');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
        await press('Enter');
        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount);
        await empty();
        await shot('saved');
        assert.equal(await shop.db.collection('sales').countDocuments(),1);
        assert.equal(Number((await shop.db.collection('sales').findOne()).sales_total),230);
        await scan('P0');
        await press('F7');
        await press('F7');
        await empty();
        await page.waitForFunction(()=>window.prints.length===1);
        assert.equal(await shop.db.collection('sales').countDocuments(),2);
        console.log('2 sales, quantity, count, invalid cash, print request and repeat guard passed');
        assert.deepEqual(errors,[]);
    }catch(error){
        const [page]=await browser.pages();
        console.log(await page?.evaluate(()=>[document.activeElement.id,document.body.innerText.slice(0,500)]));
        if(process.env.BOARD)await page?.screenshot({path:path.join(process.env.BOARD,'debug.png')});
        throw error;
    }finally{await browser.close();}
}

async function run() {
    const shop = await require('./shop.cjs').open();
    const app = express();
    app.get('/', (_, res) => res.send(`<!doctype html><html lang="en"><meta charset="utf-8">
        <link rel="stylesheet" href="/static/style/css/theme-variables.css">
        <link rel="stylesheet" href="/modern/sale.css">
        <body style="margin:0"><main></main>
        <script src="/static/script/js/jquery.min.js"></script>
        <script>window.PosnicPro = {}; localStorage.setItem('posnic_theme_settings', JSON.stringify({preset:'comfort',overrides:{}}));</script>
        <script src="/static/script/js/core/till-keys.js"></script><script src="/static/script/js/core/themeManager.js"></script>`));
    app.use('/modern', express.static(path.resolve(__dirname, '..')));
    app.use('/static', express.static(path.resolve(__dirname, '../../static')));
    const server = app.listen(0, '127.0.0.1');
    try {
        await require('node:events').once(server, 'listening');
        await test(shop, 'http://127.0.0.1:' + server.address().port);
    } finally {
        server.close();
        await shop.close();
    }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
