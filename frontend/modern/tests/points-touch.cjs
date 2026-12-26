'use strict';
const assert=require('node:assert/strict');

// Run against the disposable signed-in shop. Use real touch events for controls,
// and text entry in place of the operating system's on-screen keyboard.
module.exports=async function touchPoints(page,{db,origin},layout){
    assert.equal(new URL(page.url()).origin,origin);
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(db.databaseName,'new_sale_review');
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const scope={branch_id:branch._id,license:branch.license};
    const memberName='Touch points member';
    const members=db.collection('customers');
    const member=(await members.insertOne({...scope,name:memberName,is_deleted:false,loyalty:{points:20}})).insertedId;
    await db.collection('loyalty_config').insertOne({...scope,enabled:true,redeem_points:2,redeem_value:1,
        max_redeem_percent:25,earn_amount:10,earn_points:1,earn_rounding:'floor'});
    const narrow=layout==='narrow';
    await page.setViewport({width:narrow?390:layout==='grid'?1024:1366,height:768,hasTouch:true});
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:8000});
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const tap=async selector=>{
        await wait(selector);
        const hit=await page.$eval(selector,el=>{
            const b=el.getBoundingClientRect();
            const target=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
            return [el.contains(target),Math.round(b.height),Math.round(b.width)];
        });
        if(!hit[0])await snap('obstructed');
        assert.ok(hit[0] && hit[1]>=44 && hit[2]>=44,selector+' '+hit);
        console.log('STATE touch',selector,hit.slice(1));
        await page.tap(selector);
    };
    const due=value=>page.waitForFunction(amount=>document.querySelector('.total output').innerText.includes(amount)
        && !document.querySelector('#review').disabled,{timeout:8000},value);
    if(!narrow){
        await wait('.layout-choice');
        await page.select('.layout-choice',layout);
    }
    await wait('#product-results button');
    const index=await page.$$eval('#product-results button',els=>els.findIndex(el=>el.innerText.includes('Croissant')));
    assert.ok(index>=0);
    await tap('#product-results button:nth-of-type('+(index+1)+')');
    if(narrow)await tap('#open-cart');
    await due('40.00');
    assert.ok(await page.$eval('#points',el=>el.hidden));
    await tap('#choose-customer');
    await wait('#customer-picker input:focus');
    await page.keyboard.sendCharacter(memberName);
    await page.waitForFunction(name=>document.querySelector('.customer-result')?.innerText.includes(name),{timeout:7000},memberName);
    await tap('.customer-result');
    await page.waitForSelector('#points:not([hidden])',{timeout:7000});
    const more=layout!=='modern'?'.coupon-more summary':'.kb-extra summary';
    const reviewTop=()=>page.$eval('#review',el=>el.getBoundingClientRect().top);
    if(narrow){
        for(const [width,dir] of [[320,'ltr'],[390,'rtl'],[390,'ltr']]){
            await page.setViewport({width,height:768,hasTouch:true});
            await page.evaluate(value=>document.documentElement.dir=value,dir);
            if(width===390)assert.ok(await page.$eval('.cart-heading',el=>el.offsetHeight<110),
                'Keep the example cart heading within two rows');
            const before=await reviewTop();
            await tap(more);
            await wait('#points');
            await snap('points-more-'+width+'-'+dir);
            assert.equal(await reviewTop(),before);
            assert.ok(await page.evaluate(()=>{
                const pay=document.querySelector('#review').getBoundingClientRect();
                const menu=document.querySelector('.coupon-more > div').getBoundingClientRect();
                return pay.bottom<=innerHeight && menu.left>=0 && menu.right<=innerWidth && menu.bottom<pay.top;
            }),'Narrow menu and payment fit '+width+' '+dir);
            await tap(more);
        }
    }
    await snap('points-ready');
    if(layout==='grid')assert.ok(await page.evaluate(()=>{
        const top=selector=>document.querySelector(selector).getBoundingClientRect().top;
        return Math.abs(top('#sale-note')-top('.coupon-more summary'))<5 &&
            Math.abs(top('#parked')-top('#sale-note'))<5;
    }),'Touch cart actions stay on one row');
    await tap(more);
    await snap('points-menu');
    await tap('#points');
    await wait('#sale-points input:focus');
    await page.keyboard.sendCharacter('10');
    await tap('#sale-points button.primary');
    await wait('#sale-points button.primary:enabled:focus');
    await snap('points-check');
    await tap('#sale-points button.primary');
    await due('35.00');
    await snap('points-applied');
    await tap('#points');
    await tap('#clear-points');
    await due('40.00');
    await tap(more);
    await tap('#points');
    await wait('#sale-points input:focus');
    await page.keyboard.sendCharacter('2');
    await tap('#sale-points button.primary');
    await wait('#sale-points button.primary:enabled:focus');
    await tap('#sale-points button.primary');
    await due('39.00');
    await tap(layout!=='modern'?'#review':'#kb-review');
    await wait('#cash[open]');
    await tap('#confirm:enabled');
    await page.waitForFunction(()=>!document.querySelector('#cash').open && !document.querySelector('.lines>div'),{timeout:9000});
    await snap('points-saved');
    const sale=await db.collection('sales').findOne({customer_id:member});
    assert.deepEqual([sale.sales_total,sale.multi_payment.Cash,sale.loyalty_redeem_points,sale.loyalty_redeem_value],[39,39,2,1]);
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    const entries=await db.collection('loyalty_ledger').find({sale_id:sale._id}).toArray();
    assert.deepEqual(entries.map(e=>e.points).sort((a,b)=>a-b),[-2,3]);
    assert.equal((await members.findOne({_id:member})).loyalty.points,21);
    console.log('STATE touch points corrected and saved once',layout);
};
