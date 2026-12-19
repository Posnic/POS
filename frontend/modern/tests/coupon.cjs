const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    if (mode==='--coupon-off') {
        await db.collection('branches').updateOne({},{$unset:{module_marketing_enable:''}});
        return;
    }
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    await db.collection('branches').updateOne({_id:branch_id},{$set:{module_marketing_enable:true,custom_charges_enable:true}});
    await db.collection('coupons').insertOne({
        license,branch_id,code:'BAKE10',type:'percent',value:10,active:true,usage_limit:1,times_used:0
    });
};

exports.exercise = async ({page,db,couponCase,key,capture,errors,writes,classicScan,mobileScan})=>{
    if (!classicScan) return modern({page,db,couponCase,key,capture,errors,writes,touch:mobileScan});
    await page.focus('#sales_new_item_name');
    await page.keyboard.type('5011397027414',{delay:65});
    await key('Enter');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    await page.waitForSelector('#sales_coupon_code',{visible:true});
    await page.type('#sales_coupon_code','BAKE10');
    await page.click('#sales_coupon_apply');
    await page.waitForSelector('#sales_coupon_applied',{visible:true});
    assert.match(await page.$eval('#sales_coupon_applied',el=>el.innerText),/4.*BAKE10/);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    await capture('applied');
    const openPayment=async ()=>{
        await key('F9');
        await page.waitForFunction(()=>{
            const b=document.querySelector('#save_btn');
            if (!b || b.disabled || window.jQuery(':animated').length ||
                document.body.innerText.includes('Loading print preview') ||
                document.getAnimations().some(a=>a.effect?.target?.contains(b) && a.playState==='running')) return false;
            const r=b.getBoundingClientRect();
            return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
    };
    await openPayment();
    await capture('payment');
    if (couponCase==='--coupon-stale') {
        await db.collection('coupons').updateOne({code:'BAKE10'},{$set:{active:false}});
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        await page.click('#save_btn');
        const response=await reply;
        assert.equal(response.status(),400);
        assert.match(await response.text(),/Coupon no longer available/);
        await page.waitForFunction(()=>document.body.innerText.includes('Coupon no longer available') &&
            !window.jQuery(':animated').length);
        await capture('rejected');
        for (const name of ['sales','stocklogs','coupon_redemptions']) assert.equal(await db.collection(name).countDocuments(),0);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10);
        assert.equal(writes(),1);
        await page.click('.cancel-save-hide-show .infobar-tender-close');
        await page.waitForFunction(()=>{
            const clear=document.querySelector('#sales_coupon_clear');
            const r=clear.getBoundingClientRect();
            return clear.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        await page.click('#sales_coupon_clear');
        await page.waitForSelector('#sales_coupon_code',{visible:true});
        assert.equal(await page.$eval('#sales_new_items_table .cart-qty',el=>Number(el.value)),1);
        await openPayment();
        await capture('corrected');
        await page.click('#save_btn');
        await page.waitForSelector('.sale-done-primary',{visible:true});
        const sales=await db.collection('sales').find().toArray();
        assert.equal(writes(),2);
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,40);
        assert.equal(sales[0].payment_status,'Paid');
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
        assert.deepEqual(errors,[]);
        await capture('ready');
        console.log('PASS disabled offer refused, cart retained, cleared coupon and paid 40 once, stock 10 to 9');
        return;
    }
    const lost=couponCase==='--coupon-lost';
    if (lost) {
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        await page.click('#save_btn');
        assert.equal((await reply).status(),503);
        await page.waitForSelector('#save_btn:enabled',{visible:true});
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),1);
        await capture('interrupted');
    }
    await page.click('#save_btn');
    await page.waitForSelector('.sale-done-primary',{visible:true});
    await capture('ready');
    assert.equal(writes(),lost?2:1);
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    assert.equal(sale.sales_total,36);
    assert.equal(sale.payment_status,'Paid');
    assert.equal(sale.coupon_code,'BAKE10');
    assert.equal(sale.coupon_discount_value,4);
    const coupon=await db.collection('coupons').findOne({code:'BAKE10'});
    const uses=await db.collection('coupon_redemptions').find().toArray();
    assert.equal(uses.length,1);
    assert.equal(coupon.times_used,1);
    assert.equal(uses[0].discount,4);
    assert.equal(uses[0].voided,false);
    assert.equal(String(uses[0].sale_id),String(sale._id));
    assert.equal(String(uses[0].coupon_id),String(coupon._id));
    assert.equal(String(uses[0].license),String(coupon.license));
    assert.equal(String(uses[0].branch_id),String(coupon.branch_id));
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.deepEqual(errors,[]);
    console.log('PASS Classic 40 less 4, paid 36 once, one linked branch redemption, stock 10 to 9');
};

