'use strict';

const assert=require('node:assert/strict');

// Run only in the synthetic shop created by sandbox.cjs.
exports.seed=async db=>{
    const branches=db.collection('branches');
    const branch=await branches.findOne({branch_name:'Test Bakery'});
    assert.equal(await db.collection('invoices').countDocuments(),0);
    await branches.updateOne({_id:branch._id},{$set:{invoices_enable:true,time_zone:'America/New_York'}});
    if(process.argv.includes('--invoice-draft')){
        const counters=db.collection('counters');
        const branchKey=String(branch._id);
        const oldQuote={_id:'quote-number:'+branchKey,seq:12};
        const oldInvoice={_id:'invoice-number:'+branchKey,seq:2000};
        const unrelated={_id:'shop-custom',seq:7};
        assert.equal(await counters.countDocuments(),0);
        await counters.insertMany([oldQuote,oldInvoice,unrelated]);
        const {ensureIndexOnce}=require('../../../api/src/db/ensure-index');
        const fields={kind:1,branch_key:1,license_key:1};
        const options={unique:true,name:'one_counter_per_scope'};
        assert.equal(await ensureIndexOnce(counters,fields,options),true);
        assert.deepEqual(await counters.findOne({_id:unrelated._id}),unrelated);
        for(const [record,kind] of [[oldQuote,'quote_id'],[oldInvoice,'invoice_id']]){
            assert.deepEqual(await counters.findOne({_id:record._id}),{
                ...record,kind,branch_key:branchKey,license_key:''
            });
        }
        await counters.insertOne({kind:'sales_id',branch_key:branchKey,license_key:String(branch.license),seq:43});
        console.log('STATE legacy invoice and quote numbers preserved, unique scope index active');
    }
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
        kind:'invoices',register_id:session.registerId,expectedUser:session.user,expectedBranch:session.branch,...query
    });

    await wait('.keyboard-sale');
    assert.equal(Boolean(await page.$('#save-invoice')),!!session.invoiceAccess?.write);
    if(process.argv.includes('--write-only') || process.argv.includes('--paired-invoices')){
        assert.equal(await invoiceDenied(page,session,'check-issue'),403);
        assert.equal(await invoiceDenied(page,session,'issue'),403);
        for(const action of ['payment','check-payment'])assert.equal(await invoiceDenied(page,session,action),403);
        console.log('STATE manual payment and status access refused');
    }
    if(process.argv.includes('--write-only')){
        assert.equal(await page.$('#saved-invoices'),null);
        assert.equal((await api({})).status,403);
        assert.equal(await invoiceDenied(page,session),403);
        console.log('STATE write-only invoice access denied');
        return;
    }
    if(process.argv.includes('--paired-invoices')){
        assert.equal(session.invoiceAccess.write,false);
        assert.equal((await api({})).status,200);
        assert.equal(await invoiceDenied(page,session),403);
        assert.equal(await db.collection('invoices').countDocuments(),14);
        console.log('STATE paired till read only, invoice review denied');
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
    await require('./document-filters.cjs')(page,'invoice');
    await require('./document-pages.cjs')(page,'invoice');
    await page.click('#invoice-browser footer button:last-child');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===2,{},list);
    await snap('invoices-second-page');
    await page.focus('#invoice-query');
    await page.keyboard.sendCharacter('1000');
    await press('ArrowDown');
    await page.waitForFunction(list=>document.querySelector(list).childElementCount===1,{},list);
    assert.ok(await page.$(list+' button:focus'),'Fast down arrow should reach the matching document');
    await press('Enter');
    const content='#invoice-browser .qb-detail';
    await wait(content+' dl');
    const text=await page.$eval(content,e=>e.innerText);
    assert.match(text,/Tea · 茶/);
    assert.match(text,/KWD\s*41[.]000/);
    assert.equal(text.includes('Orchid Bakery'),buyers);
    // A read-only foreign-currency invoice allows the authorized preview dialogs only.
    const previews=await page.$$eval(content+' button', buttons=>buttons.map(button=>[
        button.id,button.getAttribute('aria-haspopup')
    ]));
    assert.deepEqual(previews,[
        ...(detail.paperRevision || detail.previewRevision ? [['invoice-preview-pdf','dialog']] : []),
        ...(detail.paperRevision ? [['invoice-preview-message','dialog']] : [])
    ]);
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
    if(process.argv.includes('--invoice-draft'))await exerciseDraft(page,db,session,snap,wait,press,api);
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
        if(lang==='ar')assert.deepEqual(await page.$eval(row+' bdi',el=>{
            const style=getComputedStyle(el);
            return [style.direction,style.textAlign];
        }),['ltr','right']);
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

function invoiceDenied(page,session,action='review'){
    return page.evaluate(([register_id,action])=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-invoice',data:JSON.stringify({register_id,action}),quietStatuses:[403]
    },()=>resolve(200),xhr=>resolve(xhr.status))),[session.registerId,action]);
}

