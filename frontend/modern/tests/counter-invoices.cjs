'use strict';

const assert=require('node:assert/strict');

// Run only in the synthetic shop created by sandbox.cjs.
exports.seed=async db=>{
    const branches=db.collection('branches');
    const branch=await branches.findOne({branch_name:'Test Bakery'});
    assert.equal(await db.collection('invoices').countDocuments(),0);
    await branches.updateOne({_id:branch._id},{$set:{invoices_enable:true,time_zone:'America/New_York'}});
    const ObjectId=branch._id.constructor;
    const docs=Array.from({length:14},(_,i)=>({
        _id:new ObjectId(),branch_id:i===12?new ObjectId():branch._id,license:i===13?new ObjectId():branch.license,
        invoice_id:'INV-'+(1000+i),status:i?'draft':'partial',
        balance:i?41:21,paid_amount:i?0:20,currencyCode:i?'JPY':'KWD',currencyDigits:i?0:3,customer_name:i?'Guest':'Orchid Bakery',
        created_date:new Date(Date.parse('2026-03-09T03:30:00Z')+i*3600000),
        due_date:new Date('2026-04-01T00:00:00Z'),
        items:[{item_name:'Tea · 茶',qty:2,unit_price:20,line_total:40}],
        charges:[{name:'Delivery',sign:1,computed:5}],discount:{computed:4},subtotal:40,total:41,
        notes:'private fixture field',customer_phone:'private fixture field',
    }));
    await db.collection('invoices').insertMany(docs);
    return docs;
};

exports.exercise=async(page,{db},session,docs)=>{
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const press=key=>page.keyboard.press(key);
    const snap=name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    const api=query=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.get({
        url:'sales/keyboard-preview',data,quietStatuses:[400,403,404,409]
    },body=>resolve({status:200,body}),xhr=>resolve({status:xhr.status}))),{
        kind:'invoices',expectedUser:session.user,expectedBranch:session.branch,...query
    });

    await wait('.keyboard-sale');
    assert.equal(await page.$('#save-invoice'),null);
    if(process.argv.includes('--write-only')){
        assert.equal(await page.$('#saved-invoices'),null);
        assert.equal((await api({})).status,403);
        console.log('STATE write-only invoice access denied');
        return;
    }
    assert.equal(session.invoiceAccess.zone,'America/New_York');
    assert.equal((await api({expectedBranch:'000000000000000000000000'})).status,409);
    assert.equal((await api({expectedUser:'000000000000000000000000'})).status,409);
    for(const doc of docs.slice(12))assert.equal((await api({id:String(doc._id)})).status,404);
    assert.equal((await api({from:'2026-02-30'})).status,400);
    const filtered=await api({from:'2026-03-08',to:'2026-03-08'});
    assert.deepEqual(filtered.body.rows.map(q=>q.number),['INV-1000']);
    assert.equal((await api({status:'owed'})).body.rows.length,1);
    const detail=(await api({id:String(docs[0]._id)})).body;
    assert.equal(JSON.stringify(detail).includes('private fixture field'),false);
    const buyers=!process.argv.includes('--no-customers');
    assert.equal(session.invoiceAccess.buyers,buyers);
    assert.equal(detail.buyer,buyers?'Orchid Bakery':undefined);
    assert.equal((await api({search:'orchid'})).body.rows.length,buyers?1:0);
    assert.equal(detail.balance,21);
    assert.equal(detail.paid,20);
    assert.equal((await api({status:'overdue'})).body.rows.length,1);
    const draft=(await api({id:String(docs[1]._id)})).body;
    assert.equal(draft.balance,undefined);
    assert.equal(draft.paid,undefined);
    assert.equal((await api({status:'sent'})).status,400);
    await press('F2');
    await page.keyboard.sendCharacter('Croissant');
    await press('Enter');
    await wait('#kb-save:enabled');
    await press('F2');
    await page.keyboard.down('Alt');
    try{await press('a');}finally{await page.keyboard.up('Alt');}
    await wait('.kb-extra[open] .kb-menu button:focus');
    assert.equal(await page.$eval('.kb-menu',menu=>document.activeElement===
        [...menu.querySelectorAll('button:enabled')].find(button=>button.getClientRects().length)),true);
    await press('Escape');
    await wait('.kb-extra:not([open]) summary:focus');
    await press('Enter');
    await page.click('#saved-invoices');
    const list='#invoice-browser .qb-rows';
    await wait(list+' button');
    assert.equal(await page.$eval(list,e=>e.childElementCount),10);
    assert.match(await page.$eval(list,e=>e.innerText),/JPY\s*41(?![.])/);
    await snap('invoices-first-page');
    await page.click('#invoice-browser footer button:last-child');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===2,{},list);
    await snap('invoices-second-page');
    await page.focus('#invoice-query');
    await page.keyboard.sendCharacter('1000');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===1,{},list);
    await press('ArrowDown');
    await wait(list+' button:focus');
    await press('Enter');
    const content='#invoice-browser .qb-detail';
    await wait(content+' dl');
    const text=await page.$eval(content,e=>e.innerText);
    assert.match(text,/Tea · 茶/);
    assert.match(text,/KWD\s*41[.]000/);
    assert.equal(text.includes('Orchid Bakery'),buyers);
    assert.equal(await page.$(content+' button'),null);
    await snap('invoice-read');
    await press('Escape');
    await wait(list+' button:focus');
    await press('Escape');
    await wait('.kb-extra summary:focus');

    assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
    await press('Enter');
    await page.click('#saved-invoices');
    await wait('#invoice-query:focus');
    assert.deepEqual(await page.$eval('#invoice-query',e=>[e.value,e.selectionStart,e.selectionEnd]),['1000',0,4]);
    await page.keyboard.sendCharacter('1011');
    await page.waitForFunction(list=>document.querySelector(list+' button')?.innerText.includes('INV-1011'),{},list);
    // Native search fields consume the first Escape to clear the query.
    await press('Escape');
    assert.equal(await page.$eval('#invoice-query',e=>e.value),'');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    assert.match(text,/KWD\s*21[.]000/);
    assert.equal(await db.collection('invoices').countDocuments(),14);
    // A legacy document must never silently inherit the current till currency.
    await db.collection('invoices').updateOne({_id:docs[1]._id},{$unset:{currencyCode:'',currencyDigits:''}});
    await press('Enter');
    await page.click('#saved-invoices');
    await wait('#invoice-query:focus');
    await page.keyboard.sendCharacter('1001');
    await page.waitForFunction(list=>document.querySelector(list+' button')?.innerText.includes('INV-1001'),{},list);
    await press('ArrowDown');
    await wait(list+' button:focus');
    await press('Enter');
    await wait(content+' dl');
    assert.match(await page.$eval(content+' > small',e=>e.textContent),/currency/i);
    assert.match(await page.$eval(content+' dd',e=>e.textContent),/40[.]00[*]/);
    await snap('invoice-legacy');
    await press('Escape');
    await wait(list+' button:focus');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    if(process.argv.includes('--invoice-widths'))await widths(page,db,docs[0],snap,wait,press);
    console.log('STATE invoice lookup passed', {buyers});
};

