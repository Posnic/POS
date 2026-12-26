'use strict';
const assert=require('node:assert/strict');

module.exports=async function chargeFlow(page,{db,origin}){
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };

    const taxId=new branch._id.constructor();
    await db.collection('grouptax').insertOne({_id:taxId,branch_id:branch._id,license:branch.license,name:'Service tax',rate:5});
    async function configure(enabled){
        await db.collection('branches').updateOne({_id:branch._id},{$set:{
            custom_charges_enable:enabled,default_tax:taxId,staff_tips_enable:false,module_marketing_enable:false
        }});
        await page.reload({waitUntil:'domcontentloaded'});
        await wait('#choose-customer');
    }
    await configure(false);
    assert.equal(await page.$('#charges'),null);
    await configure(true);
    await page.select('.layout-choice','keyboard');
    await wait('.keyboard-sale');
    const due=async value=>page.waitForFunction(text=>document.querySelector('.total output')?.innerText.includes(text) &&
        !document.querySelector('#kb-save').disabled,{timeout:12000},value);
    async function scan(){
        await press('F2');
        if(branch.sales_team_enable){
            await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
            await press('Enter');
            await wait('.seller-trigger.assigned');
            await wait('#product-query:focus');
        }
        await page.keyboard.sendCharacter('Croissant');
        await press('Enter');
        await due('40.00');
    }

    await scan();
    assert.ok(await page.$('.kb-extra:not([open]) #charges'));
    await page.focus('.kb-extra summary');
    await press('ArrowDown');
    await wait('#charges:focus');
    await press('Enter');
    await wait('#charge-name:focus');
    await wait('#sale-charges .charge-tax:not([hidden])');
    await page.keyboard.type('Delivery');
    await press('Tab');
    await page.keyboard.type('5');
    await press('Tab');
    await press('Space');
    await press('Tab');
    await press('Enter');
    await wait('#sale-charges .primary:enabled');
    await snap('charge-quote');
    assert.ok((await page.$eval('#charge-result',el=>el.innerText)).includes('45.25'));
    await page.click('#sale-charges .primary');
    await due('45.25');
    await wait('.kb-tools > #charges');
    assert.match(await page.$eval('.kb-facts',el=>el.innerText),/0[.]25/);
    assert.match(await page.$eval('#charges',el=>el.innerText),/Delivery.*5[.]25/s);
    for(const layout of ['modern','grid','keyboard']){
        await page.select('.layout-choice',layout);
        await wait('#charges');
        assert.equal(await page.$$eval('#charges',buttons=>buttons.length),1);
        await snap('charge-'+layout);
    }
    await page.click('#charges');
    await wait('#charge-name:focus');
    const view=page.viewport();
    const dir=await page.evaluate(()=>document.documentElement.dir);
    await page.evaluate(()=>document.documentElement.dir='rtl');
    await page.setViewport({width:360,height:640});
    await page.waitForFunction(()=>document.querySelector('#sale-charges').offsetWidth<=360);
    assert.ok(await page.$eval('#sale-charges',d=>d.scrollWidth<=d.clientWidth+1));
    await snap('charge-rtl');
    await page.setViewport(view);
    await page.evaluate(value=>document.documentElement.dir=value,dir);
    await press('Escape');
    await wait('#charges:focus');
    await page.click('#charges');
    await wait('#charge-name:focus');
    await press('Escape');
    await due('45.25');
    await press('F9');
    await wait('#cash-given:focus');
    await page.keyboard.down('Control');
    try{await press('a');}finally{await page.keyboard.up('Control');}
    await page.keyboard.sendCharacter('50');
    await page.waitForFunction(()=>document.querySelector('#change-result').innerText.includes('4.75'),{timeout:8000});
    await snap('charge-cash');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    await press('Enter');
    await wait('#product-query:focus');

    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const sale=sales[0];
    assert.equal(sale.charges.length,1);
    const fee=sale.charges[0];
    assert.deepEqual([fee.name,fee.amount,fee.tax_amount,fee.tax_name],['Delivery',5,0.25,'Service tax']);
    assert.deepEqual([sale.sales_total,sale.multi_payment.Cash,sale.cash_received,sale.change_due],[45.25,45.25,50,4.75]);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    for(let i=0;i<60 && !await page.evaluate(()=>document.activeElement.matches('.sandbox-preview'));i++)await press('Tab');
    await wait('.sandbox-preview:focus');
    await press('Enter');
    await wait('.sandbox-receipt[open]');
    const receipt=await page.$eval('.sandbox-receipt',el=>el.innerText);
    for(const term of ['Delivery','Service tax','0.25','45.25','4.75'])assert.ok(receipt.includes(term),term);
    assert.equal(receipt.split('0.25').length-1,1);
    await snap('charge-receipt');
    await press('Escape');
    await wait('#product-query:focus');
    await scan();
    assert.ok(await page.$('.kb-extra:not([open]) #charges'));
    await page.focus('.kb-extra summary');
    await press('ArrowDown');
    await wait('#charges:focus');
    await press('Enter');
    await wait('#charge-name:focus');
    await page.keyboard.type('Service');
    await press('Tab');
    await page.keyboard.type('2');
    await press('Enter');
    await wait('#sale-charges .primary:enabled');
    await page.click('#sale-charges .primary');
    await due('42.00');
    await press('F9');
    await wait('#cash-given:focus');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    await db.collection('branches').updateOne({_id:branch._id},{$set:{custom_charges_enable:false}});
    const denied=page.waitForResponse(r=>r.url().endsWith('/sales/keyboard-preview') && r.status()===403,{timeout:12000});
    await press('Enter');
    await denied;
    await wait('#charges:focus');
    await press('Enter');
    await wait('#sale-charges li button:last-child');
    await page.click('#sale-charges li button:last-child');
    await wait('#sale-charges .primary:enabled');
    await page.click('#sale-charges .primary');
    await due('40.00');
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    console.log('STATE Withdrawal stopped payment, charge removed, original cart restored');
    console.log('STATE Delivery 5, tax 0.25, cash 50, change 4.75, receipt and next basket clear');
};