async function exerciseDraft(page,db,session,snap,wait,press,api){
    const ledger=db.collection('invoices');
    const counts=async()=>Promise.all(['sales','stocklogs','quotes'].map(k=>db.collection(k).countDocuments()));
    const before=await counts();
    const request=()=>page.waitForRequest(r=>new URL(r.url()).pathname==='/sales/keyboard-invoice');
    const open=async()=>{
        await page.keyboard.down('Alt');
        try{await press('i');}finally{await page.keyboard.up('Alt');}
        await wait('#cart-invoice .primary:not([hidden])');
    };
    const issueNamed=process.argv.includes('--invoice-issue');
    const layout=process.argv.includes('--issue-touch')?'grid':process.argv.includes('--issue-modern')?'modern':'keyboard';
    const discounted=issueNamed && layout!=='keyboard';
    const due=discounted?34:40;
    const reason='Damaged box · 店頭 <QA>';
    const storedReason='Damaged box · 店頭 &lt;QA&gt;';
    const activate=async selector=>{
        if(layout==='keyboard')return press('Enter');
        const el=await wait(selector);
        await el.scrollIntoView();
        const hit=await el.evaluate(button=>{
            const b=button.getBoundingClientRect();
            return {height:b.height,inside:button.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))};
        });
        assert.ok(hit.inside && hit.height>=44,selector+' '+JSON.stringify(hit));
        if(layout==='grid')await el.tap();
        else await el.click();
    };
    if(issueNamed){
        const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
        await db.collection('customers').insertOne({branch_id:branch._id,license:branch.license,
            name:'River Books',is_deleted:false,phone:'5550123',creditLimit:due-1,creditLimitUnit:{amount:due-1,currencyCode:session.currency,currencyDigits:session.digits}});
        await page.click('#choose-customer');
        await wait('#customer-picker input:focus');
        await page.keyboard.sendCharacter('River Books');
        await page.waitForFunction(()=>document.querySelector('#customer-picker .customer-result')?.innerText.includes('River Books'));
        await press('ArrowDown');
        await wait('#customer-picker .customer-result:focus');
        await press('Enter');
        await wait('#product-query:focus');
    }
    const seller=process.argv.includes('--seller');
    if(seller){
        await press('F2');
        await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
        await press('Enter');
        await wait('.seller-trigger.assigned');
    }
    if(discounted){
        await press('F2');
        await page.keyboard.down('Alt');
        try{await press('9');}finally{await page.keyboard.up('Alt');}
        await wait('#line-discount[open] input:focus');
        await page.keyboard.sendCharacter('10%');
        await wait('#line-discount [type=submit]:enabled');
        await press('Enter');
        await wait('.edit-discount[data-applied]');
        await page.focus('.discount input');
        await page.keyboard.sendCharacter('2');
        await wait('#discount-note');
        await page.focus('#discount-note');
        await page.keyboard.sendCharacter(reason);
        await wait('#kb-save:enabled');
        await page.select('.layout-choice',layout);
        if(layout==='grid')await page.setViewport({width:1024,height:768});
        await snap('adjusted-basket');
    }
    await press('F2');
    const inspectShift=process.argv.includes('--shift-roundtrip')&&process.argv.includes('--invoice-payment');
    const postConflict=process.argv.includes('--invoice-post-conflict');
    const restart=postConflict || process.argv.includes('--invoice-reload');
    const shiftAmount=key=>page.$eval('#shift-summary [data-shift='+key+']',e=>Number(e.textContent.replace(/[^0-9.-]/g,'')));
    if(inspectShift){
        await page.keyboard.down('Alt');
        try{await press('g');}finally{await page.keyboard.up('Alt');}
        await wait('#shift-summary [data-shift=expected]');
        assert.equal(await shiftAmount('expected'),100);
        assert.equal(await page.$('#shift-summary [data-shift=collections]'),null);
        assert.equal((await api({kind:'register-summary',expectedBranch:'different'})).status,409);
        assert.equal((await api({kind:'register-summary',register_id:'000000000000000000000000'})).status,409);
        assert.equal(await page.$('#shift-details:not([hidden])'),null);
        await snap('shift-basket');
        await press('Escape');
        await wait('#product-query:focus');
    }
    await open();
    if(seller)assert.match(await page.$eval('#cart-invoice [role=status]',e=>e.innerText),/Meena/);
    if(discounted)assert.ok(await page.$eval('#cart-invoice [role=status]',(e,s)=>e.textContent.includes(s),reason));
    await snap('review-draft');
    await press('Escape');
    assert.equal(await ledger.countDocuments(),14);
    await press('F2');
    await open();
    // Lose the confirmation only after the real draft insert succeeds.
    await page.evaluate(()=>{
        const client=window.PosnicPro,post=client.post;
        client.post=function(options,done,fail){
            if(options.url!=='sales/keyboard-invoice')return post.apply(this,arguments);
            client.post=post;
            return post.call(this,options,()=>fail({status:0}),fail);
        };
    });
    const capture=request();
    await page.click('#cart-invoice .primary');
    const payload=JSON.parse((await capture).postData());
    await wait('#cart-invoice [role=alert]:not(:empty)');
    await wait('#cart-invoice .primary:focus');
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
    assert.equal(await ledger.countDocuments(),15);
    await snap('uncertain-draft');
    const recovery=request();
    await press('Enter');
    const lookup=JSON.parse((await recovery).postData());
    assert.equal(lookup.action,'recover');
    assert.equal(lookup.key,payload.key);
    assert.equal(lookup.items,undefined);
    await wait('#view-cart-invoice:not([hidden])');
    const doc=await ledger.findOne({counter_revision:payload.revision});
    assert.equal(doc.status,'draft');
    assert.match(doc.invoice_id,/2001$/);
    const counters=db.collection('counters');
    const seq=await counters.findOne({_id:'invoice-number:'+session.branch});
    assert.equal(seq.license_key,String(doc.license));
    assert.equal(seq.kind,'invoice_id');
    assert.equal((await counters.findOne({kind:'sales_id'})).seq,43);
    assert.equal(doc.total,due);
    if(discounted){
        assert.equal(doc.items[0].discount.computed,4);
        assert.equal(doc.discount.computed,2);
        assert.equal(doc.counter_discount_note,storedReason);
        assert.ok(!doc.notes.includes('Damaged box'));
        assert.equal(lookup.discount_description,undefined);
        assert.equal((await api({id:String(doc._id)})).body.discountNote,storedReason);
        assert.equal((await api({search:doc.invoice_id})).body.rows[0].discountNote,undefined);
    }
    assert.equal(doc.currencyCode,session.currency);
    assert.equal(doc.items[0].qty,1);
    assert.equal(doc.sale_id,null);
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),0);
    await snap('saved-draft');
    await press('Tab');
    await wait('#view-cart-invoice:focus');
    await press('Enter');
    await wait('#invoice-browser .qb-detail dl');
    assert.equal(await page.$eval('#invoice-browser h2',e=>e.textContent),doc.invoice_id);
    if(seller){
        assert.deepEqual(doc.counter_seller,{id:'000000000000000000000154',code:'S014',via:'badge',name:'Meena'});
        assert.ok(!JSON.stringify(doc).includes('PNSELL1-'));
        assert.match(await page.$eval('#invoice-browser .qb-detail',e=>e.innerText),/Meena/);
        assert.equal((await api({id:String(doc._id)})).body.seller,'Meena');
        assert.equal(await db.collection('sales').countDocuments(),0);
    }else assert.equal(doc.counter_seller,undefined);
    assert.equal(await page.$('#invoice-check-sale'),null);
    await snap('direct-draft');
    if(issueNamed){
        const postIssue=changes=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-invoice',data:JSON.stringify(data),quietStatuses:[400,403,409]
        },()=>resolve(200),xhr=>resolve(xhr.status))),{
            action:'issue',id:String(doc._id),confirm:true,expectedUser:session.user,expectedBranch:session.branch,
            currency:session.currency,digits:session.digits,register_id:session.registerId,
            reviewedAt:doc.updated_date.toISOString(),reviewedTotal:doc.total,...changes
        });
        assert.equal(await postIssue({confirm:false}),400);
        assert.equal(await postIssue({expectedBranch:'000000000000000000000000'}),409);
        assert.equal(await postIssue({reviewedTotal:1}),409);
        await wait('#invoice-issue');
        await page.focus('#invoice-issue');
        await activate('#invoice-issue');
        await wait('#invoice-cancel-issue:focus');
        assert.ok((await page.$eval('#invoice-unpaid',e=>e.textContent)).includes(due+'.00'));
        if(discounted)assert.ok(await page.$eval('#invoice-browser .qb-detail',(e,s)=>e.textContent.includes(s),reason));
        await snap('confirm-issue');
        await activate('#invoice-cancel-issue');
        await wait('#invoice-issue:focus');
        assert.deepEqual(await counts(),before);
        const submit=async()=>{
            await activate('#invoice-issue');
            await wait('#invoice-cancel-issue:focus');
            await press('Tab');
            await wait('#invoice-confirm-issue:focus');
            const post=request();
            await activate('#invoice-confirm-issue');
            const body=JSON.parse((await post).postData());
            assert.equal(body.action,'issue');
            assert.equal(body.id,String(doc._id));
            assert.equal(body.customer_id,undefined);
        };
        await submit();
        await wait('#invoice-retry:focus');
        console.log('STATE invoice decline',await page.$eval('#invoice-browser [role=alert]',e=>e.innerText));
        assert.match(await page.$eval('#invoice-browser [role=alert]',e=>e.innerText),/credit limit/i);
        assert.deepEqual(await counts(),before);
        await db.collection('customers').updateOne({_id:doc.customer_id},{$set:{creditLimit:due,creditLimitUnit:{amount:due,currencyCode:session.currency,currencyDigits:session.digits}}});
        await activate('#invoice-retry');
        await wait('#invoice-issue');
        await page.focus('#invoice-issue');
        await submit();
        await wait('#invoice-browser h2:focus');
        await wait('#invoice-browser .qb-detail dl');
        assert.equal(await page.$('#invoice-issue'),null);
        await snap('issued');
        const saved=await ledger.findOne({_id:doc._id});
        assert.equal(saved.status,'unpaid');
        assert.equal(saved.balance,due);
        assert.equal(await postIssue({}),409);
        const sale=await db.collection('sales').findOne({_id:doc._id});
        assert.equal(String(sale.customer_id),String(doc.customer_id));
        assert.equal(sale.payment_pending,due);
        assert.equal(sale.sales_total,due);
        if(discounted)assert.equal(sale.discount_description,storedReason);
        console.log('STATE invoice confirmed',layout,doc.total,saved.balance,sale.payment_pending);
        if(seller)assert.equal(sale.salesperson_credit.id,doc.counter_seller.id);
        else assert.equal(sale.salesperson_credit,undefined);
        if(process.argv.includes('--invoice-payment')){
            assert.equal(sale.currencyCode,saved.currencyCode);
            assert.equal(sale.currencyDigits,saved.currencyDigits);
            const startPayment=async()=>{
                await wait('#invoice-receive');
                await page.focus('#invoice-receive');
                await activate('#invoice-receive');
                await wait('#invoice-received:focus');
            };
            const confirmPayment=async()=>{
                await press('Enter');
                await wait('#invoice-revise:focus');
                await snap('verify-payment');
                await press('Tab');
                await wait('#invoice-confirm:focus');
                const sent=request();
                await activate('#invoice-confirm');
                return JSON.parse((await sent).postData());
            };
            await startPayment();
            assert.ok(await page.$eval('#invoice-method',el=>Array.from(el.options).every(o=>['Cash','Card','UPI'].includes(o.value))));
            const offer=(await api({id:String(doc._id)})).body;
            const upi=process.argv.includes('--upi');
            assert.deepEqual(offer.methods.slice().sort(),upi?['Card','Cash','UPI']:['Card','Cash']);
            const attempt={action:'payment',request_id:'invalid-manual-payment',amount:10,method:'Cash',
                expectedBalance:due,revision:offer.revision,paymentReview:offer.paymentReview};
            for(const change of [{method:upi?'Other':'UPI'},{amount:due+1},{paymentReview:'changed'},{revision:2}])
                assert.equal(await postIssue({...attempt,...change}),409);
            for(const change of [{amount:0},{amount:1.001},{confirm:false},{reference:'A'.repeat(81)}])
                assert.equal(await postIssue({...attempt,...change}),400);
            assert.equal((await ledger.findOne({_id:doc._id})).balance,due);
            await snap('payment');
            await page.keyboard.type(String(due+1));
            await press('Enter');
            await wait('#invoice-received[aria-invalid=true]');
            await page.focus('#invoice-cancel-payment');
            await activate('#invoice-cancel-payment');
            await wait('#invoice-receive:focus');
            await startPayment();
            await page.keyboard.type('10');
            const firstMethod=upi?'UPI':'Card';
            await press('Tab');
            await wait('#invoice-method:focus');
            await press(firstMethod[0].toLowerCase());
            await press('Tab');
            await wait('#invoice-reference:focus');
            await page.keyboard.type('TEST-10');
            const loseReply=()=>page.evaluate(()=>{
                const client=window.PosnicPro,post=client.post;
                client.post=function(options,done,fail){
                    if(options.url!=='sales/keyboard-invoice')return post.apply(this,arguments);
                    client.post=post;
                    return post.call(this,options,()=>fail({status:0}),fail);
                };
            });
            if(restart && !postConflict)await loseReply();
            const payment=postConflict ? await require('./shop.cjs').withDrawerConflict(async()=>{
                const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-invoice'
                    && r.request().method()==='POST' && JSON.parse(r.request().postData()).action==='payment');
                const sent=await confirmPayment();
                assert.equal((await response).status(),503);
                const pending=await db.collection('sales').findOne({_id:doc._id});
                assert.equal(pending.invoice_payment_pending,sent.request_id);
                assert.equal((await ledger.findOne({_id:doc._id})).balance,due);
                console.log('STATE counter post-claim conflict 503, original request pending');
                return sent;
            }) : await confirmPayment();
            assert.equal(payment.method,firstMethod);
            assert.equal(payment.reference,'TEST-10');
            assert.equal(payment.action,'payment');
            assert.equal(payment.amount,10);
            if(restart){
                await wait('#invoice-retry:focus');
                if(process.argv.includes('--invoice-no-pointer')){
                    assert.ok(postConflict,'Only discard a test pointer after verifying a durable server claim');
                    const removed=await page.evaluate(({id,request,register})=>{
                        if(location.hostname!=='127.0.0.1' && location.hostname!=='localhost')return false;
                        const keys=Object.keys(localStorage).filter(k=>k.startsWith('posnic.invoice.pending.v1:'));
                        if(keys.length!==1 || JSON.parse(keys[0].slice(keys[0].indexOf(':')+1)).at(-1)!==id)return false;
                        const saved=JSON.parse(localStorage.getItem(keys[0]));
                        if(saved.request_id!==request || saved.register_id!==register)return false;
                        localStorage.removeItem(keys[0]);
                        return localStorage.getItem(keys[0])===null;
                    },{id:String(doc._id),request:payment.request_id,register:session.registerId});
                    assert.equal(removed,true);
                    console.log('STATE synthetic pointer absent before reload, server claim retained');
                }
                if(process.argv.includes('--invoice-layout-switch')){
                    const counter=page.url();
                    await page.goto(new URL('dashboard.html#/invoices/'+doc._id,counter).href);
                    try {
                        await page.waitForSelector('#ie_pay_open',{visible:true,timeout:30000});
                    } catch(error) {
                        await snap('classic-recovery-failure');
                        console.log('STATE Classic recovery route and action',await page.evaluate(id=>[
                            location.hash.endsWith('/'+id), !!window.PosnicPro?.invoices,
                            String(window.PosnicPro?.invoices?._current?._id)===id,
                            !!document.querySelector('#ie_pay_open'),
                            !!document.querySelector('.keyboard-sale')
                        ].join(','),String(doc._id)));
                        throw error;
                    }
                    assert.match(await page.$eval('#ie_pay_open',el=>el.textContent),/Check payment status/i);
                    await page.focus('#ie_pay_open');
                    await press('Enter');
                    await wait('#ie_pay_confirm:focus');
                    assert.equal(await page.$eval('#ie_pay_amount',el=>el.disabled && !el.getClientRects().length),true);
                    await snap('classic-check');
                    await page.goto(counter);
                    console.log('STATE Classic kept counter receipt status-only across navigation');
                }else await page.reload({waitUntil:'domcontentloaded'});
                await wait(layout==='grid'?'.coupon-more summary':'.kb-extra summary');
                if(layout==='keyboard'){
                    await press('F2');
                    await page.keyboard.down('Alt');
                    try{await press('a');}finally{await page.keyboard.up('Alt');}
                    await wait('.kb-extra[open] .kb-menu button:focus');
                    const count=await page.$$eval('.kb-menu button',buttons=>buttons.length);
                    for(let i=0;i<count && !await page.$('#saved-invoices:focus');i++)await press('Tab');
                    assert.ok(await page.$('#saved-invoices:focus'),'Saved invoices reachable from More');
                    await press('Enter');
                }else if(layout==='grid'){
                    await page.tap('.coupon-more summary');
                    await page.tap('#saved-invoices');
                }else{
                    await page.click('.kb-extra summary');
                    await page.click('#saved-invoices');
                }
                await wait('#invoice-query:focus');
                await page.keyboard.sendCharacter(doc.invoice_id);
                const row='#invoice-browser button[data-id="'+doc._id+'"]';
                await wait(row);
                const pendingRow=await page.$eval(row,el=>el.innerText);
                assert.match(pendingRow,/Check payment status/i);
                assert.doesNotMatch(pendingRow,/Balance due|Overdue|Unpaid|Partially paid|Due date/i);
                const geometry=await page.$eval(row,el=>{
                    const label=el.querySelector('strong');
                    return [el.clientHeight,label.clientWidth,label.scrollWidth,el.scrollWidth-el.clientWidth];
                });
                console.log('STATE recovery row height, label width, content width, overflow',geometry);
                assert.equal(geometry[1],geometry[2]);
                assert.ok(geometry[3]<=1);
                await snap('payment-list-recovery');
                if(layout==='grid')await page.tap(row);
                else{
                    await press('ArrowDown');
                    await wait(row+':focus');
                    await press('Enter');
                }
                await wait('#invoice-receive, #invoice-resume');
                await snap('payment-reload');
                const detailText=()=>page.$eval('#invoice-browser .qb-detail',el=>el.innerText);
                const pendingText=await detailText();
                assert.equal(await page.$('#invoice-preview-pdf, #invoice-preview-message'),null);
                assert.match(pendingText,/Payment confirmation pending/i);
                assert.doesNotMatch(pendingText,/\b(?:Unpaid|Paid|Balance due|Overdue|Due date)\b/i);
                assert.match(pendingText,/\bTotal\b/i);
                assert.equal(await page.$eval('.invoice-payment button',el=>el.id),'invoice-resume');
                assert.equal(await page.$('#invoice-receive'),null);
                await wait('#invoice-resume:focus');
                assert.ok(await page.$eval('#invoice-resume',button=>{
                    const box=button.getBoundingClientRect(),warning=button.parentElement.querySelector('strong').getBoundingClientRect();
                    return box.height>=44 && warning.top>=0 &&
                        button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
                }), 'Payment check must be reachable without scrolling');
                const verify=request();
                await activate('#invoice-resume');
                const check=JSON.parse((await verify).postData());
                assert.equal(check.action,'check-payment');
                assert.equal(check.request_id,payment.request_id);
                assert.equal(check.amount,undefined);
                assert.equal(check.reference,undefined);
                await wait('#invoice-browser h2:focus');
                const confirmedText=await detailText();
                assert.ok(await page.$('#invoice-preview-pdf'));
                assert.match(confirmedText,/Balance due/i);
                assert.match(confirmedText,/Partially paid/i);
                console.log('STATE pending amounts withheld until original payment confirmed');
                assert.equal((await db.collection('sales').findOne({_id:doc._id})).invoice_payment_receipts.length,1);
                assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(key=>key.startsWith('posnic.invoice.pending.v1:'))),false);
                console.log('STATE reloaded partial payment, status only and one receipt',layout);
            }
            await wait('#invoice-receive');
            await snap('partial');
            assert.equal((await ledger.findOne({_id:doc._id})).balance,due-10);
            assert.equal(await postIssue({...payment,request_id:'stale-review'}),409);
            assert.equal(await postIssue({action:'check-payment',request_id:'missing'}),409);
            // Recreate interruption after the mirror write, before clearing
            // the claim. Recovery must use the stored amount exactly once.
            const sales=db.collection('sales');
            await sales.updateOne({_id:doc._id},{$set:{invoice_payment_pending:payment.request_id}});
            assert.equal(await postIssue({action:'check-payment',request_id:payment.request_id,amount:99}),200);
            assert.equal((await sales.findOne({_id:doc._id})).invoice_payment_pending,undefined);
            await startPayment();
            assert.equal(await page.$eval('#invoice-browser [role=status]',el=>el.textContent),'');
            await loseReply();
            const final=await confirmPayment();
            await wait('#invoice-retry:focus');
            const retry=request();
            await activate('#invoice-retry');
            const check=JSON.parse((await retry).postData());
            assert.equal(check.action,'check-payment');
            assert.equal(check.request_id,final.request_id);
            assert.equal(check.amount,undefined);
            await wait('#invoice-browser h2:focus');
            assert.equal(await page.$('#invoice-receive'),null);
            await snap('paid');
            const paid=await ledger.findOne({_id:doc._id});
            assert.equal(paid.status,'paid');
            assert.equal(paid.balance,0);
            assert.equal(paid.payment_revision,2);
            const settled=await db.collection('sales').findOne({_id:doc._id});
            assert.equal(settled.payment_pending,0);
            if(process.argv.includes('--shift-roundtrip')){
                const shift=await db.collection('cashregister').findOne({register_status:'Opened'});
                assert.equal(String(shift._id),session.registerId);
                assert.equal(shift.invoice_payment_locks.length,0);
                assert.deepEqual(shift.invoice_collections.map(r=>[r.method,r.amount,r.request_id]),[
                    [firstMethod.toLowerCase(),10,payment.request_id],['cash',due-10,final.request_id]
                ]);
                console.log('STATE two register collections matched original requests with no remaining locks');
            }
            assert.deepEqual(settled.invoice_payment_receipts.map(r=>r.input.method),[firstMethod,'Cash']);
            assert.equal(settled.invoice_payment_receipts[0].input.reference,'TEST-10');
            console.log('STATE reviewed tenders, reference, wrong method and malformed inputs',firstMethod,'Cash');
            assert.deepEqual(settled.invoice_payment_receipts.map(row=>row.amount),[10,due-10]);
            assert.equal(await db.collection('transaction').countDocuments({customer_id:doc.customer_id,type:'in'}),2);
            console.log('STATE partial, stale, missing, lost response, status only, ledger passed');
        }
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        await press('Escape');
        if(restart && process.argv.includes('--invoice-payment')){
            // A reopened bill belongs to the list, not the original direct issue dialog.
            await wait('#invoice-browser .qb-rows button:focus');
            await press('Escape');
            await wait(layout==='grid'?'.coupon-more summary:focus':'.kb-extra summary:focus');
            await press('F2');
        }
        await wait('#product-query:focus');
        console.log('STATE named invoice cancel, credit refusal, retry, unpaid, stock, focus passed',seller?'seller assigned':'no seller');
        if(process.argv.includes('--shift-roundtrip')&&process.argv.includes('--invoice-payment')){
            await page.click('#review-shift');
            await wait('#shift-summary [data-shift=expected]');
            assert.equal(await shiftAmount('expected'),100+due-10);
            assert.equal(await shiftAmount('cash'),due-10);
            assert.equal(await shiftAmount('invoice-payments'),due);
            assert.equal(await page.$('#shift-summary [data-shift=received]'),null);
            assert.equal(await shiftAmount('sales'),0);
            await snap('shift-detail');
            if(layout==='grid'){
                const previous=page.viewport();
                await page.setViewport({width:390,height:700});
                await wait('#shift-details');
                await snap('shift-narrow');
                assert.ok(await page.$eval('#shift-summary',panel=>{
                    // Recovery actions are deliberately absent on a reconciled drawer.
                    const buttons=[...panel.querySelectorAll('button')].filter(button=>button.getClientRects().length);
                    return buttons.length===3 && buttons.every(button=>button.parentElement.tagName==='FOOTER') &&
                        panel.scrollWidth<=panel.clientWidth && buttons.every(button=>{
                        const r=button.getBoundingClientRect();
                        return r.height>=44 && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                    });
                }));
                await page.setViewport(previous);
            }
            await page.evaluate(()=>{
                const client=window.PosnicPro;
                const get=client.get;
                client.get=function(options,done,fail){
                    if(options.data?.kind!=='register-summary')return get.call(this,options,done,fail);
                    client.get=get;
                    fail({status:409});
                };
            });
            await page.click('#shift-summary footer button');
            await wait('#shift-summary:has(dl[hidden]) footer button:first-child:enabled');
            assert.equal(await page.$('#shift-details:not([hidden])'),null);
            await snap('shift-retry');
            assert.equal(await page.$('#shift-summary dd'),null);
            await page.click('#shift-summary footer button');
            await wait('#shift-summary [data-shift=expected]');
            assert.equal(await shiftAmount('expected'),100+due-10);
            await press('Escape');
            await wait('#review-shift:focus');
            console.log('STATE shift summary, collections, failure, retry, focus passed');
            const expected=100+due-10;
            const origin=new URL(page.url()).origin;
            assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
            const preferred=await page.$eval('.layout-choice',el=>el.value);
            await page.click('#review-shift');
            await wait('#shift-details');
            await page.keyboard.down('Shift');
            try{await press('Tab');}finally{await page.keyboard.up('Shift');}
            await wait('#shift-details:focus');
            await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),press('Enter')]);
            assert.equal(new URL(page.url()).hash,'#/registers');
            console.log('STATE register details reached from summary');
            await page.waitForSelector('#register-back-sale',{visible:true,timeout:60000});
            assert.ok(await page.evaluate(()=>document.querySelector('#counted_cash_amount').getBoundingClientRect().top <
                document.querySelector('#register_overview_row').getBoundingClientRect().top));
            await page.waitForFunction(()=>document.querySelector('.register-payment-note link')?.sheet,{timeout:12000});
            const view=await page.evaluate(()=>{
                const rect=selector=>document.querySelector(selector).getBoundingClientRect();
                return {
                    note:rect('#register-note-open').height,
                    date:rect('#open_date').height,
                    counted:rect('#counted_cash_amount').top,
                    action:rect('#register-count-notes').height,
                    viewport:innerHeight
                };
            });
            console.log('STATE till dimensions',JSON.stringify(view));
            const cashButtons=await page.$$eval('.buttoncashed > button',buttons=>buttons.map(button=>{
                const text=document.createRange();
                text.selectNodeContents(button);
                return [button.textContent.trim(),text.getClientRects().length,button.offsetHeight>=44,
                    button.scrollWidth<=button.clientWidth];
            }));
            assert.deepEqual(cashButtons,[['Cash In',1,true,true],['Cash Out',1,true,true]]);
            const contrast=await page.$$eval('.buttoncashed > button',buttons=>buttons.map(button=>{
                const light=rgb=>rgb.match(/\d+/g).slice(0,3).reduce((sum,channel,i)=>{
                    const x=Number(channel)/255;
                    return sum+[0.2126,0.7152,0.0722][i]*(x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
                },0);
                const style=getComputedStyle(button);
                const a=light(style.color),b=light(style.backgroundColor);
                return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
            }));
            console.log('STATE cash action contrast',JSON.stringify(contrast));
            assert.ok(contrast.every(value=>value>=4.5));
            await snap('till-first');
            const field='#register_add_payment_description';
            const notePanel='#register-note-dialog';
            const submitNote=async()=>{
                await page.keyboard.down('Control');
                try{await press('Enter');}finally{await page.keyboard.up('Control');}
            };
            const handover='Float checked · காலை · 交接';
            await page.focus('#register-note-open');
            await press('Enter');
            await wait(field+':focus');
            await page.keyboard.sendCharacter(handover);
            await page.evaluate(()=>{
                const original=PosnicPro.request;
                window.noteAttempts=0;
                PosnicPro.request=function(options,done,fail){
                    if(options.url!=='registers/registerPaymentNote')return original.call(this,options,done,fail);
                    window.noteAttempts++;
                    if(window.noteAttempts===1){
                        window.rejectNote=()=>fail({status:409});
                        return;
                    }
                    PosnicPro.request=original;
                    // Only drop a response after a real, acknowledged save.
                    return original.call(this,options,result=>{
                        window.noteWritten=result.type==='success';
                        fail({status:0});
                    },fail);
                };
            });
            await submitNote();
            await wait(notePanel+'[aria-busy=true]');
            await press('Escape');
            await submitNote();
            assert.ok(await page.$(notePanel+'[open]'));
            assert.ok(await page.$('#register_cloeButton:disabled'));
            assert.ok(await page.$('#register-back-sale:disabled'));
            assert.equal(await page.evaluate(()=>window.noteAttempts),1);
            await page.evaluate(()=>window.rejectNote());
            await wait(notePanel+'[aria-busy=false] button.btn-primary:enabled');
            assert.equal(await page.$eval(field,el=>el.value),handover);
            await snap('note-retry');
            await submitNote();
            await wait('#register-note-open:focus');
            assert.equal(await page.evaluate(()=>window.noteWritten),true);
            assert.equal(await page.evaluate(()=>window.noteAttempts),2);
            assert.ok((await page.$eval('#register-note-open',el=>el.textContent)).includes(handover));
            await snap('note-saved');
            console.log('STATE note refusal, pending guards, retry and lost reply passed');
            assert.ok(view.counted>0 && view.counted<view.viewport && view.action>=44);
            if(process.argv.includes('--issue-touch')){
                await page.click('#register-count-notes');
                await wait('#register_render_amount input:focus');
                await press('3');
                let prompt;
                page.once('dialog',async d=>{prompt=d.type();await d.dismiss();});
                await page.click('#register-back-sale');
                await wait('#register-back-sale:focus');
                assert.equal(prompt,'confirm');
                assert.equal(await page.$eval('#register_render_amount input',el=>el.value),'3');
                await page.click('#register-count-notes');
                await press('Backspace');
                assert.equal(await page.$eval('#register_render_amount input',el=>el.value),'');
            }
            await page.focus('#register-back-sale');
            await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),press('Enter')]);
            await page.waitForSelector('#product-query:focus',{visible:true,timeout:60000});
            assert.equal(await page.$eval('.layout-choice',el=>el.value),preferred);
            await snap('till-return');
            await page.click('#review-shift');
            await wait('#shift-details');
            await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.click('#shift-details')]);
            await page.waitForSelector('#register-count-notes',{visible:true,timeout:60000});
            await page.click('#register-note-open');
            await wait(field+':focus');
            assert.equal(await page.$eval(field,el=>el.value),handover);
            await page.keyboard.sendCharacter(' unsaved');
            await press('Escape');
            await wait('#register-note-open:focus');
            assert.ok(!(await page.$eval('#register-note-open',el=>el.textContent)).includes('unsaved'));
            assert.equal(await page.$eval(field,el=>el.value),handover);
            console.log('STATE note survived navigation and cancellation');
            const movements=()=>page.evaluate(()=>['.cash_Intable','.cash_Outtable'].map(name=>
                document.querySelector(name).closest('table').getBoundingClientRect().height>0));
            assert.deepEqual(await movements(),[false,false]);
            await page.focus('#cash_button_out');
            await press('Enter');
            await wait('#cash_outbutton_amount:focus');
            await page.keyboard.type('9');
            await press('Tab');
            await wait('#cash_outbutton_note:focus');
            await page.keyboard.type('discard');
            await press('Escape');
            await wait('#cash_button_out:focus');
            assert.deepEqual(await page.$$eval('#cash_outbutton_amount,#cash_outbutton_note',els=>els.map(el=>el.value)),['','']);
            console.log('STATE cash movement cancelled, cleared and focus restored');
            let correctionLayout;
            if(process.argv.includes('--test-movements')){
                await page.evaluate(()=>{
                    const request=PosnicPro.request;
                    window.movementWrites=0;
                    PosnicPro.request=function(options,done,fail){
                        if(options.url!=='registers/registerInDetail')return request.call(this,options,done,fail);
                        window.movementWrites++;
                        if(window.movementWrites===2)PosnicPro.request=request;
                        if(window.movementWrites!==1)return request.call(this,options,done,fail);
                        return request.call(this,options,response=>{
                            window.movementAccepted=response.type==='success';
                            fail({status:0});
                        },fail);
                    };
                });
                for(const incoming of [true,false]){
                    const amount=incoming?'#cash_button_amount':'#cash_outbutton_amount';
                    await page.click(incoming?'#cash_button_in':'#cash_button_out');
                    await wait(amount+':focus');
                    await page.keyboard.type('5');
                    await press('Tab');
                    await page.keyboard.type(incoming?'Add change':'Return change');
                    await page.click(incoming?'#cash_button_Incheck':'#cash_button_Outcheck');
                    await page.waitForFunction(value=>PosnicPro.registers.reportReady &&
                        Number(document.querySelector('#expected_cash_amount').textContent)===value,
                        {timeout:30000},expected+(incoming?5:0));
                    assert.deepEqual(await movements(),[true,!incoming]);
                    assert.deepEqual(await page.evaluate(()=>[window.movementAccepted,window.movementWrites]),
                        [true,incoming?1:2]);
                    await wait((incoming?'#cash_button_in':'#cash_button_out')+':focus .movement-check');
                    assert.equal(await page.$eval('#cash-movement-status',el=>el.getAttribute('role')),'status');
                    assert.equal(await page.$eval(amount,el=>el.value),'');
                    if(incoming)console.log('STATE cash accepted, lost response recovered from one entry');
                    await snap(incoming?'cash-in':'cash-both');
                }
                assert.equal(await page.$$eval('.cashinout-row',rows=>rows.length),2);
                console.log('STATE two opposite cash movements balanced',expected);
                // Restrict only the local view. The controller tests cover service refusal.
                await page.evaluate(()=>{
                    const check=PosnicPro.posCan;
                    window.restoreMovementCheck=()=>{PosnicPro.posCan=check;};
                    PosnicPro.posCan=function(action){
                        return action!=='cash_in_out' && check.call(this,action);
                    };
                    PosnicPro.registers.cashReportRegister(document.querySelector('#register_id_hidden').value);
                });
                try{
                    await page.waitForFunction(()=>PosnicPro.registers.reportReady &&
                        document.querySelector('#cash_button_in').disabled,{timeout:30000});
                    assert.deepEqual(await movements(),[true,true]);
                    assert.equal(await page.$$eval('.delete-cashinout-btn',buttons=>buttons.length),0);
                    assert.equal(await page.$eval('.buttoncashed',el=>el.getBoundingClientRect().height),0);
                    assert.equal(Number(await page.$eval('#expected_cash_amount',el=>el.textContent)),expected);
                    assert.equal(await page.$eval('.cash_Intable',el=>
                        el.closest('table').querySelector('th:last-child').getBoundingClientRect().width),0);
                    const dock=await page.evaluate(()=>{
                        const header=document.querySelector('#settings .settings-page-heading');
                        const amount=document.querySelector('.cash_Outtable td:nth-child(2)');
                        const amountBox=amount.getBoundingClientRect();
                        return Array.from(document.querySelectorAll('#ai-assist-launch,#posnic-desktop-fab'))
                            .filter(el=>el.getClientRects().length)
                            .map(el=>{
                                const rect=el.getBoundingClientRect();
                                return {id:el.id,docked:header.contains(el),beforeAmount:rect.bottom<=amountBox.top,
                                    fits:rect.left>=0 && rect.right<=innerWidth};
                            });
                    });
                    console.log('STATE register tools',JSON.stringify(dock));
                    assert.ok(dock.length && dock.every(tool=>tool.docked && tool.beforeAmount && tool.fits));
                    await snap('cash-read-only');
                }finally{
                    await page.evaluate(()=>{
                        window.restoreMovementCheck();
                        delete window.restoreMovementCheck;
                        PosnicPro.registers.cashReportRegister(document.querySelector('#register_id_hidden').value);
                    });
                }
                await page.waitForFunction(()=>PosnicPro.registers.reportReady &&
                    !document.querySelector('#cash_button_in').disabled,{timeout:30000});
                assert.equal(await page.$$eval('.delete-cashinout-btn',buttons=>buttons.length),2);
                assert.ok(await page.$eval('.cash_Intable',el=>
                    el.closest('table').querySelector('th:last-child').getBoundingClientRect().width>0));
                console.log('STATE simulated cash permission removal and restoration retained both movements');
                if(process.argv.includes('--reverse-cash')){
                    const reason='#cash_reversal_reason';
                    const confirm='#confirm_delete_cashinout';
                    const original='.cash_Intable tr[data-index="0"] .delete-cashinout-btn';
                    const extra='.cash_Intable tr[data-index="2"] .delete-cashinout-btn';
                    await page.click('#cash_button_in');
                    await wait('#cash_button_amount:focus');
                    await page.keyboard.type('5');
                    await press('Tab');
                    await page.keyboard.sendCharacter('Extra change · 交接');
                    await page.click('#cash_button_Incheck');
                    await wait(extra);
                    const size=await page.$eval(extra,button=>{
                        const row=button.closest('tr');
                        const actor=row.querySelector('.register_user_fields');
                        const box=button.getBoundingClientRect();
                        const range=document.createRange();
                        range.selectNodeContents(actor);
                        return [box.width>=44,box.height>=44,range.getClientRects().length,row.scrollWidth<=row.clientWidth];
                    });
                    assert.deepEqual(size,[true,true,1,true]);
                    await page.focus(original);
                    await press('Enter');
                    await wait(reason+':focus');
                    assert.match(await page.$eval('#cashinout_type_text',e=>e.textContent),/#1.*Add change/);
                    await press('Escape');
                    await wait(original+':focus');
                    await page.focus(extra);
                    await press('Enter');
                    await wait(reason+':focus');
                    assert.match(await page.$eval('#cashinout_type_text',e=>e.textContent),/#3.*Extra change · 交接/);
                    await page.click(confirm);
                    await wait(reason+':focus');
                    await page.keyboard.type('Duplicate float');
                    await page.evaluate(()=>{
                        const request=PosnicPro.request;
                        window.refusedReversals=0;
                        PosnicPro.request=function(options,done,fail){
                            if(options.url!=='registers/deleteCashInOut')return request.call(this,options,done,fail);
                            window.refusedReversals++;
                            // Simulate a client dropping the reason in transit. Exercise the real API refusal.
                            const data=JSON.stringify({...JSON.parse(options.data),reason:''});
                            return request.call(this,{...options,data},done,xhr=>{
                                window.refusedStatus=xhr.status;
                                fail(xhr);
                            });
                        };
                        window.restoreReverse=()=>{PosnicPro.request=request;};
                    });
                    await page.click(confirm);
                    await wait(extra+':focus');
                    assert.deepEqual(await page.evaluate(()=>[window.refusedReversals,window.refusedStatus]),[1,409]);
                    correctionLayout=await page.$eval(extra,button=>{
                        const status=document.querySelector('#cash-movement-status');
                        const box=status.getBoundingClientRect();
                        const control=button.getBoundingClientRect();
                        return parseFloat(getComputedStyle(button).outlineWidth)>=2 &&
                            parseFloat(getComputedStyle(status).borderInlineStartWidth)>=3 &&
                            box.top>=0 && box.bottom<=innerHeight &&
                            (box.top>=control.bottom || box.right<=control.left || box.left>=control.right);
                    });
                    await snap('refused-correction');
                    assert.equal(await page.$$eval('.cashinout-row',rows=>rows.length),3);
                    assert.match(await page.$eval('#cash-movement-status',e=>e.textContent),/Check the entry/);
                    await page.evaluate(()=>window.restoreReverse());
                    await press('Enter');
                    await wait(reason+':focus');
                    assert.equal(await page.$eval(reason,e=>e.value),'Duplicate float');
                    console.log('STATE refused correction focused the same entry and restored the draft on explicit reopen');
                    await snap('reverse-cash');
                    await page.evaluate(()=>{
                        const request=PosnicPro.request;
                        window.reverseWrites=0;
                        PosnicPro.request=function(options,done,fail){
                            if(options.url!=='registers/deleteCashInOut')return request.call(this,options,done,fail);
                            window.reverseWrites++;
                            window.reverseIndex=JSON.parse(options.data).index;
                            window.sendReverse=()=>request.call(this,options,response=>{
                                PosnicPro.request=request;
                                window.reverseSaved=response.type==='success';
                                fail({status:0});
                            },fail);
                        };
                    });
                    await page.focus(confirm);
                    await press('Enter');
                    await wait(confirm+':disabled');
                    await press('Escape');
                    await page.evaluate(()=>document.querySelector('#confirm_delete_cashinout').click());
                    assert.deepEqual(await page.evaluate(()=>[window.reverseWrites,window.reverseIndex]),[1,2]);
                    await page.evaluate(()=>{window.sendReverse();});
                    await page.waitForFunction(value=>PosnicPro.registers.reportReady &&
                        document.querySelectorAll('.cashinout-row').length===4 &&
                        Number(document.querySelector('#expected_cash_amount').textContent)===value,
                        {timeout:45000},expected);
                    assert.ok(await page.evaluate(()=>window.reverseSaved));
                    assert.equal(await page.$$eval('.register-reversed',rows=>rows.length),2);
                    assert.ok(await page.$(original));
                    assert.equal(await page.$(extra),null);
                    assert.match(await page.$eval('.cash_Outtable',e=>e.textContent),/Duplicate float/);
                    await page.waitForFunction(()=>!document.querySelector('.modal-backdrop'));
                    assert.ok(await page.$eval('.cash_Outtable .register-reversed .movement-note',el=>{
                        const rect=el.getBoundingClientRect();
                        const history=el.closest('.movement-history').getBoundingClientRect();
                        return rect.top>=history.top && rect.bottom<=history.bottom;
                    }));
                    await snap('cash-corrected');
                    console.log('STATE reversed only entry 3 after cancellation, empty reason, repeat and lost reply',expected);
                }
            }
            await page.click('#register-count-notes');
            await wait('#register_render_amount input:focus');
            console.log('STATE active tally first, sale focus and denomination focus passed');
            if(process.argv.includes('--lost-invoice-register')){
                await page.waitForSelector('#counted_cash_amount',{visible:true,timeout:60000});
                // Clear only the synthetic browser's local drawer record. Keep
                // its Open flag and the actual shift with both payments.
                await page.evaluate(async()=>{
                    if(PosnicPro.local.get('userRegisterStatus')!=='Open')throw Error('Expected an active shift');
                    await db.currentregister.delete('1');
                });
                await page.reload({waitUntil:'domcontentloaded'});
                const resume='#register_overview_body .register-open-btn:has(.lang_resume)';
                await page.waitForSelector(resume,{visible:true,timeout:60000});
                assert.deepEqual(await page.$$eval(resume,buttons=>buttons.map(b=>b.closest('tr').cells[1].textContent.trim())),['Counter 703']);
                await page.focus(resume);
                await snap('invoice-resume');
                await press('Enter');
                const ok='#register_open_modal .btn-primary';
                await wait(ok);
                assert.equal(await page.$eval('#register_open_float',el=>el.getClientRects().length),0);
                const sent=page.waitForRequest(r=>new URL(r.url()).pathname==='/registers/registerAdd'&&r.method()==='POST');
                await page.focus(ok);
                await press('Enter');
                const body=JSON.parse((await sent).postData());
                assert.equal(body.resume_session_id,session.registerId);
                assert.equal(body.opening_float,0);
                console.log('STATE missing drawer recovered with original session and no new float');
            }
            try{
                await page.waitForSelector('#counted_cash_amount',{visible:true,timeout:60000});
            }catch(error){
                await snap('invoice-register-error');
                throw error;
            }
            await snap('invoice-tally');
            assert.equal(Number(await page.$eval('#expected_cash_amount',el=>el.textContent)),expected);
            assert.equal(await page.$eval('.register-invoice-share bdi',el=>el.textContent),due.toFixed(2));
            for(const [face,count] of [[100,1],[10,Math.floor((expected-100)/10)],[1,expected%10]]){
                if(!count)continue;
                const field='#register_render_amount input[data-face="'+face+'"]:enabled';
                await wait(field);
                await page.focus(field);
                await page.keyboard.type(String(count));
            }
            assert.equal(await page.$eval('#denomTotal',el=>el.textContent),expected.toFixed(2));
            await page.focus('#apply_register_count');
            await press('Enter');
            await wait('.editable-input input:focus');
            assert.equal(await page.$eval('.editable-input input:focus',el=>Number(el.value)),expected);
            await press('Enter');
            await page.waitForFunction(()=>document.querySelector('#diffrent_cash_amount')?.textContent==='0.00');
            await wait('#register_cloeButton:enabled');
            await page.focus('#register_cloeButton');
            await snap('invoice-counted');
            await page.evaluate(()=>{
                window.PosnicPro.registers.printSummaryFrame=html=>{
                    window.invoiceReport=new DOMParser().parseFromString(html,'text/html').body.textContent;
                };
            });
            const closing=page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/registerClose'&&r.request().method()==='POST');
            await press('Enter');
            assert.equal((await closing).status(),200);
            await page.waitForFunction(id=>window.invoiceReport?.includes(id),{},session.registerId);
            assert.ok(await page.evaluate(value=>window.invoiceReport.includes('Invoices · '+value),due.toFixed(2)));
            const closed=await db.collection('cashregister').findOne({register_status:'Closed'});
            assert.equal(String(closed._id),session.registerId);
            assert.equal(closed.payment_note,handover);
            if(process.argv.includes('--reverse-cash') && process.argv.includes('--test-movements')){
                const journal=closed.cashInOutDetail;
                assert.equal(journal.length,4);
                assert.deepEqual(journal.map(entry=>[entry.cashin_amount,entry.cashout_amount]),
                    [[5,0],[0,5],[5,0],[0,5]]);
                assert.equal(journal[0].cashin_description,'Add change');
                assert.equal(journal[2].cashin_description,'Extra change · 交接');
                assert.equal(journal[3].reversal_of,2);
                assert.equal(journal[3].reason,'Duplicate float');
                assert.equal(new Set(journal.map(entry=>entry.movement_id)).size,4);
                console.log('STATE verified four distinct postings and one correction on closed shift');
                assert.ok(correctionLayout,'Refusal outline and warning must be distinct and visible');
            }
            assert.equal(closed.closing_expected,expected);
            assert.equal(closed.closing_counted,expected);
            assert.equal(closed.invoice_collections.length,2);
            assert.equal(await postIssue({action:'check-payment',request_id:closed.invoice_collections[0].request_id}),409);
            console.log('STATE counted and closed invoice cash, report intercepted, closed session denied',expected);
        }
        return;
    }
    assert.equal(await page.$('#invoice-issue'),null);
    await press('Escape');
    await wait('#product-query:focus');
    const send=changes=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-invoice',data:JSON.stringify(data),quietStatuses:[400,403,404,409,410,422]
    },body=>resolve(body.pending??body.number),xhr=>resolve(xhr.status))),{...payload,...changes});
    const key=require('node:crypto').randomUUID();
    assert.equal(await send({}),doc.invoice_id);
    assert.equal(await send({revision:'0'.repeat(64)}),409);
    assert.equal(await send({key,action:'recover'}),404);
    assert.equal(await send({key,expectedBranch:'000000000000000000000000'}),409);
    const check={action:'check-issue',id:String(doc._id),checkOnly:false};
    assert.equal(await send({...check,expectedBranch:'000000000000000000000000'}),409);
    assert.equal(await send({...check,id:'bad-id'}),400);
    assert.equal(await send(check),true);
    assert.deepEqual(await counts(),before);
    if(seller){
        assert.equal(await send({key,salesperson_code:'S001'}),409);
        assert.equal(await send({key,salesperson_code:''}),409);
    }
    const pair=await Promise.all([send({key}),send({key})]);
    assert.equal(typeof pair[0],'string');
    assert.equal(pair[0],pair[1]);
    assert.equal(await ledger.countDocuments(),16);
    const removed=await page.evaluate(id=>new Promise(resolve=>window.PosnicPro.delete(
        {url:'invoices/'+id,data:'{}'},body=>resolve(body?.type),xhr=>resolve(xhr.status)
    )),String(doc._id));
    assert.equal(removed,'success');
    assert.equal(await send({}),410);
    assert.equal((await api({id:String(doc._id)})).status,404);
    assert.equal((await api({search:doc.invoice_id})).body.rows.length,0);
    assert.deepEqual(Object.keys(await ledger.findOne({_id:doc._id})).sort(),['_id','branch_id','counter_removed','license']);
    assert.deepEqual(await counts(),before);
    if(seller)await bookSellerDraft(page,db,await ledger.findOne({invoice_id:pair[0]}));
    await db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{invoices_enable:false}});
    assert.equal(await send({key}),403);
    console.log('STATE draft review, lost reply, recovery, concurrent replay, direct view, deletion and disable passed');
}

