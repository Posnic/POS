'use strict';
const assert=require('node:assert/strict');

module.exports=async function({page,db,touch,key,capture,state}){
    const closed=process.env.CHECK_SALE_CONFIRMATION==='closed';
    const language=process.env.POSNIC_TEST_HOLD_LANG||'_english';
    const pack=require('../../../languages/'+language+'.json');
    const saleResponse=()=>page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    const confirm=async()=>{
        await page.waitForSelector('#confirm:enabled',{visible:true});
        const next=saleResponse();
        if(touch)await page.tap('#confirm');
        else {await page.focus('#confirm');await key('Enter');}
        return next;
    };
    await key('F9');
    await page.waitForSelector('#confirm:enabled',{visible:true});
    await page.focus('#cash-given');
    await page.$eval('#cash-given',e=>e.select());
    await page.keyboard.type('50');
    await capture('change');
    const first=await confirm();
    assert.equal(first.status(),503);
    await page.waitForFunction(text=>document.querySelector('#confirm').innerText===text,{},pack.lang_modern_retry_sale);
    await capture('uncertain');
    const later=process.env.CHECK_SALE_CONFIRMATION==='linked-closed';
    if(later) {
        const result=await db.collection('cashregister').updateOne({register_status:'Opened'},{$set:{register_status:'Closed'}});
        assert.equal(result.modifiedCount,1);
    }
    const retry=await confirm();
    const result=await retry.json();
    const original=JSON.parse(first.request().postData()),repeated=JSON.parse(retry.request().postData());
    assert.ok(original.idempotencyKey);
    assert.deepEqual(repeated,original);
    assert.equal(result.data.duplicate,true);
    await page.waitForFunction(()=>!document.querySelector('#cash').open);
    await capture('saved');
    const answer=await state('Recovered');
    const register=await db.collection('cashregister').findOne({});
    assert.equal(answer.docs.length,1);
    assert.equal(answer.stock,9);
    assert.equal(answer.logs,1);
    assert.equal(register.register_status,closed||later?'Closed':'Opened');
    assert.equal(register.register_sales.length,closed?0:1);
    const status=await page.$eval('#receipt-status',el=>el.textContent);
    console.log('Recovered register review',!!result.data.register_review_required,'message',status);
    assert.equal(!!result.data.register_review_required,closed);
    assert.equal(status.includes(pack.lang_register_sale_review),closed);
    assert.ok(status.includes(pack.lang_modern_recorded));
    assert.ok(status.includes(pack.lang_cash));
    assert.ok(status.includes(pack.lang_captain_change_to_return));
    assert.match(status,/(10|١٠|௧௦)[.,٫](00|٠٠|௦௦)/);
    assert.equal(await page.$$eval('#receipt-status .register-warning',nodes=>nodes.length),closed?1:0);
    assert.ok(status.includes(answer.docs[0].sales_id));
    console.log('PASS one bill, one stock movement, unchanged retry, checked drawer, change and localized confirmation');
};
