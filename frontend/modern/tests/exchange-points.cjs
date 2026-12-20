'use strict';

const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,verifyFloat,fixture,touch,sale})=>{
    const trigger=(touch?'#receipt-status':'#sale-cart')+' .return-items';
    const next='#exchange footer .primary',swap='#start-exchange';
    const press=async selector=>{
        await page.waitForSelector(selector,{visible:true,timeout:6000});
        if(touch)await page.tap(selector);
        else{await page.focus(selector);await key('Enter');}
    };
    const rules=db.collection('loyalty_config');
    const ledger=db.collection('loyalty_ledger');
    const buyer=async()=>(await db.collection('customers').findOne({_id:sale.customer_id})).loyalty;
    const sales=db.collection('sales');
    const redeemed=!!sale.loyalty_redeem_points;
    const interrupt=process.env.POSNIC_TEST_EXCHANGE_POINTS==='retry';
    await rules.updateOne({enabled:true},{$set:{tiers:[
        {name:'Base',threshold:0,multiplier:1},{name:'High',threshold:10,multiplier:2}
    ]}});
    assert.equal((await buyer()).points,redeemed?21:32);
    const card=sale.payment_mode==='Card';
    const calls=[];
    let command;
    page.on('request',r=>{
        if(r.url().endsWith('/modern/exchange-confirm'))command=JSON.parse(r.postData());
    });
    const status=()=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
        url:'sales/modern/exchange-status',data:JSON.stringify(body),quietStatuses:[409]
    },result=>resolve(result.data),xhr=>resolve(xhr.responseJSON?.data))),command);
    page.on('response',r=>{
        if(r.url().includes('/modern/exchange-'))calls.push([new URL(r.url()).pathname,r.status()]);
    });
    await press(trigger);
    await press('#refund .refund-line button:last-child');
    await press(swap);
    const search='#exchange input[type=search]';
    await page.waitForSelector(search,{visible:true,timeout:6000});
    await page.type(search,'Danish');
    await press('#exchange .matches button');
    await press(next);
    await page.waitForSelector('#exchange .difference',{visible:true,timeout:6000});
    assert.deepEqual(await page.$$eval('.exchange-points bdi:last-child',els=>els.map(el=>el.textContent)),redeemed?['+3','-4','+7']:['-4','+7']);
    assert.equal((await buyer()).points,redeemed?21:32);
    assert.equal(await ledger.countDocuments(),redeemed?2:1);
    assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
    if(card){
        await page.click('#exchange-card-refund');
        await page.click('#exchange-card-payment');
    }
    assert.equal(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth+1),true);
    await capture('points-review');
    const rejected=process.env.POSNIC_TEST_EXCHANGE_STOP==='insert';
    if(rejected)await db.command({collMod:'sales',validator:{exchange_origin:{$exists:false}}});
    if(interrupt)await db.command({collMod:'loyalty_ledger',validator:{type:{$ne:'earn'}}});
    await press(next);
    if(rejected){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Keep return only',{timeout:10000});
        await db.command({collMod:'sales',validator:{}});
        const details=await status();
        assert.deepEqual(details.points,{removed:4,restored:3});
        assert.equal(details.credit,36.67);
        assert.equal((await buyer()).points,21);
        await capture('return-only');
        await press(next);
        const pin='#refund-approval input';
        await page.waitForSelector(pin,{visible:true,timeout:5000});
        await capture('return-manager');
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Return kept. No replacement sale.',{timeout:9000});
        await capture('retained');
        assert.equal((await status()).return_only,true);
        assert.equal(await sales.countDocuments(),1);
        assert.deepEqual((await ledger.find().sort({date:1}).toArray()).map(r=>r.points),[-10,11,3,-4]);
        assert.equal((await buyer()).points,20);
        assert.equal((await buyer()).pointsRedeemed,7);
        assert.equal((await buyer()).pointsEarned,7);
        assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
        assert.equal((await db.collection('items').findOne({name:'Danish Pastry'})).available_quantity,10);
        await verifyFloat(db,await db.collection('cashregister').findOne({}),98.33);
        console.log('PASS retained partial return 36.67, points +3 -4, balance 20, drawer 98.33');
        return;
    }
    if(interrupt){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').textContent==='Finish points update',{timeout:9000});
        await capture('points-interrupted');
        assert.equal(await sales.countDocuments(),2);
        assert.equal((await buyer()).points,redeemed?27:35);
        assert.equal(await ledger.countDocuments(),2);
        assert.equal(await db.collection('loyalty_checkouts').countDocuments(),1);
        await db.command({collMod:'loyalty_ledger',validator:{}});
        await rules.updateOne({enabled:true},{$set:{earn_amount:1}});
        assert.equal((await status()).submission_outcome,'points_pending');
        assert.equal(await ledger.countDocuments(),2);
        assert.equal(await db.collection('loyalty_checkouts').countDocuments(),1);
        await press(next);
    }
    await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:9000});
    await capture('points-recorded');
    assert.equal(calls.length,interrupt?3:1);
    const replay=await status();
    assert.equal(replay.duplicate,true);
    assert.deepEqual(replay.points,{restored:redeemed?3:0,removed:4,earned:7});
    assert.equal(await sales.countDocuments(),2);
    assert.equal(await db.collection('stocklogs').countDocuments(),3);
    const replacement=await sales.findOne({exchange_origin:{$exists:true}});
    assert.equal(replacement.exchange_origin.completed,true);
    assert.equal(replacement.loyalty_award.points,7);
    const original=await sales.findOne({_id:sale._id});
    assert.equal(original.items_return[0].returnArray.exchange.completed,true);
    const rows=await ledger.find().sort({date:1}).toArray();
    assert.deepEqual(rows.map(row=>row.points),redeemed?[-10,11,3,-4,7]:[12,-4,7]);
    assert.equal(String(rows.at(-1)._id),String(replacement.loyalty_award.source));
    assert.equal((await buyer()).points,redeemed?27:35);
    assert.equal((await buyer()).pointsEarned,redeemed?14:15);
    if(redeemed)assert.equal((await buyer()).pointsRedeemed,7);
    assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,8);
    assert.equal((await db.collection('items').findOne({name:'Danish Pastry'})).available_quantity,9);
    const report=await verifyFloat(db,await db.collection('cashregister').findOne({}),card?25:redeemed?168.33:175);
    if(card)assert.equal(report.Card,150);
    console.log('PASS exchange debit 4 replacement 7 balance',(await buyer()).points,JSON.stringify(calls));
};
