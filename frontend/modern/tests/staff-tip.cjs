'use strict';
const assert=require('node:assert/strict');

module.exports=async function staffTip(page,{db,origin}){
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    async function configure(workforce,tips,marketing){
        const result=await db.collection('branches').updateOne({_id:branch._id},{$set:{
            staff_shifts_enable:workforce,staff_tips_enable:tips,module_marketing_enable:marketing,custom_charges_enable:marketing
        }});
        assert.equal(result.matchedCount,1);
        await page.reload({waitUntil:'domcontentloaded'});
        await wait('#choose-customer');
    }
    await wait('#choose-customer');
    assert.equal(await page.$('#staff-tip'),null);
    await configure(false,true,false);
    assert.equal(await page.$('#staff-tip'),null);
    await configure(true,true,false);
    assert.equal(await page.$('#coupon'),null);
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
    async function receipt(expected,change,name){
        // Opening a saved receipt must not submit another payment or print.
        for(let i=0;i<60 && !await page.evaluate(()=>document.activeElement.matches('.sandbox-preview'));i++)await press('Tab');
        await wait('.sandbox-preview:focus');
        await press('Enter');
        await wait('.sandbox-receipt[open]');
        const rows=await page.$$eval('.sandbox-receipt dl',lists=>lists.map(list=>
            [...list.querySelectorAll('dt')].map(el=>[el.innerText,Number(el.nextElementSibling.innerText.replace(/[^0-9.-]/g,''))])));
        assert.deepEqual(rows[1].filter(([label])=>/tip/i.test(label)).map(row=>row[1]),[expected.tip]);
        assert.deepEqual(rows[1].filter(([label])=>/coupon/i.test(label)).map(row=>row[1]),expected.coupon?[-expected.coupon]:[]);
        assert.equal(rows[1].at(-1)[1],expected.total);
        assert.deepEqual(rows[2].map(row=>row[1]),change?[expected.total,50,change]:[expected.total]);
        await snap(name);
        await press('Escape');
        await wait('#product-query:focus');
    }
    await scan();
    assert.ok(await page.$eval('#staff-tip',b=>!!b.closest('details:not([open])')));
    // A cashier with receipt access sees Browse receipts before adjustments.
    const firstAction=async (menu,id)=>{
        await press('ArrowDown');
        if(await page.$(menu+' #browse-receipts:enabled')){
            await wait(menu+' #browse-receipts:focus');
            await press('ArrowDown');
        }
        await wait(menu+' #'+id+':focus');
    };
    await page.focus('.kb-extra summary');
    await firstAction('.kb-menu','staff-tip');
    await press('Enter');
    await wait('#tip-amount:focus');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    await firstAction('.kb-menu','staff-tip');
    await press('Enter');
    await wait('#tip-amount:focus');
    await page.keyboard.sendCharacter('5.25');
    await press('Tab');
    await wait('#tip-paid:focus');
    await press('ArrowRight');
    await wait('#tip-collect:checked');
    assert.match(await page.$eval('#tip-effect',e=>e.innerText),/5[.]25/);
    await snap('staff-tip-entry');
    await press('Enter');
    await due('45.25');
    console.log('STATE staff tip only, workforce gate, keyboard and collected due');
    for(const layout of ['modern','grid','keyboard']){
        await page.select('.layout-choice',layout);
        await wait('#staff-tip');
        await snap('staff-tip-'+layout);
        assert.ok(await page.$eval('#staff-tip',el=>el.innerText.includes('5.25')));
    }
    await page.click('#staff-tip');
    await wait('#tip-amount:focus');
    await page.click('#remove-tip');
    await due('40.00');
    await wait('.kb-extra summary:focus');
    await firstAction('.kb-menu','staff-tip');
    await press('Enter');
    await wait('#tip-amount:focus');
    await page.keyboard.sendCharacter('5.25');
    await press('Enter');
    await due('40.00');
    await wait('#staff-tip');
    await press('F9');
    await wait('#cash-given:focus');
    await wait('#separate-tip');
    await snap('staff-tip-paid');
    await press('Escape');
    await page.click('#staff-tip');
    await wait('#tip-amount:focus');
    await page.click('#tip-collect');
    await page.click('#sale-tip .primary');
    await due('45.25');
    await press('F9');
    await wait('#cash-given:focus');
    await page.keyboard.down('Control');
    try{await press('a');}finally{await page.keyboard.up('Control');}
    await page.keyboard.sendCharacter('50');
    await page.waitForFunction(()=>document.querySelector('#change-result').innerText.includes('4.75'),{timeout:8000});
    await snap('staff-tip-cash');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    await press('Enter');
    await wait('#product-query:focus');
    await receipt({tip:5.25,total:45.25},4.75,'staff-tip-receipt');
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const sale=sales[0];
    assert.deepEqual([sale.sales_total,sale.tip_amount,sale.tip_in_total,sale.cash_received,sale.change_due,sale.multi_payment.Cash],
        [40,5.25,true,50,4.75,45.25]);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.ok(await page.$eval('#staff-tip',el=>el.disabled && !!el.closest('details:not([open])')));
    await configure(true,true,true);
    await scan();
    // At 800px More can start the second row. A clipped menu can still pass
    // a center click while hiding the first half of every translated label.
    const originalViewport=page.viewport();
    const direction=await page.evaluate(()=>document.documentElement.dir);
    await page.select('.layout-choice','grid');
    try{
        for(const width of [1024,800]){
            await page.setViewport({width,height:480});
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
            const checkout=await page.$eval('#sale-cart',cart=>{
                const pay=cart.querySelector('#review').getBoundingClientRect();
                const total=cart.querySelector('.total').getBoundingClientRect();
                return {top:cart.scrollTop,visible:total.top>=0 && pay.bottom<=innerHeight && pay.height>=44};
            });
            assert.deepEqual(checkout,{top:0,visible:true});
            await snap('short-checkout-'+width);
        }
        for(const dir of ['ltr','rtl']){
            await page.evaluate(dir=>{document.documentElement.dir=dir;},dir);
            await page.click('.coupon-more summary');
            await wait('.coupon-more[open] #coupon');
            const targets=await page.$eval('.coupon-more > div',menu=>{
                const heading=menu.closest('.cart-heading').getBoundingClientRect();
                const box=menu.getBoundingClientRect();
                return {
                    inside:box.left>=heading.left-1 && box.right<=heading.right+1 &&
                        box.bottom<=innerHeight && menu.scrollWidth<=menu.clientWidth+1,
                    clipped:[...menu.querySelectorAll('button:not([hidden])')].filter(button=>{
                        const r=button.getBoundingClientRect();
                        return r.height<44 || ![r.left+4,r.right-4].every(x=>
                            button.contains(document.elementFromPoint(x,r.top+r.height/2)));
                    }).map(button=>button.id)
                };
            });
            assert.deepEqual(targets,{inside:true,clipped:[]});
            await snap('more-landscape-'+dir);
            const step=async (key,id)=>{
                await press(key);
                assert.equal(await page.evaluate(()=>document.activeElement.id),id,dir+' '+key);
            };
            await step('Home','browse-receipts');
            await step(dir==='rtl'?'ArrowLeft':'ArrowRight','coupon');
            await step('ArrowDown','charges');
            await step('ArrowUp','coupon');
            await step(dir==='rtl'?'ArrowRight':'ArrowLeft','browse-receipts');
            await step('ArrowDown','staff-tip');
            await step('ArrowDown','open-customer-display');
            await step('ArrowDown','browse-receipts');
            console.log('STATE spatial More',dir);
            await press('Escape');
            await wait('.coupon-more:not([open]) summary:focus');
        }
    }finally{
        await page.evaluate(dir=>{document.documentElement.dir=dir;},direction);
        await page.setViewport(originalViewport);
        await page.select('.layout-choice','keyboard');
        await wait('.keyboard-sale');
    }
    await page.click('.kb-extra summary');
    await wait('.kb-menu #staff-tip');
    await wait('.kb-menu #coupon');
    await snap('staff-tip-more');
    await db.collection('coupons').insertOne({
        code:'TIP10CAFE',branch_id:branch._id,license:branch.license,active:true,type:'percent',value:10,
        usage_limit:1,per_customer_limit:0,times_used:0,min_spend:0,max_discount:0
    });
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('TIP10CAFE');
    await press('Enter');
    await wait('#sale-coupon [type=submit]:focus:enabled');
    await press('Enter');
    await due('36.00');
    await page.click('.kb-extra summary');
    await page.click('#staff-tip');
    await wait('#tip-amount:focus');
    await page.keyboard.sendCharacter('5');
    await page.click('#tip-collect');
    await page.click('#sale-tip .primary');
    await due('41.00');
    await snap('staff-tip-coupon');
    // Simulate an older preview service that omitted the collected tip.
    // Do not offer to apply a coupon at the merchandise-only amount.
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    const session=await page.createCDPSession();
    try {
        await session.send('Fetch.enable',{patterns:[{urlPattern:origin+'/sales/keyboard-preview',requestStage:'Request'}]});
        const [[{requestId}]]=await Promise.all([
            require('node:events').once(session,'Fetch.requestPaused',{signal:AbortSignal.timeout(10000)}),
            press('Enter')
        ]);
        await session.send('Fetch.fulfillRequest',{requestId,responseCode:200,
            responseHeaders:[{name:'Content-Type',value:'application/json'}],
            body:Buffer.from(JSON.stringify({header:{salesTotalForDoc:36},coupon:{code:'TIP10CAFE',discount:4}})).toString('base64')
        });
        await wait('#sale-coupon [type=submit]:enabled');
        await snap('incomplete-tip');
        assert.doesNotMatch(await page.$eval('#coupon-result',el=>el.innerText),/36[.]00/);
        assert.equal(await page.$eval('#coupon-code',input=>input===document.activeElement),true);
    } finally {
        await session.detach();
    }
    await press('Enter');
    await wait('#sale-coupon [type=submit]:focus:enabled');
    assert.match(await page.$eval('#coupon-result',el=>el.innerText),/41[.]00/);
    await press('Escape');
    await due('41.00');
    const feeName='Long distance delivery service';
    await page.click('.kb-extra summary');
    await page.click('#charges');
    await wait('#charge-name:focus');
    await page.keyboard.type(feeName);
    await press('Tab');
    await page.keyboard.type('5');
    await press('Enter');
    await wait('#sale-charges .primary:enabled');
    await page.click('#sale-charges .primary');
    await due('46.00');
    // Applied adjustments can wrap onto another row. Check actual click
    // targets, including the short landscape case where Pay fell below the fold.
    const original=page.viewport();
    try{
        for(const layout of ['keyboard','modern','grid']){
            await page.select('.layout-choice',layout);
            for(const [width,height] of [[1366,768],[1024,768],[960,641],[960,600],[960,561],[960,541],[960,521],[960,480]]){
                await page.setViewport({width,height});
                await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
                const geometry=await page.evaluate(()=>{
                    const cart=document.querySelector('#sale-cart');
                    const visible=el=>{
                        const b=el.getBoundingClientRect();
                        return b.height>0 && b.top>=0 && b.bottom<=innerHeight && b.left>=0 && b.right<=innerWidth &&
                            el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
                    };
                    const tools=cart.querySelector('.keyboard-sale .kb-tools') || cart.querySelector('.bill-actions');
                    const pay=cart.querySelector('.keyboard-sale #kb-save') || cart.querySelector('#review');
                    const saving=document.createRange();
                    saving.selectNodeContents(cart.querySelector('#coupon .coupon-saving'));
                    return {
                        savingRows:new Set([...saving.getClientRects()].map(r=>Math.round(r.top))).size,
                        lines:cart.querySelector('.lines').clientHeight,tools:tools.clientHeight,
                        scroll:cart.scrollHeight-cart.clientHeight,first:visible(cart.querySelector('.lines>div')),
                        pay:visible(pay),adjustments:['coupon','charges','staff-tip'].every(id=>visible(document.getElementById(id))),
                        overflow:document.documentElement.scrollWidth-innerWidth};
                });
                console.log('STATE adjustments',layout,width,height,JSON.stringify(geometry));
                if(height===480 || height===600)await snap('adjustments-'+layout+'-'+height);
                assert.ok(geometry.savingRows===1 && geometry.first && geometry.pay && geometry.adjustments &&
                    geometry.overflow<=1 && geometry.scroll<=1,layout+' '+width+'x'+height+' '+JSON.stringify(geometry));
            }
        }
    }finally{
        await page.setViewport(original);
        await page.select('.layout-choice','keyboard');
        await due('46.00');
    }
    await press('F4');
    await wait('#park-cart[open] #hold-adjustments button:focus');
    assert.equal(await page.$$eval('#hold-adjustments button',items=>items.length),3);
    assert.ok(await page.$eval('#park-confirm',el=>el.hidden));
    assert.doesNotMatch(await page.$eval('#park-cart',el=>el.innerText),/points/i);
    const details=await page.$$eval('#hold-adjustments button',buttons=>buttons.map(button=>button.innerText));
    assert.match(details[0],/TIP10CAFE.*4[.]00/s);
    assert.match(details[1],/5[.]00/);
    assert.match(details[2],/5[.]00/);
    await snap('hold-adjustments');
    await press('Tab');
    await press('Enter');
    await wait('#charge-name:focus');
    await press('Escape');
    await wait('#charges:focus');
    await due('46.00');
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    await page.select('.layout-choice','grid');
    await page.setViewport({width:1024,height:768});
    await wait('.bill-actions #charges');
    for(const id of ['coupon','staff-tip','charges']){
        assert.ok(await page.$eval('#'+id,el=>el.scrollWidth<=el.clientWidth+1),id);
    }
    assert.ok(await page.$eval('#charges',(el,name)=>el.getAttribute('aria-label').includes(name)
        && el.innerText.includes('5.00'),feeName));
    await snap('staff-tip-combined-touch');
    await page.setViewport({width:360,height:768});
    if(await page.$eval('#open-cart',el=>el.offsetWidth>0))await page.click('#open-cart');
    await wait('#review');
    assert.ok(await page.$eval('#review',el=>{
        const box=el.getBoundingClientRect();
        return box.height>=44 && box.top>=0 && box.bottom<=innerHeight;
    }));
    assert.ok(await page.$eval('#sale-cart',cart=>
        cart.querySelector('.total').getBoundingClientRect().top -
        cart.querySelector('.bill-actions').getBoundingClientRect().bottom >= 4));
    await snap('staff-tip-combined-narrow');
    await page.click('#hold-sale');
    await wait('#park-cart[open] #hold-adjustments');
    assert.ok(await page.$eval('#park-cart',el=>el.scrollWidth<=el.clientWidth+1));
    await snap('hold-adjustments-narrow');
    await page.click('#hold-adjustments button:last-child');
    await wait('#tip-amount:focus');
    await press('Escape');
    await wait('#staff-tip:focus');
    await page.setViewport(original);
    await page.select('.layout-choice','keyboard');
    await due('46.00');
    await press('F9');
    await wait('#cash-given:focus');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    await db.collection('branches').updateOne({_id:branch._id},{$set:{custom_charges_enable:false}});
    const deniedFee=page.waitForResponse(r=>r.url().endsWith('/sales/keyboard-preview') && r.status()===403);
    await press('Enter');
    assert.equal((await (await deniedFee).json()).unavailableAdjustment,'charges');
    await page.waitForFunction(()=>!document.querySelector('#cash').open);
    await page.waitForFunction(()=>document.querySelector('#stock-notice + [role=status]').textContent.includes('Unavailable'));
    await wait('#charges:focus');
    assert.match(await page.$eval('#stock-notice + [role=status]',el=>el.textContent),/Additional charges.*Unavailable/i);
    await snap('staff-tip-fee-withdrawn');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'charges');
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    await press('Enter');
    await wait('#sale-charges li button');
    assert.ok(await page.$eval('#sale-charges li',(el,name)=>el.innerText.includes(name),feeName));
    await page.click('#sale-charges li button:last-child');
    await wait('#sale-charges .primary:enabled');
    await page.click('#sale-charges .primary');
    await due('41.00');
    await press('F9');
    await wait('#cash-given:focus');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    const marketing=enabled=>db.collection('branches').updateOne({_id:branch._id},{$set:{module_marketing_enable:enabled}});
    await marketing(false);
    try{
        const deniedCoupon=page.waitForResponse(r=>r.url().endsWith('/sales/keyboard-preview') && r.status()===403);
        await press('Enter');
        assert.equal((await (await deniedCoupon).json()).unavailableAdjustment,'coupon');
        await page.waitForFunction(()=>document.querySelector('#stock-notice + [role=status]').textContent.includes('Unavailable'));
        await wait('#coupon:focus');
        assert.match(await page.$eval('#stock-notice + [role=status]',el=>el.textContent),/Coupon code.*Unavailable/i);
        await press('Enter');
        await wait('#coupon-code:focus');
        await page.click('#remove-coupon');
        await due('45.00');
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
    }finally{
        await marketing(true);
    }
    await page.click('.kb-extra summary');
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('TIP10CAFE');
    await press('Enter');
    await wait('#sale-coupon [type=submit]:focus:enabled');
    await press('Enter');
    await due('41.00');
    console.log('STATE mixed adjustments: delivery and coupon withdrawals returned to the rejected action, tip retained');
    await press('F9');
    await wait('#cash-given:focus');
    await press('Enter');
    await wait('#confirm:focus:enabled');
    await press('Enter');
    await wait('#product-query:focus');
    await receipt({tip:5,total:41,coupon:4},0,'staff-tip-coupon-receipt');
    const combined=await db.collection('sales').findOne({coupon_code:'TIP10CAFE'});
    assert.ok(combined);
    assert.deepEqual([combined.sales_total,combined.coupon_discount_value,combined.tip_amount,combined.multi_payment.Cash],[36,4,5,41]);
    assert.equal(await db.collection('sales').countDocuments(),2);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),1);
    console.log('STATE coupon 4 off merchandise 40, 5 collected tip, 41 net cash, one redemption');
    await scan();
    await page.select('.layout-choice','grid');
    const viewport=page.viewport();
    try{
        await page.setViewport({...viewport,width:1024,height:768});
        await page.focus('.coupon-more summary');
        const first=await page.$('.coupon-more #browse-receipts:enabled')?'browse-receipts':'coupon';
        await press('ArrowDown');
        await wait('.coupon-more #'+first+':focus');
        await press(first==='coupon'?'ArrowRight':'ArrowDown');
        await wait('.coupon-more #staff-tip:focus');
        await press('End');
        await wait('.coupon-more #open-customer-display:focus');
        await press('ArrowDown');
        await wait('.coupon-more #'+first+':focus');
        await press('ArrowUp');
        await wait('.coupon-more #open-customer-display:focus');
        await press('Home');
        await wait('.coupon-more #'+first+':focus');
        if(first!=='coupon')await press('ArrowRight');
        await wait('.coupon-more #coupon:focus');
        await press('Enter');
        await wait('#coupon-code:focus');
        await press('Escape');
        await wait('.coupon-more summary:focus');
        await press('ArrowUp');
        await wait('.coupon-more #open-customer-display:focus');
        await press('Escape');
        await wait('.coupon-more:not([open]) summary:focus');
        await page.click('.coupon-more summary');
        await wait('.coupon-more #staff-tip');
        await snap('staff-tip-touch-more');
        await page.click('#staff-tip');
        await wait('#tip-amount:focus');
        await page.keyboard.sendCharacter('2');
        await page.click('#tip-collect');
        for(const width of [1024,360]){
            await page.setViewport({...viewport,width,height:width===360?640:768});
            await page.evaluate(()=>{document.documentElement.dir='rtl';});
            await wait('#sale-tip[open]');
            assert.ok(await page.$eval('#sale-tip',el=>{
                const r=el.getBoundingClientRect();
                return r.left>=0 && r.right<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;
            }));
            await snap('staff-tip-rtl-'+width);
        }
        await page.click('#sale-tip .primary');
    }finally{
        await page.evaluate(()=>{document.documentElement.dir='ltr';});
        await page.setViewport(viewport);
    }
    await page.select('.layout-choice','keyboard');
    await due('42.00');
    await press('F9');
    await wait('#cash-given:focus');
    const setWorkforce=async enabled=>db.collection('branches').updateOne({_id:branch._id},{$set:{staff_shifts_enable:enabled}});
    await setWorkforce(false);
    try{
        const denied=page.waitForResponse(r=>r.url().endsWith('/sales/keyboard-preview') && r.status()===403,{timeout:12000});
        await press('Enter');
        await wait('#confirm:focus:enabled');
        await press('Enter');
        assert.equal((await (await denied).json()).unavailableAdjustment,'tip');
        await page.waitForFunction(()=>document.querySelector('#stock-notice + [role=status]').textContent.includes('Unavailable'));
        await wait('#staff-tip:focus');
        assert.match(await page.$eval('#stock-notice + [role=status]',el=>el.textContent),/tip.*Unavailable/i);
        assert.equal(await db.collection('sales').countDocuments(),2);
        assert.equal(await db.collection('stocklogs').countDocuments(),2);
        await press('Enter');
        await wait('#tip-amount:focus');
        await page.click('#remove-tip');
        await due('40.00');
        console.log('STATE withdrawal before payment stopped sale, original merchandise restored after tip removal');
    }finally{
        await setWorkforce(true);
    }
    console.log('STATE tip removed, separate, edited, 45.25 paid, 4.75 change, one stock movement, both options under More');
};