async function bookSellerDraft(page,db,doc){
    const scope={branch_id:doc.branch_id,license:doc.license};
    const branch={_id:doc.branch_id,license:doc.license};
    const buyer=await db.collection('customers').insertOne({...scope,name:'Invoice Buyer',status:'active'});
    await db.collection('branches').updateOne(branch,{$set:{default_customer:buyer.insertedId}});
    const team=db.collection('settings'),filter={...scope,kind:'sales_team'};
    const issue=(data={})=>page.evaluate(([id,data])=>new Promise(resolve=>window.PosnicPro.post({
        url:'invoices/'+id+'/issue',data:JSON.stringify(data),quietStatuses:[400,409]
    },body=>resolve(body.type),xhr=>resolve(xhr.status))),[String(doc._id),data]);
    const review={checkOnly:false,reviewedAt:doc.updated_date.toISOString(),reviewedTotal:doc.total};
    assert.equal(await issue({checkOnly:true}),400);
    assert.equal(await issue({checkOnly:'true'}),400);
    assert.equal(await issue({checkOnly:false}),400);
    assert.equal(await issue({...review,reviewedAt:new Date(0).toISOString()}),400);
    assert.equal(await issue({...review,reviewedTotal:doc.total+1}),400);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal((await db.collection('invoices').findOne({_id:doc._id})).issue_attempts,undefined);
    // Never give a replacement operator the original seller's credit.
    await team.updateOne(filter,{$set:{'people.0.active':false,'people.1.code':'S014'}});
    assert.equal(await issue(),400);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal((await db.collection('invoices').findOne({_id:doc._id})).issue_attempts,undefined);
    await team.updateOne(filter,{$set:{'people.0.active':true,'people.0.code':'S099'}});
    await db.collection('branches').updateOne(branch,{$set:{sales_team_enable:false}});
    assert.equal(await issue(),400);
    await db.collection('branches').updateOne(branch,{$set:{sales_team_enable:true}});
    const ledger=db.collection('invoices');
    const pending={...doc,issue_attempts:[new doc._id.constructor()]};
    await ledger.replaceOne({_id:doc._id},pending);
    await page.click('.kb-extra summary');
    await page.click('#saved-invoices');
    await page.waitForSelector('#invoice-query:focus');
    await page.keyboard.sendCharacter(doc.invoice_id);
    const row='#invoice-browser button[data-id="'+doc._id+'"]';
    await page.waitForSelector(row,{visible:true});
    await page.focus('#invoice-query');
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector(row+':focus');
    await page.keyboard.press('Enter');
    const action='#invoice-check-sale';
    await page.waitForSelector(action,{visible:true});
    assert.equal(await page.$('#invoice-issue'),null);
    await page.focus(action);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#invoice-issue-effect')?.textContent.includes('second sale'));
    await page.waitForSelector(action+':focus');
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/pending.png'});
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.deepEqual(await ledger.findOne({_id:doc._id}),pending);
    await ledger.replaceOne({_id:doc._id},doc);
    const customers=db.collection('customers'), buyerKey={...scope,_id:buyer.insertedId};
    const claims=db.collection('credit_checkout_claims');
    await customers.updateOne(buyerKey,{$set:{creditLimit:39,creditLimitUnit:{amount:39,currencyCode:doc.currencyCode,currencyDigits:doc.currencyDigits}}});
    assert.equal(await issue(review),400);
    assert.equal(await claims.countDocuments(),0);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.deepEqual(await ledger.findOne({_id:doc._id}),doc);
    await customers.updateOne(buyerKey,{$set:{creditLimit:40,creditLimitUnit:{amount:40,currencyCode:doc.currencyCode,currencyDigits:doc.currencyDigits}}});
    // The saved document and the submitted review agree, but the sale lines
    // still add to 40. Recalculate before assigning a sale number or stock.
    const counter=()=>db.collection('counters').findOne({kind:'sales_id'});
    const beforeCounter=await counter();
    await ledger.updateOne({_id:doc._id},{$set:{total:38}});
    assert.equal(await issue({...review,reviewedTotal:38}),400);
    assert.equal(await claims.countDocuments(),0);
    assert.deepEqual(await counter(),beforeCounter);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal(await db.collection('sales').countDocuments(),0);
    await ledger.updateOne({_id:doc._id},{$set:{total:doc.total}});
    assert.deepEqual(await ledger.findOne({_id:doc._id}),doc);
    console.log('STATE inconsistent invoice declined before sale number, stock or debt');
    assert.equal(await issue(review),'success');
    assert.equal(await claims.countDocuments(),0);
    console.log('STATE unpaid invoice declined over limit and allowed at exact credit limit');
    // Simulate loss of the invoice mirror after the authoritative sale was saved.
    await ledger.replaceOne({_id:doc._id},pending);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#invoice-browser h2:focus');
    await page.waitForSelector('#invoice-browser .qb-detail dl',{visible:true});
    assert.equal(await page.$(action),null);
    assert.equal((await ledger.findOne({_id:doc._id})).status,'unpaid');
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/recovered.png'});
    console.log('STATE pending check preserved draft, restored unpaid mirror after sale');
    await page.keyboard.press('Escape');
    await page.waitForSelector(row+':focus');
    await page.keyboard.press('Escape');
    assert.equal(await issue({checkOnly:true}),'success');
    assert.equal(await issue(),'success');
    const sales=await db.collection('sales').find(scope).toArray();
    assert.equal(sales.length,1);
    const credit=sales[0].salesperson_credit;
    assert.equal(credit.id,doc.counter_seller.id);
    assert.equal(credit.code,'S099');
    assert.equal(credit.via,'badge');
    assert.equal(credit.cashier,'bakery');
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    const month=require('../../../api/src/services/sales-team').monthOf(credit.at,'America/New_York');
    const rows=await page.evaluate(month=>new Promise((resolve,reject)=>window.PosnicPro.get({
        url:'sales-team/report',data:{month}
    },body=>resolve(body.data.rows),xhr=>reject(Error(String(xhr.status))))),month);
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,credit.id);
    assert.equal(rows[0].bills,1);
    assert.equal(rows[0].net,4000);
    console.log('STATE invoice badge persisted, roster revalidated, one monthly seller credit and one stock movement');
}
