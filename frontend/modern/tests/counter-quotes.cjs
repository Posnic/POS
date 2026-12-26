'use strict';

const assert=require('node:assert/strict');

// Run only in the synthetic shop created by sandbox.cjs.
exports.seed=async db=>{
    const branches=db.collection('branches');
    const branch=await branches.findOne({branch_name:'Test Bakery'});
    assert.equal(await db.collection('quotes').countDocuments(),0);
    await branches.updateOne({_id:branch._id},{$set:{quotes_enable:true,time_zone:'America/New_York'}});
    const ObjectId=branch._id.constructor;
    const docs=Array.from({length:14},(_,i)=>({
        _id:new ObjectId(),branch_id:i===12?new ObjectId():branch._id,license:i===13?new ObjectId():branch.license,
        quote_id:'QUO-'+(1000+i),status:i?'sent':'accepted',customer_name:i?'Guest':'Orchid Bakery',
        created_date:new Date(Date.parse('2026-03-09T03:30:00Z')+i*3600000),
        valid_until:new Date('2026-04-01T00:00:00Z'),
        items:[{item_name:'Tea · 茶',qty:2,unit_price:20,line_total:40}],
        charges:[{name:'Delivery',sign:1,computed:5}],discount:{computed:4},subtotal:40,total:41,
        notes:'private fixture field',customer_phone:'private fixture field',
    }));
    await db.collection('quotes').insertMany(docs);
    return docs;
};

exports.exercise=async(page,{db},session,docs)=>{
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const press=key=>page.keyboard.press(key);
    const snap=name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    const api=query=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.get({
        url:'sales/keyboard-preview',data,quietStatuses:[400,403,404,409]
    },body=>resolve({status:200,body}),xhr=>resolve({status:xhr.status}))),{
        kind:'quotes',expectedUser:session.user,expectedBranch:session.branch,...query
    });
    await wait('.keyboard-sale');
    assert.equal(await page.$('#save-quotation'),null);
    if(process.argv.includes('--write-only')){
        assert.equal(await page.$('#saved-quotes'),null);
        assert.equal((await api({})).status,403);
        console.log('STATE write-only quotation access denied');
        return;
    }
    assert.equal(session.quoteAccess.zone,'America/New_York');
    assert.equal((await api({expectedBranch:'000000000000000000000000'})).status,409);
    assert.equal((await api({expectedUser:'000000000000000000000000'})).status,409);
    for(const doc of docs.slice(12))assert.equal((await api({id:String(doc._id)})).status,404);
    assert.equal((await api({from:'2026-02-30'})).status,400);
    const filtered=await api({from:'2026-03-08',to:'2026-03-08'});
    assert.deepEqual(filtered.body.rows.map(q=>q.number),['QUO-1000']);
    assert.equal((await api({status:'accepted'})).body.rows.length,1);
    const detail=(await api({id:String(docs[0]._id)})).body;
    assert.equal(JSON.stringify(detail).includes('private fixture field'),false);
    const buyers=!process.argv.includes('--no-customers');
    assert.equal(session.quoteAccess.buyers,buyers);
    assert.equal(detail.buyer,buyers?'Orchid Bakery':undefined);
    assert.equal((await api({search:'orchid'})).body.rows.length,buyers?1:0);
    await press('F2');
    await page.keyboard.sendCharacter('Croissant');
    await press('Enter');
    await wait('#kb-save:enabled');
    await page.click('.kb-extra summary');
    await page.click('#saved-quotes');
    const list='#quote-browser .qb-rows';
    await wait(list+' button');
    assert.equal(await page.$eval(list,e=>e.childElementCount),10);
    await page.click('#quote-browser footer button:last-child');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===2,{},list);
    await snap('quotes-second-page');
    await page.focus('#quote-query');
    await page.keyboard.sendCharacter('1000');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===1,{},list);
    await press('ArrowDown');
    await wait(list+' button:focus');
    await press('Enter');
    const content='#quote-browser .qb-detail';
    await wait(content+' dl');
    const text=await page.$eval(content,e=>e.innerText);
    assert.match(text,/Tea · 茶/);
    assert.match(text,/41[.]00/);
    assert.equal(text.includes('Orchid Bakery'),buyers);
    assert.equal(await page.$(content+' button'),null);
    await snap('quote-read');
    await press('Escape');
    await wait(list+' button:focus');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
    await page.select('.layout-choice','grid');
    await page.setViewport({width:360,height:768});
    await page.evaluate(()=>document.documentElement.dir='rtl');
    if(await page.$eval('#open-cart',el=>el.offsetWidth>0))await page.tap('#open-cart');
    await page.tap('.coupon-more summary');
    await page.tap('#saved-quotes');
    await wait(list+' button');
    await snap('quotes-touch-rtl');
    const fits=()=>page.$eval('#quote-browser',el=>el.scrollWidth<=el.clientWidth+1);
    assert.ok(await fits());
    await page.tap(list+' button');
    await wait(content+' dl');
    assert.equal(await page.$eval(content+' dd:nth-of-type(3) bdi',el=>getComputedStyle(el).direction),'ltr');
    await snap('quote-touch-detail');
    assert.ok(await fits());
    await press('Escape');
    await press('Escape');
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
    if(buyers){
        // Concurrent Classic requests exercise the same allocator as till drafts.
        const refs=await page.evaluate(()=>Promise.all(Array.from({length:8},(_,i)=>
            new Promise((resolve,reject)=>window.PosnicPro.post({
                url:'quotes',data:JSON.stringify({customer_name:'Batch '+i,
                    items:[{item_name:'Tea',qty:2,unit_price:20}],total:40})
            },body=>resolve(body?.data?.quote_id),xhr=>reject(Error(String(xhr.status))))))));
        assert.equal(new Set(refs).size,8);
        assert.ok(refs.every(ref=>/^QUO-\d{6}$/.test(ref) && Number(ref.slice(4))>1011));
        assert.equal(await db.collection('quotes').countDocuments({quote_id:{$in:refs}}),8);
        console.log('STATE independent simultaneous quotes',refs);
    }
    await db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{quotes_enable:false}});
    assert.equal((await api({id:String(docs[0]._id)})).status,403);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal(await db.collection('quotes').countDocuments(),buyers?22:14);
    console.log('STATE quotes read, paging, search, DST, isolation, focus, removal, buyers',buyers);
};