// Browser viewports, with the same signed-in installation and real language packs.
async function widths(page,db,doc,snap,wait,press){
    const ref='INV-2026-CENTRAL-00000000123456';
    const total=1234567890.125;
    await db.collection('invoices').updateOne({_id:doc._id},{$set:{
        invoice_id:ref,customer_name:'مخبز الورد · Marktstraße',subtotal:total,total,
        paid_amount:20,balance:total-20,charges:[],discount:{computed:0},
        items:[{item_name:'شاي · Frühstücksgebäck · 茶',qty:1,unit_price:total,line_total:total}]
    }});
    const errors=[];
    // Leave only the synthetic draft when switching language for these checks.
    page.on('dialog',dialog=>dialog.type()==='beforeunload'?dialog.accept():dialog.dismiss());
    for(const [lang,width,height] of [['ar',390,844],['de',320,640],['ar',1024,768]]){
        await page.setViewport({width,height});
        await page.evaluate(code=>localStorage.setItem('language_code',code),lang);
        await page.reload({waitUntil:'domcontentloaded'});
        await wait('#product-query');
        assert.equal(await page.evaluate(()=>document.documentElement.lang),lang);
        assert.equal(await page.evaluate(()=>document.documentElement.dir),lang==='ar'?'rtl':'ltr');
        await page.keyboard.down('Alt');
        try{await press('a');}finally{await page.keyboard.up('Alt');}
        await wait('#saved-invoices');
        await page.click('#saved-invoices');
        await wait('#invoice-query:focus');
        await page.keyboard.sendCharacter('123456');
        const row='#invoice-browser .qb-rows button';
        await page.waitForFunction((selector,ref)=>document.querySelector(selector+' bdi')?.textContent===ref,{},row,ref);
        const check=async stage=>{
            const name=[lang,width,stage].join('-');
            await page.evaluate(()=>document.fonts.ready.then(()=>true));
            const overflow=await page.$$eval('#invoice-browser, #invoice-browser *',nodes=>nodes
                .filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+2 && !el.matches('input,select'))
                .map(el=>[el.className||el.tagName,el.clientWidth,el.scrollWidth]));
            console.log('WIDTH',name,JSON.stringify(overflow));
            if(overflow.length)errors.push(name);
            await snap(name);
        };
        await check('list');
        assert.ok(await page.$eval(row+' bdi',e=>e.clientHeight<=3*parseFloat(getComputedStyle(e).fontSize)*1.5));
        await press('ArrowDown');
        await wait(row+':focus');
        await press('Enter');
        await wait('#invoice-browser .qb-detail dl');
        await check('detail');
        if(width<=520)assert.ok(await page.$eval('#invoice-browser dt small',e=>e.clientHeight<=2*parseFloat(getComputedStyle(e).fontSize)));
        await press('Escape');
        await wait(row+':focus');
        await page.click('#invoice-browser summary');
        await check('filters');
        await press('Escape');
    }
    assert.deepEqual(errors,[]);
}