async function modern({page,db,couponCase:mode,key,capture,errors,writes,touch}) {
    const race=mode==='--coupon-race';
    const lost=mode==='--coupon-retry', changed=race || mode==='--coupon-changed', disabled=mode==='--coupon-disabled';
    const total=n=>page.waitForFunction(value=>document.querySelector('output').textContent.endsWith(value),{},n+'.00');
    const activate=async selector=>{
        if (touch) return page.tap(selector);
        for (let i=0;i<50;i++) {
            if (await page.evaluate(s=>document.activeElement.matches(s),selector)) return key('Enter');
            await key('Tab');
        }
        assert.fail('Cannot reach '+selector);
    };
    await page.focus('#product-query');
    await page.keyboard.type('5011397027414');
    await key('Enter');
    await total(40);
    if (mode==='--coupon-off') {
        assert.equal(await page.$('#coupon'),null);
        await capture('off');
        assert.equal(writes(),0);
        console.log('PASS coupons hidden with marketing unset');
        return;
    }
    if (touch) {
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.tap('#open-cart');
    }
    const open=async ()=>{
        await activate('#coupon');
        await page.waitForSelector('#sale-coupon[open]');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'coupon-code');
    };
    await open();
    await page.type('#coupon-code','NOTVALID');
    await activate('#sale-coupon .primary');
    await page.waitForSelector('#coupon-code[aria-invalid=true]');
    await capture('invalid');
    await key('Escape');
    await page.waitForSelector('#sale-coupon:not([open])');
    await total(40);
    await open();
    await page.type('#coupon-code','bake10');
    await activate('#sale-coupon .primary');
    if (mode==='--coupon-modern') {
        await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('unavailable'));
        await capture('retry');
        assert.equal(writes(),0);
        await activate('#sale-coupon .primary');
    }
    await page.waitForFunction(()=>document.querySelector('#coupon-result').textContent.includes('36.00'));
    await capture('checked');
    await activate('#sale-coupon .primary');
    await total(36);
    await capture('applied');
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    assert.equal(writes(),0);
    const review=async ()=>{
        if (touch) await page.tap('#review');
        else await key('F9');
        await page.waitForSelector('#cash[open]');
    };
    await review();
    assert.match(await page.$eval('#cash dl',el=>el.textContent),/Coupon BAKE10/);
    await capture('payment');
    if (mode==='--coupon-offline') {
        await page.setOfflineMode(true);
        try {
            await activate('#confirm');
            await page.waitForFunction(()=>document.querySelector('#cash [role=alert]')?.textContent.includes('No payment submitted'));
            assert.equal(writes(),0);
            for (const collection of ['sales','stocklogs','coupon_redemptions']) {
                assert.equal(await db.collection(collection).countDocuments(),0);
            }
            await capture('offline');
        } finally {
            await page.setOfflineMode(false);
        }
    }
    if (changed || disabled) {
        if (!race) await db.collection('coupons').updateOne({code:'BAKE10'},{$set:changed?{value:20}:{active:false}});
        await activate('#confirm');
        await page.waitForSelector('#cash:not([open])');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.length>0);
        assert.equal(writes(),race?1:0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        await capture('changed');
        if (disabled) {
            assert.equal(await page.$eval('#review',el=>el.disabled),true);
            await open();
            await activate('#remove-coupon');
            await total(40);
        } else await total(32);
        await review();
        await capture('corrected');
    }
    await activate('#confirm');
    if (lost) {
        await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
        await capture('interrupted');
        await activate('#confirm');
    }
    await page.waitForSelector('#classic:enabled');
    await capture('ready');
    assert.equal(writes(),lost || race?2:1);
    const sales=await db.collection('sales').find().toArray();
    const due=disabled?40:changed?32:36;
    assert.equal(sales.length,1);
    assert.equal(sales[0].sales_total,due);
    assert.equal(sales[0].payment_status,'Paid');
    assert.deepEqual(sales[0].multi_payment,{Cash:due});
    assert.equal(sales[0].coupon_discount_value,40-due);
    const uses=await db.collection('coupon_redemptions').find().toArray();
    assert.equal(uses.length,disabled?0:1);
    if (!disabled) {
        assert.equal(String(uses[0].sale_id),String(sales[0]._id));
        assert.equal(uses[0].discount,40-due);
        assert.equal((await db.collection('coupons').findOne({code:'BAKE10'})).times_used,1);
    }
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.deepEqual(errors,[]);
    console.log('PASS',mode,'paid',due,'redemptions',uses.length,'stock 10 to 9');
}
