const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const puppeteer=require('../../../api/node_modules/puppeteer');

test('early Enter belongs to one active weight and verified price',async t=>{
    const browser=await puppeteer.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage();
    page.setDefaultTimeout(3500);
    await page.setRequestInterception(true);
    page.on('request',request=>{
        const name=new URL(request.url()).pathname.slice(1);
        if(!name)return request.respond({contentType:'text/html',body:'<main></main>'});
        if(!['weight.mjs','units.mjs'].includes(name))return request.abort();
        return request.respond({contentType:'text/javascript',body:fs.readFileSync(path.join(__dirname,'..',name))});
    });
    await page.goto('http://127.0.0.1/');
    await page.evaluate(async()=>{
        const {mountWeight}=await import('/weight.mjs');
        const signal=new AbortController().signal;
        const scale={
            isAvailable:()=>true,
            startMonitoring(fn){window.reading=fn;return ()=>{window.reading=null;};}
        };
        const measure=mountWeight(document.querySelector('main'),{
            scale,on:(el,type,fn)=>el.addEventListener(type,fn),signal,locale:'en',digits:2,
            money:n=>n.toFixed(2),remaining:()=>2,
            price:(_,qty)=>new Promise((resolve,reject)=>window.pending.push({qty,resolve,reject}))
        });
        window.begin=()=>{
            window.result='open';
            window.pending=[];
            measure({name:'Rice',price:400,selectedUnit:'kg'}).then(q=>window.result=q??'cancelled');
            document.querySelector('#manual').click();
        };
    });
    const key=k=>page.keyboard.press(k);
    const enter=async()=>{
        await page.keyboard.type('0.3');
        await key('Enter');
    };
    const reply=(n=0,value=120)=>page.evaluate((index,price)=>{
        const call=window.pending[index];
        if(price===null)call.reject(Error('offline'));
        else call.resolve(price);
    },n,value);
    const result=()=>page.evaluate(()=>window.result);
    const open=()=>page.evaluate(()=>window.begin());
    const cancel=async()=>{
        await key('Escape');
        await page.waitForFunction(()=>window.result==='cancelled');
    };
    await open();
    await enter();
    await key('Enter');
    assert.deepEqual(await page.evaluate(()=>window.pending.map(p=>p.qty)),[0.3]);
    assert.equal(await result(),'open');
    await reply();
    assert.equal(await result(),0.3);

    await open();
    await enter();
    await page.keyboard.type('5');
    await reply();
    await page.waitForFunction(()=>window.pending.length===2);
    await reply(1,140);
    assert.equal(await result(),'open');
    await key('Enter');
    assert.equal(await result(),0.35);

    await open();
    await enter();
    await cancel();
    await reply();
    assert.equal(await result(),'cancelled');

    await open();
    await enter();
    await key('Tab');
    await reply();
    assert.equal(await result(),'open');
    await cancel();

    await open();
    await enter();
    await reply(0,null);
    await page.click('#retry-weight');
    await page.waitForFunction(()=>window.pending.length===2);
    await reply(1);
    assert.equal(await result(),'open');
    await cancel();

    await open();
    await page.focus('#requested');
    await page.keyboard.type('100');
    await page.focus('#measured');
    await enter();
    await reply(0,400);
    await reply(1);
    assert.equal(await result(),'open');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'set-weight');
    await key('Enter');
    assert.equal(await result(),0.3);

    await open();
    await enter();
    await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,2600)));
    await reply();
    assert.equal(await result(),'open');
    await cancel();

    await open();
    await page.click('#scale');
    await page.evaluate(()=>window.reading(0.3));
    await key('Enter');
    await page.evaluate(()=>window.reading(0.45));
    await reply();
    await page.waitForFunction(()=>window.pending.length===2);
    await reply(1,180);
    assert.equal(await result(),'open');
    await key('Enter');
    assert.equal(await result(),0.45);

    await open();
    await page.click('#scale');
    await page.evaluate(()=>window.reading(0.3,150));
    await key('Enter');
    await page.waitForFunction(()=>!document.querySelector('#measured').value);
    await reply();
    assert.equal(await result(),'open');
    assert.equal(await page.$eval('#set-weight',button=>button.disabled),true);
    await cancel();
});
