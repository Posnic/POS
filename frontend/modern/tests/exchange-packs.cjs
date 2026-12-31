'use strict';
// Isolated picker regression. The replacement lookup is synthetic. No settlement endpoint.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const puppeteer=require('puppeteer');

async function run(){
    const browser=await puppeteer.launch({headless:true});
    try{
        const page=await browser.newPage();
        await page.setRequestInterception(true);
        page.on('request',request=>{
            const url=new URL(request.url());
            if(url.origin!=='http://localhost')return request.abort();
            if(url.pathname==='/')return request.respond({contentType:'text/html',body:'<main></main>'});
            if(!/^\/(units|exchange|weight|approval)\.mjs$/.test(url.pathname))return request.abort();
            return request.respond({contentType:'text/javascript',
                body:fs.readFileSync(path.join(__dirname,'..',url.pathname.slice(1)))});
        });
        await page.goto('http://localhost/');
        await page.evaluate(async()=>{
            const {mountExchange}=await import('/exchange.mjs');
            const {mountUnits}=await import('/units.mjs');
            const root=document.querySelector('main');
            const on=(el,type,listener)=>el.addEventListener(type,listener);
            const options={on,locale:'en',money:String,t:(_,fallback)=>fallback,digits:2};
            const choose=mountUnits(root,options);
            const item={id:'tea',pickPack:true,name:'Tea',available:1,baseUnit:'kg',price:30,
                units:[{unit:'Box',factor:1/3,price:10,whole_units:true}]};
            const exchange=mountExchange(root,{...options,client:{replacements:async()=>[item],
                previewExchange:async(_,draft)=>{window.draft=draft;throw Error('Stop before settlement');}},
                pickUnit:(product,stock,countFor)=>choose(product,false,stock,countFor)});
            exchange.open({id:'original'},{number:'T-1',amount:10});
        });
        const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:4000});
        const plus='#exchange .replacements button:last-child';
        const minus='#exchange .replacements button:first-child';
        const search='#exchange input[type=search]';
        for(const remaining of [3,1]){
            await page.type(search,'Tea');
            await wait('#exchange .matches button:enabled');
            await page.click('#exchange .matches button');
            const box='#unit-options button:nth-child(2):enabled';
            await wait(box);
            assert.ok((await page.$eval(box,el=>el.innerText)).includes('Available '+remaining));
            await page.click(box);
            await wait(plus);
            if(remaining===3)await page.click(plus);
        }
        assert.ok(await page.$(plus+':disabled'));
        await page.click(minus);
        await wait(plus+':enabled');
        await page.click(plus);
        assert.ok(await page.$(plus+':disabled'));
        await page.click('#exchange .primary');
        await page.waitForFunction(()=>window.draft);
        const [line]=await page.evaluate(()=>window.draft.items);
        assert.equal(line.item_quantity,3);
        assert.equal(line.item_unit,'Box');
        assert.match(line.line_id,/^pack_/);
        assert.deepEqual(line.counter_pack,{base:'kg',factor:1/3});
        console.log('Replacement picker passed, three boxes consume exactly one kilogram');
    }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
