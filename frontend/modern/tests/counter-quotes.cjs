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
        kind:'quotes',register_id:session.registerId,expectedUser:session.user,expectedBranch:session.branch,...query
    });
    let quoteRequests=0;
    page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/keyboard-quotation')quoteRequests++;});
    await wait('.keyboard-sale');
    if(process.argv.includes('--write-only')){
        assert.equal(await page.$('#save-quotation'),null);
        assert.equal(await page.$('#saved-quotes'),null);
        assert.equal((await api({})).status,403);
        assert.equal(await page.evaluate(register_id=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-quotation',data:JSON.stringify({register_id,action:'review'}),quietStatuses:[403]
        },()=>resolve(200),xhr=>resolve(xhr.status))),session.registerId),403);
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
    await press('F2');
    await page.keyboard.down('Alt');
    try{await press('a');}finally{await page.keyboard.up('Alt');}
    await wait('.kb-extra[open] .kb-menu button:focus');
    assert.equal(await page.$eval('.kb-menu',menu=>document.activeElement===
        [...menu.querySelectorAll('button:enabled')].find(button=>button.getClientRects().length)),true);
    await press('Escape');
    await wait('.kb-extra:not([open]) summary:focus');
    await press('Enter');
    await page.click('#saved-quotes');
    const list='#quote-browser .qb-rows';
    const label=await page.$eval('#quote-query',field=>field.labels[0].querySelector('span').textContent);
    assert.equal(label,buyers?'Quote number or customer':'Quote number');
    await wait(list+' button');
    assert.equal(await page.$eval(list,e=>e.childElementCount),10);
    await require('./document-filters.cjs')(page,'quote');
    await require('./document-pages.cjs')(page,'quote');
    await page.click('#quote-browser footer button:last-child');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===2,{},list);
    await snap('quotes-second-page');
    // Dispatch the burst in one task so even a cached response arrives after the keys.
    const burst=async mode=>page.$eval('#quote-query',(field,mode)=>{
        field.focus();
        const type=value=>{field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));};
        const press=key=>field.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        type('100');
        press('ArrowDown');
        press('ArrowDown');
        if(mode==='blur')field.closest('form').querySelector('summary').focus();
        if(mode==='replace')type('1011');
        if(mode==='select')return !press('Enter');
    },mode);
    await burst('blur');
    await wait(list+' button');
    assert.ok(await page.$('#quote-browser form summary:focus'));
    await burst('replace');
    await page.waitForFunction(list=>document.querySelector(list+' button')?.innerText.includes('QUO-1011'),{},list);
    assert.ok(await page.$('#quote-query:focus'));
    assert.ok(await burst('select'));
    await wait(list+' button:nth-child(2):focus');
    await press('ArrowUp');
    await press('ArrowUp');
    await wait('#quote-query:focus');
    await page.$eval('#quote-query',el=>el.select());
    await page.keyboard.sendCharacter('1000');
    await press('ArrowDown');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===1,{},list);
    assert.ok(await page.$(list+' button:focus'),'Fast down arrow should reach the matching document');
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
    await page.evaluate(()=>document.documentElement.dir='ltr');
    await page.setViewport({width:1366,height:768});
    await page.select('.layout-choice','keyboard');
    await wait('.kb-extra summary');
    assert.equal(quoteRequests,0);
    const reason=process.argv.includes('--quote-reason')?'Packing damaged · 箱':'';
    if(reason){
        await page.focus('.discount input');
        await page.keyboard.sendCharacter('2');
        await wait('#discount-note');
        await page.focus('#discount-note');
        await page.keyboard.sendCharacter(reason);
        await wait('#kb-save:enabled');
    }
    const review=async()=>{
        await page.click('.kb-extra summary');
        await page.click('#save-quotation');
        await wait('#cart-quotation .primary:enabled');
        await wait('#cart-quotation footer button:first-child:focus');
    };
    await review();
    await snap('review-before-saving');
    await press('Escape');
    assert.equal(await db.collection('quotes').countDocuments(),buyers?22:14);
    const layout=process.argv.includes('--direct-touch')?'grid':process.argv.includes('--direct-modern')?'modern':null;
    if(layout){
        const touch=layout==='grid';
        await page.select('.layout-choice',layout);
        await page.setViewport(touch?{width:360,height:768}:{width:1024,height:768});
        if(touch)await page.evaluate(()=>document.documentElement.dir='rtl');
        if(await page.$eval('#open-cart',el=>el.offsetWidth>0))await page.tap('#open-cart');
        await snap('before-more-'+layout);
        await page.tap(touch?'.coupon-more summary':'.kb-extra summary');
        if(!touch){
            await page.waitForFunction(()=>document.querySelector('.kb-menu').style.maxHeight!=='');
            const bounds=await page.$eval('.kb-menu',el=>({
                top:el.getBoundingClientRect().top,overflow:el.scrollHeight-el.clientHeight
            }));
            assert.ok(bounds.top>=7 && bounds.overflow<=1,JSON.stringify(bounds));
        }
        await snap('menu-'+layout);
        await page.tap('#save-quotation');
        await wait('#cart-quotation .primary:enabled');
        const saved=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-quotation');
        await page.tap('#cart-quotation .primary');
        const {id,number}=await (await saved).json();
        const created=await db.collection('quotes').findOne({quote_id:number});
        assert.equal(String(created._id),id);
        if(reason){
            assert.equal(created.counter_discount_note,reason);
            assert.equal(created.total,38);
            assert.ok(!created.notes.includes(reason));
        }
        await wait('#view-cart-quotation');
        await snap('saved-'+layout);
        const fits=selector=>page.$eval(selector,el=>el.scrollWidth<=el.clientWidth+1);
        assert.ok(await fits('#cart-quotation'));
        await page.tap('#view-cart-quotation');
        await wait('#quote-browser .qb-detail dl');
        assert.equal(await page.$eval('#quotes-heading',el=>el.textContent),number);
        assert.ok(await fits('#quote-browser'));
        if(reason)assert.ok(await page.$eval('#quote-browser .qb-detail',(e,s)=>e.innerText.includes(s),reason));
        await snap('direct-'+layout);
        await page.tap('#quote-browser .qb-head button:last-child');
        await page.waitForSelector('#quote-browser',{hidden:true});
        assert.equal(await page.$eval('.lines',el=>el.childElementCount),0);
        assert.equal(await db.collection('quotes').countDocuments(),buyers?23:15);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        console.log('STATE direct view after immediate save',layout,number);
        return;
    }
    await review();
    const request=()=>page.waitForRequest(r=>new URL(r.url()).pathname==='/sales/keyboard-quotation');
    if(process.argv.includes('--missing-quote')){
        // Request lost before reaching the API. A failed lookup is not permission to write.
        await page.evaluate(()=>{
            const client=window.PosnicPro;
            const original=client.post;
            client.post=function(options,done,fail){
                if(options.url!=='sales/keyboard-quotation')return original.apply(this,arguments);
                client.post=original;
                fail({status:0});
            };
        });
        await page.click('#cart-quotation .primary');
        await wait('#cart-quotation .primary:focus');
        const recovery=request();
        await press('Enter');
        assert.equal(JSON.parse((await recovery).postData()).action,'recover');
        await wait('#cart-quotation footer button:first-child:enabled');
        assert.equal(await page.$eval('#cart-quotation h2',el=>el.innerText),'Quote not found');
        await press('Escape');
        await wait('.kb-extra summary:focus');
        assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
        assert.equal(await db.collection('quotes').countDocuments(),buyers?22:14);
        console.log('STATE missing quote kept basket without writing');
        return;
    }
    // Drop only the first success callback after the API has committed.
    await page.evaluate(()=>{
        const client=window.PosnicPro;
        const original=client.post;
        client.post=function(options,done,fail){
            if(options.url!=='sales/keyboard-quotation')return original.apply(this,arguments);
            client.post=original;
            return original.call(this,options,()=>fail({status:0}),fail);
        };
    });
    const beforeSave=new Set((await db.collection('quotes').find({},{projection:{_id:1}}).toArray()).map(d=>String(d._id)));
    const capture=request();
    await page.click('#cart-quotation .primary');
    const payload=JSON.parse((await capture).postData());
    await wait('#cart-quotation [role=alert]:not(:empty)');
    await wait('#cart-quotation .primary:focus');
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
    await snap('uncertain-quote');
    if(process.argv.includes('--deleted-quote')){
        // Only the new quote in this isolated fixture may be removed.
        const fresh=await db.collection('quotes').find({counter_revision:payload.revision})
            .sort({created_date:-1}).limit(1).next();
        assert.ok(fresh && fresh.total===40 && !beforeSave.has(String(fresh._id)));
        const removed=await page.evaluate(id=>new Promise(resolve=>window.PosnicPro.delete(
            {url:'quotes/'+id,data:'{}'},body=>resolve(body?.type),xhr=>resolve(xhr.status)
        )),String(fresh._id));
        assert.equal(removed,'success');
        assert.equal(await db.collection('quotes').countDocuments({_id:fresh._id,quote_id:fresh.quote_id}),0);
        const requests=[];
        page.on('request',r=>{
            if(new URL(r.url()).pathname==='/sales/keyboard-quotation')requests.push(JSON.parse(r.postData()).action);
        });
        await press('Enter');
        await page.waitForFunction(()=>document.querySelector('#cart-quotation footer button:first-child:enabled'));
        console.log('STATE after deletion',requests);
        assert.deepEqual(requests,['recover']);
        assert.equal(await page.$eval('#cart-quotation h2',el=>el.innerText),'Quote deleted.');
        await snap('removed-before-retry');
        assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
        await press('Escape');
        await wait('.kb-extra summary:focus');
        const replay=await page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-quotation',data:JSON.stringify(data),quietStatuses:[404,409,410]
        },()=>resolve(200),xhr=>resolve(xhr.status))),payload);
        assert.equal(replay,410);
        const marker=await db.collection('quotes').findOne({_id:fresh._id});
        assert.deepEqual(Object.keys(marker).sort(),['_id','branch_id','counter_removed','license']);
        assert.equal(marker.counter_removed,true);
        const lookup=await page.evaluate(id=>new Promise(resolve=>window.PosnicPro.get({
            url:'quotes/'+id,quietStatuses:[400,404]
        },()=>resolve(200),xhr=>resolve(xhr.status))),String(fresh._id));
        assert.ok([400,404].includes(lookup));
        console.log('STATE deleted reference cannot return',fresh.quote_id);
        assert.equal((await api({id:String(fresh._id)})).status,404);
        assert.equal((await api({search:fresh.quote_id})).body.rows.length,0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        return;
    }
    const recovery=request();
    await press('Enter');
    const lookup=JSON.parse((await recovery).postData());
    assert.equal(lookup.action,'recover');
    assert.equal(lookup.key,payload.key);
    assert.equal(lookup.items,undefined);
    await page.waitForFunction(()=>document.querySelector('#cart-quotation h2').innerText==='Quotation saved');
    const doc=await db.collection('quotes').findOne({counter_revision:payload.revision});
    assert.equal(doc.total,40);
    assert.equal(doc.items[0].qty,1);
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),0);
    await snap('saved-real-quote');
    await wait('#cart-quotation footer button:first-child:focus');
    assert.ok(await page.$('#view-cart-quotation:not([hidden])'));
    await press('Tab');
    await wait('#view-cart-quotation:focus');
    const opening=page.waitForRequest(r=>new URL(r.url()).searchParams.get('kind')==='quotes');
    await press('Enter');
    const target=new URL((await opening).url());
    assert.equal(target.searchParams.get('id'),String(doc._id));
    await wait('#quote-browser .qb-detail dl');
    assert.ok(await page.$eval('#quote-browser .qb-detail', (el,name)=>el.innerText.includes(name),doc.items[0].item_name));
    assert.equal(await page.$eval('#quote-browser h2',el=>el.textContent),doc.quote_id);
    await snap('direct-quote');
    await press('Escape');
    await wait('#product-query:focus');
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),0);
    console.log('STATE direct reference, one Escape to scanner',doc.quote_id);
    const send=changes=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-quotation',data:JSON.stringify(data),quietStatuses:[400,403,404,409,422]
    },body=>resolve(body.number),xhr=>resolve(xhr.status))),{...payload,...changes});
    assert.equal(await send({}),doc.quote_id);
    const uuid=()=>require('node:crypto').randomUUID();
    const otherKey=uuid();
    const pair=await Promise.all([send({key:otherKey}),send({key:otherKey})]);
    assert.ok(/^QUO-/.test(pair[0]));
    assert.equal(pair[0],pair[1]);
    assert.notEqual(pair[0],doc.quote_id);
    assert.equal(await db.collection('quotes').countDocuments({counter_revision:payload.revision}),2);
    if(!buyers)assert.equal(await send({action:'review',customer_id:String(docs[0]._id)}),403);
    assert.equal(await send({action:'recover',items:[]}),doc.quote_id);
    assert.equal(await send({revision:'0'.repeat(64)}),409);
    assert.equal(await send({key:require('node:crypto').randomUUID(),items:[{...payload.items[0],item_quantity:3}]}),409);
    assert.equal(await send({action:'recover',key:require('node:crypto').randomUUID()}),404);
    assert.equal(await send({expectedUser:'000000000000000000000000'}),409);
    console.log('STATE confirmed quote, replay and recovery',doc.quote_id);
    await db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{quotes_enable:false}});
    assert.equal((await api({id:String(docs[0]._id)})).status,403);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal(await send({}),403);
    assert.equal(await db.collection('quotes').countDocuments(),buyers?24:16);
    console.log('STATE quotes read, paging, search, DST, isolation, focus, removal, buyers',buyers);
};
