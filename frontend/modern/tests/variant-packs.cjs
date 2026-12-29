'use strict';
// Isolated picker regression. Synthetic grouped shelf, no payment or service calls.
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
            if(url.pathname==='/')return request.respond({contentType:'text/html',body:'<main class="modern-sale"><section class="shelf"><button>Tea</button></section></main>'});
            if(!/^\/(units|variants)\.mjs$/.test(url.pathname))return request.abort();
            return request.respond({contentType:'text/javascript',
                body:fs.readFileSync(path.join(__dirname,'..',url.pathname.slice(1)))});
        });
        await page.goto('http://localhost/');
        await page.addStyleTag({path:path.join(__dirname,'../../static/style/css/theme-variables.css')});
        await page.addStyleTag({content:fs.readFileSync(path.join(__dirname,'..','sale.css'),'utf8').replace(/^@import.*$/gm,'')});
        await page.evaluate(async()=>{
            const {mountVariants}=await import('/variants.mjs');
            const {mountUnits}=await import('/units.mjs');
            const root=document.querySelector('main');
            const on=(el,type,listener)=>el.addEventListener(type,listener);
            const options={on,locale:'en',money:n=>'₹'+n,number:String,t:(_,fallback)=>fallback,
                signal:new AbortController().signal};
            const unit=mountUnits(root,options);
            let count=2;
            const remaining=item=>item.id==='tea'?1-Math.round(count/3*1e9)/1e9:2;
            const countFor=(item,name)=>item.id==='tea' && name==='Box'?count:0;
            const picker=mountVariants(root,{...options,remaining,countFor,choose:async item=>{
                const chosen=await unit(item,false,remaining,countFor);
                if(chosen?.selectedUnit==='Box')count++;
            }});
            const item={id:'tea',family:'teas',name:'Tea',variant:'Mint',price:30,pickPack:true,baseUnit:'kg',
                fields:['price'],units:[{unit:'Box',factor:1/3,price:10,whole_units:true}]};
            picker.bind(root.querySelector('button'),[item,{...item,id:'black',variant:'Black',fields:['price','stock']}],'Tea');
        });
        const tile='[data-family]', first='.variant-choices button:first-of-type';
        const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:3000});
        const press=key=>page.keyboard.press(key);
        await page.focus(tile);
        await press('Enter');
        await wait(first+':focus');
        const labels=await page.$$eval('.variant-choices button',buttons=>buttons.map(b=>b.textContent));
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,'variant.png')});
        assert.doesNotMatch(labels[0],/Available/);
        assert.match(labels[0],/₹30 \/ kg/);
        assert.match(labels[1],/Available 2 kg/);
        await press('Enter');
        await wait('#unit-options button:nth-child(2):focus');
        await press('Enter');
        await wait(tile+':focus');
        await press('Enter');
        await wait('.variant-choices button:nth-of-type(2):focus');
        assert.ok(await page.$(first+':disabled'));
        await press('Escape');
        await wait(tile+':focus');
        await page.setViewport({width:360,height:640});
        await page.evaluate(()=>{document.documentElement.dir='rtl';});
        await page.hover(tile);
        await wait('#variants[open]');
        assert.ok(await page.$(tile+':focus'));
        await page.click(tile);
        await wait('#variants:modal');
        assert.ok(await page.$eval(first+' span bdi',price=>{
            const amount=document.createRange();
            amount.selectNodeContents(price.firstChild);
            return amount.getBoundingClientRect().right<=price.querySelector('bdi').getBoundingClientRect().left;
        }));
        assert.ok(await page.$eval('#variants',el=>{
            const rect=el.getBoundingClientRect();
            return rect.left>=0 && rect.right<=innerWidth && el.scrollWidth<=el.clientWidth;
        }));
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,'rtl.png')});
        await page.click('#close-family');
        await wait(tile+':focus');
        console.log('Variant pack limit, stock display, price unit and focus passed');
    }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
