'use strict';
const assert=require('node:assert/strict');

module.exports=async function audit({page,db,sale,touch,key,capture,press,state}){
    await db.collection('branches').updateOne({_id:sale.branch_id},{$set:{allow_payment_correction:true}});
    await db.collection('payment_method').insertOne({branch_id:sale.branch_id,license:sale.license,
        payment_field:'Card',payment_value:'Card',enabled:true,updated_date:new Date()});
    // Record the correction through the same authenticated API Classic uses.
    const record=await page.evaluate(async id=>{
        const url='sales/payment-correction/'+id;
        const review=await new Promise((ok,fail)=>PosnicPro.get({url},ok,xhr=>fail(Error(String(xhr.status)))));
        const input={revision:review.revision,requestId:crypto.randomUUID(),reason:'Mixed payment missed',
            payments:[{method:'Cash',amount:15.25},{method:'Card',amount:24.75}]};
        const save=()=>new Promise((ok,fail)=>PosnicPro.post({url,data:JSON.stringify(input),processData:false},
            ok,xhr=>fail(Error(String(xhr.status)+' '+xhr.responseJSON?.message))));
        await save();
        return save();
    },String(sale._id));
    assert.equal(record.saved,true);
    const before=await state('After correction and replay');
    assert.equal(before.docs.length,1);
    assert.equal(before.docs[0].payment_corrections.length,1);
    assert.equal(before.docs[0].sales_total,40);
    assert.equal(before.stock,9);
    const register=await db.collection('cashregister').findOne({});
    assert.equal(register.register_sales.length,1);
    assert.deepEqual(register.register_sales[0].multi_payment,{Cash:15.25,Card:24.75});
    const reply=page.waitForResponse(r=>r.url().includes('/sales/modern/receipt/'+sale._id));
    if(touch)await press('#receipt-status button');
    else{
        await press('#find-receipt');
        await press('#browse-receipts');
        await press('#receipt-picker li button');
    }
    const result=await (await reply).json();
    assert.equal(result.audit.entries.length,1);
    assert.equal(result.data.payment_corrections,undefined);
    assert.equal(result.audit.entries[0].fingerprint,undefined);
    assert.equal(result.audit.entries[0].actorId,undefined);
    await press('#receipt-audit summary');
    await page.waitForSelector('#receipt-audit[open] li',{visible:true});
    const text=await page.$eval('#receipt-audit',panel=>panel.innerText);
    for(const term of ['INR','Mixed payment missed','Cash','Card','15.25','24.75','40.00']) assert.ok(text.includes(term),text);
    await page.$eval('#receipt-audit',el=>el.scrollIntoView({block:'center'}));
    await capture('audit');
    const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
    await frame.waitForSelector('.rd-totals');
    const receipt=await frame.evaluate(()=>document.body.innerText);
    assert.doesNotMatch(receipt,/Mixed payment missed/);
    assert.match(receipt,/24\.75/);
    if(touch){
        await page.setViewport({width:320,height:720,hasTouch:true});
        await require('./correction-themes.cjs')(page,capture,'#receipt-audit',
            ['summary','time','li>bdi','dt','dd bdi'],'audit-');
    }
    await key('Escape');
    await page.waitForFunction(()=>!document.querySelector('#saved-receipt').open);
    assert.equal(await page.$eval('#receipt-audit',el=>el.textContent),'');
    assert.deepEqual(await state('After audit'),before);
    assert.deepEqual(await db.collection('cashregister').findOne({}),register);
    console.log('PASS payment history after replay, correct split, no private note printed, no drawer or sale change');
};
