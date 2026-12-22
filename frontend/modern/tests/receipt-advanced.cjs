'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,press,themes,capture}){
    async function choose(name){
        const id=await page.$eval('#rb-list',(el,name)=>[...el.options].find(o=>o.text.includes(name))?.value,name);
        assert.ok(id,name);
        await page.select('#rb-list',id);
    }
    async function sample(){
        const frame=await (await page.$('#receipt-editor iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="112"]',{timeout:5000});
        return frame.evaluate(()=>document.body.innerText);
    }
    assert.equal(await page.$eval('#re-interstate',el=>el.offsetWidth),0,'No IGST selection on a non-Indian sample');
    await press('#re-brand summary');
    await page.type('#re-brand-text','Market & Co');
    await press('#re-brand-show');
    assert.doesNotMatch(await sample(),/Market & Co/);
    await press('#re-undo');
    assert.match(await sample(),/Market & Co/);
    await capture('branding');
    await press('#re-brand summary');
    await press('#re-blocks summary');
    await choose('Store details');
    await page.type('#rb-nameText','Bakery & Cafe');
    await press('#rb-showName');
    const mark=()=>page.$eval('#rb-showName',el=>getComputedStyle(el,'::before').content);
    assert.equal(await mark(),'none');
    assert.doesNotMatch(await sample(),/Bakery & Cafe/);
    await press('#rb-showName');
    assert.match(await sample(),/Bakery & Cafe/);
    assert.notEqual(await mark(),'none');
    await themes('store',['#rb-nameText','#rb-showName','#rb-addressText']);
    await choose('Receipt details');
    await page.select('#rb-dateFormat','ymd');
    await page.select('#rb-timeFormat','24h');
    assert.match(await sample(),/20[0-9]{2}-[0-9]{2}-[0-9]{2}/);
    await page.select('#rb-timeFormat','none');
    await capture('date');
    await choose('Totals');
    assert.match(await sample(),/Card/);
    await press('#rb-showPaymentMethod');
    assert.doesNotMatch(await sample(),/Card/);
    await press('#rb-showPaymentMethod');
    assert.match(await sample(),/Card/);
    await page.select('#rb-taxDisplay','hidden');
    const hidden=await sample();
    assert.doesNotMatch(hidden,/Subtotal/i);
    assert.match(hidden,/47[.]25/);
    await page.select('#rb-taxDisplay','total');
    assert.match(await sample(),/47[.]25/);
    await capture('tax');
    await press('#re-blocks summary');
};
