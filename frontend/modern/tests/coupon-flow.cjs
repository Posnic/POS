'use strict';
const assert=require('node:assert/strict');
module.exports=async function couponFlow(page,{db,origin}){
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const press=key=>page.keyboard.press(key);
    const chord=async(mod,key)=>{
        await page.keyboard.down(mod);
        try{await press(key);}finally{await page.keyboard.up(mod);}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const offer=await db.collection('coupons').insertOne({
        code:'BAKE10',branch_id:branch._id,license:branch.license,active:true,type:'percent',value:10,
        usage_limit:1,per_customer_limit:0,times_used:0,min_spend:0,max_discount:0
    });
    await wait('.keyboard-sale');
    await press('F2');
    if(branch.sales_team_enable){
        await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
        await press('Enter');
        await wait('.seller-trigger.assigned');
        await wait('#product-query:focus');
    }
    await page.keyboard.sendCharacter('Croissant');
    await press('Enter');
    await wait('#kb-save:enabled');
    const closed=async()=>assert.ok(await page.$eval('#coupon',el=>!el.checkVisibility() && !!el.closest('details:not([open])')));
    await closed();
    await snap('till-before');
    await page.click('.kb-extra summary');
    await wait('.kb-menu #coupon');
    await snap('till-more');
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    await chord('Alt','Digit7');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('BAKE10');
    await press('Enter');
    await wait('#sale-coupon [type=submit]:focus:enabled');
    assert.match(await page.$eval('#coupon-result',el=>el.textContent),/36[.]00/);
    await snap('till-offer');
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    await press('Enter');
    await wait('#coupon .coupon-saving');
    for(const layout of ['modern','grid','keyboard']){
        await page.select('.layout-choice',layout);
        await wait('#coupon .coupon-saving');
        assert.match(await page.$eval('#coupon',el=>el.textContent),/BAKE10/);
        if(layout==='grid')assert.ok(await page.$eval('#coupon',el=>el.offsetHeight<=54));
        await snap('till-applied-'+layout);
    }
    await page.click('#coupon');
    await wait('#remove-coupon');
    await page.click('#remove-coupon');
    await wait('#kb-save:enabled');
    await closed();
    await page.select('.layout-choice','grid');
    await page.click('.coupon-more summary');
    await wait('.coupon-more #coupon');
    await wait('.coupon-more #open-customer-display');
    assert.ok(await page.evaluate(()=>Math.abs(document.querySelector('#sale-note').getBoundingClientRect().top-
        document.querySelector('.coupon-more summary').getBoundingClientRect().top)<5));
    await snap('till-touch-more');
    await press('Tab');
    await wait('#coupon:focus');
    await press('Escape');
    await wait('.coupon-more summary:focus');
    await closed();
    await press('Enter');
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('BAKE10');
    await press('Enter');
    await wait('#sale-coupon [type=submit]:focus:enabled');
    await press('Enter');
    await wait('#coupon .coupon-saving');
    await page.select('.layout-choice','keyboard');
    await wait('#kb-save:enabled');
    await press('F2');
    await wait('#product-query:focus');
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:15000}).catch(async error=>{
        console.log('STATE checkout',await page.evaluate(()=>JSON.stringify({
            focus:document.activeElement.id,dialog:document.querySelector('dialog[open]')?.id,
            lines:document.querySelector('.lines').childElementCount,disabled:document.querySelector('#kb-save').disabled,
            statuses:[...document.querySelectorAll('[role=status]')].map(el=>el.innerText).filter(Boolean).slice(0,3)
        })),await db.collection('sales').countDocuments());
        throw error;
    });
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    if(branch.sales_team_enable)assert.equal(sales[0].salesperson_credit.code,'S014');
    assert.equal(Number(sales[0].sales_total),36);
    assert.equal(sales[0].coupon_code,'BAKE10');
    assert.equal(Number(sales[0].coupon_discount_value),4);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await db.collection('coupon_redemptions').countDocuments({coupon_id:offer.insertedId}),1);
    await closed();
    await page.select('.layout-choice','grid');
    await page.goto(origin+'/public/keyboard-sale.html#customer-display',{waitUntil:'domcontentloaded'});
    await wait('.coupon-more[open] #open-customer-display:focus');
    await page.reload({waitUntil:'domcontentloaded'});
    await wait('.coupon-more[open] #open-customer-display:focus');
    console.log('STATE coupon preview, switch, remove, reapply and save 40 to 36, one redemption');
};
