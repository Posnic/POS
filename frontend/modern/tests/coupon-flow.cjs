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
    const customers=await db.collection('customers').insertMany(
        Array.from({length:14},(_,i)=>({
            name:'Bakery Member '+String(i+1).padStart(2,'0'),branch_id:branch._id,
            license:branch.license,is_deleted:false,phone:'555010'+String(i+1).padStart(2,'0')
        })));
    const member=customers.insertedIds[13];
    const shared=process.argv.includes('--shared-member');
    if(shared){
        const second=(await db.collection('branches').insertOne({
            branch_name:'Bakery Annex',license:branch.license
        })).insertedId;
        const grant={branch_id:second,branch_access:[{branch_id:branch._id}]};
        await db.collection('customers').updateOne({_id:member},{$set:grant});
        await db.collection('customers').insertMany([
            {name:'Bakery Member 15',license:branch.license,branch_id:second},
            {name:'Bakery Member 16',license:branch.license,...grant,is_deleted:true},
            {name:'Bakery Member 17',license:second,...grant},
        ]);
    }
    const offer=await db.collection('coupons').insertOne({
        customer_id:member,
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
    const checkWithoutApplying=async layout=>{
        // Holding Check through the response must not approve the new total.
        await page.keyboard.down('Enter');
        try {
            await wait('#sale-coupon [type=submit]:focus:enabled');
            await page.keyboard.down('Enter');
            assert.ok(await page.$('#sale-coupon[open] [type=submit]:focus'), 'held Enter applied the coupon');
            assert.equal(await page.$('#coupon .coupon-saving'),null);
            assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        } finally {
            await page.keyboard.up('Enter');
        }
        console.log('STATE held Enter stopped at coupon review',layout);
    };
    const closed=async()=>assert.ok(await page.$eval('#coupon',el=>!el.checkVisibility() && !!el.closest('details:not([open])')));
    await closed();
    const facts=()=>page.$eval('.kb-facts',el=>el.textContent);
    assert.doesNotMatch(await facts(),/lines|subtotal/i);
    const basketHeight=()=>page.$eval('.lines',el=>el.clientHeight);
    const originalHeight=await basketHeight();
    // Receipt browsing can precede Coupon. Check every focus step, including
    // wrapping from End, instead of assuming a fixed set of enabled modules.
    const focusCoupon=async (menu,key)=>{
        const order=await page.$eval(menu,el=>[...el.querySelectorAll('button:enabled')]
            .filter(b=>b.getClientRects().length).map(b=>b.id));
        assert.ok(order.includes('coupon'));
        for(const id of order){
            await press(key);
            assert.equal(await page.evaluate(()=>document.activeElement.id),id);
            if(id==='coupon')return;
        }
    };
    await snap('till-before');
    await page.click('.kb-extra summary');
    await wait('.kb-menu #coupon');
    await focusCoupon('.kb-menu','ArrowDown');
    assert.equal(await basketHeight(),originalHeight,'moving focus to More must not shift the basket');
    await snap('till-more');
    const viewport=page.viewport();
    const direction=await page.evaluate(()=>document.documentElement.dir);
    try {
        await page.setViewport({...viewport,width:1024});
        for(const dir of ['ltr','rtl']){
            await page.evaluate(dir=>{
                document.documentElement.dir=dir;
                // Simulate long operator terms forcing More to a new row.
                for(const b of document.querySelectorAll('.kb-tools>button'))b.style.minWidth='280px';
            },dir);
            await press('Escape');
            await wait('.kb-extra summary:focus');
            await focusCoupon('.kb-menu','ArrowDown');
            assert.ok(await page.$eval('.kb-menu',menu=>{
                const r=menu.getBoundingClientRect();
                return r.left>=0 && r.right<=innerWidth && r.top>=0 && menu.scrollWidth<=menu.clientWidth+1;
            }));
        }
    } finally {
        await page.evaluate(dir=>{
            document.documentElement.dir=dir;
            for(const b of document.querySelectorAll('.kb-tools>button'))b.style.removeProperty('min-width');
        },direction);
        await page.setViewport(viewport);
    }
    await press('End');
    assert.ok(await page.$eval('.kb-menu :focus',el=>!el.disabled && !el.hidden && el.id!=='coupon'));
    await focusCoupon('.kb-menu','ArrowDown');
    await press('Enter');
    await wait('#coupon-code:focus');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    await chord('Alt','Digit7');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('BAKE10');
    await press('Enter');
    if(process.argv.includes('--no-customers')){
        await wait('#coupon-code[aria-invalid=true]:focus');
        assert.equal(await page.$('#customer-picker,#choose-customer,#new-customer'),null);
        assert.equal(await page.$eval('#coupon-customer',el=>el.hidden),true);
        assert.doesNotMatch(await page.$eval('#sale-coupon',el=>el.innerText),/Member 14/);
        await press('Escape');
        await wait('#kb-save:enabled');
        await closed();
        assert.match(await page.$eval('.total output',el=>el.innerText),/40[.]00/);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
        console.log('STATE restricted customer lookup stays hidden and coupon remains unapplied');
        return;
    }
    await wait('#coupon-customer:focus');
    assert.doesNotMatch(await page.$eval('#sale-coupon',el=>el.innerText),/Member 14/);
    await snap('till-customer-needed');
    await press('Enter');
    await wait('#customer-picker input:focus');
    await wait('#customer-picker [data-customer-page="2"]');
    await snap('till-browse-members');
    const original=page.viewport();
    try {
        await page.setViewport({...original,width:320});
        await wait('.show-cart #customer-picker input:focus');
        assert.ok(await page.$eval('#customer-picker',e=>e.scrollWidth<=e.clientWidth+1));
    } finally {
        await page.setViewport(original);
    }
    await wait('#customer-picker input:focus');
    await press('PageDown');
    await wait('#customer-picker .customer-result:focus');
    assert.match(await page.$eval('#customer-picker :focus',e=>e.innerText),/Member 13/);
    await press('PageUp');
    await wait('#customer-picker [data-customer-page="2"]');
    assert.match(await page.$eval('#customer-picker :focus',e=>e.innerText),/Member 01/);
    await press('ArrowUp');
    await press('ArrowUp');
    await wait('#customer-picker input:focus');
    await press('ArrowDown');
    for(let i=0;i<13;i++)await press('ArrowDown');
    await wait('#customer-picker [data-customer-page="2"]:focus');
    await press('Enter');
    await wait('#customer-picker [data-customer-page="1"]');
    assert.match(await page.$eval('#customer-picker div',e=>e.innerText),/Member 13/);
    if(shared){
        const visible=await page.$$eval('#customer-picker .customer-result bdi:first-child',els=>els.map(e=>e.textContent));
        // Some fresh shops seed the built-in walk-in record during this run.
        assert.deepEqual(visible.filter(name=>name!=='Walk-in Customer'),['Bakery Member 13','Bakery Member 14']);
        assert.equal(await page.$('#customer-picker [data-customer-page="3"]'),null);
        console.log('STATE picker includes granted customer, excludes private, deleted and other shop');
    }
    await press('Escape');
    await wait('#coupon-customer:focus');
    assert.equal(await page.$eval('#coupon-code',el=>el.value),'BAKE10');
    const chooseMember=async (text,previous)=>{
        await press('Enter');
        await wait('#customer-picker input:focus');
        if(previous){
            await wait('#customer-picker [data-customer-page="2"]');
            await press('PageDown');
            await wait('#customer-picker .customer-result[aria-current="true"]');
            assert.match(await page.$eval('#customer-picker [aria-current="true"]',e=>e.innerText),previous);
            await press('PageUp');
            await wait('#customer-picker [data-customer-page="2"]');
            await press('ArrowUp');
            await press('ArrowUp');
            await wait('#customer-picker input:focus');
        }
        await page.keyboard.sendCharacter(text);
        if(shared && previous){
            await page.waitForFunction(()=>document.querySelectorAll('#customer-picker .customer-result').length===1 &&
                document.querySelector('#customer-picker .customer-result')?.innerText.includes('Member 14'));
            const people=db.collection('customers');
            await people.updateOne({_id:member},{$set:{branch_access:[]}});
            try{
                const denied=page.waitForResponse(r=>r.url().endsWith('/sales/keyboard-preview') &&
                    r.request().postData()?.includes(String(member)));
                await press('Enter');
                assert.equal((await denied).status(),422);
                await wait('#coupon-code[aria-invalid=true]:focus');
                assert.equal(await people.countDocuments({_id:member,branch_access:[]}),1);
                assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
                console.log('STATE withdrawn grant blocks preview without redemption');
            }finally{
                await people.updateOne({_id:member},{$set:{branch_access:[{branch_id:branch._id}]}});
            }
        }
        await press('Enter');
    };
    await chooseMember('bEr 13');
    await wait('#coupon-customer:focus');
    await page.waitForFunction(()=>document.querySelector('#coupon-name').textContent.includes('Member 13'));
    assert.doesNotMatch(await page.$eval('#sale-coupon',el=>el.innerText),/Member 14/);
    await snap('till-other-member');
    await chooseMember('bEr 14',/Member 13/);
    await wait('#sale-coupon [type=submit]:focus:enabled');
    assert.match(await page.$eval('#coupon-name',el=>el.textContent),/Member 14/);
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
        if(layout==='keyboard'){
            await wait('#kb-save:enabled');
            assert.match(await facts(),/subtotal.*40[.]00/i);
            assert.equal(await basketHeight(),originalHeight);
        }
        await snap('till-applied-'+layout);
    }
    await page.click('#coupon');
    await wait('#remove-coupon');
    await page.click('#remove-coupon');
    await wait('#kb-save:enabled');
    await closed();
    await page.select('.layout-choice','modern');
    await closed();
    await page.click('.kb-extra summary');
    await wait('.kb-menu #coupon');
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('BAKE10');
    await checkWithoutApplying('modern');
    await press('Escape');
    await wait('.kb-extra summary:focus');
    await closed();
    assert.match(await page.$eval('.total output',el=>el.innerText),/40[.]00/);
    await page.select('.layout-choice','grid');
    await page.click('.coupon-more summary');
    await wait('.coupon-more #coupon');
    await wait('.coupon-more #open-customer-display');
    assert.ok(await page.evaluate(()=>Math.abs(document.querySelector('#sale-note').getBoundingClientRect().top-
        document.querySelector('.coupon-more summary').getBoundingClientRect().top)<5));
    await snap('till-touch-more');
    await focusCoupon('.coupon-more','Tab');
    await press('Escape');
    await wait('.coupon-more summary:focus');
    await closed();
    await press('Enter');
    await page.click('#coupon');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('BAKE10');
    await checkWithoutApplying('touch');
    await press('Enter');
    await wait('#coupon .coupon-saving');
    await page.select('.layout-choice','keyboard');
    await wait('#kb-save:enabled');
    await press('F2');
    await wait('#product-query:focus');
    // A branch edits its offer while the cashier has a reviewed basket.
    // An old total must never silently turn into a larger cash payment.
    const changeRate=async value=>assert.equal((await db.collection('coupons').updateOne(
        {_id:offer.insertedId},{$set:{value}})).modifiedCount,1);
    await changeRate(5);
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('dialog[open]') &&
        document.querySelector('#coupon .coupon-saving')?.textContent.includes('2.00') &&
        document.querySelector('.total output')?.textContent.includes('38.00'),{timeout:15000});
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    assert.equal(await page.$$eval('.lines > div',rows=>rows.length),1);
    await wait('#coupon:focus');
    assert.match(await page.$eval('#sale-cart > [role=status]',el=>el.innerText),/No payment taken.*36[.]00.*38[.]00/);
    await snap('till-rate-change');
    console.log('STATE revised coupon 36 to 38, retained line and no writes',
        await page.evaluate(()=>[document.activeElement.id,document.querySelector('#sale-cart > [role=status]').innerText]));
    // Expiry while the sale is open must never silently remove the saving.
    const setExpiry=async (end_date,id=offer.insertedId)=>assert.equal((await db.collection('coupons').updateOne(
        {_id:id},{$set:{end_date,calendar_zone:'Asia/Kolkata'}})).matchedCount,1);
    await setExpiry(new Date('2001-01-01T00:00:00Z'));
    await press('F2');
    await chord('Shift','F9');
    await wait('#coupon-code:focus');
    await wait('#kb-save:disabled');
    assert.match(await page.$eval('#coupon-result',el=>el.innerText),/Expired.*No payment taken/);
    assert.equal(await page.$eval('#coupon-code',el=>el.value.slice(el.selectionStart,el.selectionEnd)),'BAKE10');
    await snap('till-expired');
    console.log('STATE expired',await page.$eval('#sale-cart > [role=status]',el=>el.innerText));
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    assert.equal(await page.$$eval('.lines > div',rows=>rows.length),1);
    await press('Escape');
    await wait('#coupon:focus');
    await wait('#kb-save:disabled');
    await press('Enter');
    await wait('#coupon-code:focus');
    const {_id,...terms}=await db.collection('coupons').findOne({_id:offer.insertedId});
    const second=await db.collection('coupons').insertOne({...terms,code:'BAKE20',value:20,end_date:null});
    await page.keyboard.sendCharacter('BAKE20');
    await press('Enter');
    await wait('#sale-coupon [type=submit]:focus:enabled');
    assert.match(await page.$eval('#coupon-result',el=>el.innerText),/32[.]00/);
    await press('Enter');
    await wait('#kb-save:enabled');
    assert.match(await page.$eval('#coupon',el=>el.innerText),/BAKE20/);
    await page.select('.layout-choice','grid');
    await setExpiry(new Date('2001-01-01T00:00:00Z'),second.insertedId);
    await page.click('#review');
    await wait('#confirm:enabled');
    await page.click('#confirm');
    await wait('#coupon-code:focus');
    assert.equal(await page.$eval('#coupon-code',el=>el.value),'BAKE20');
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('coupon_redemptions').countDocuments(),0);
    await press('Tab');
    await wait('#remove-coupon:focus');
    await press('Enter');
    await wait('#review:enabled');
    await page.select('.layout-choice','keyboard');
    await wait('#kb-save:enabled');
    await closed();
    assert.match(await page.$eval('.total output',el=>el.innerText),/40[.]00/);
    await setExpiry(null);
    await changeRate(10);
    await press('F2');
    await chord('Alt','Digit7');
    await wait('#coupon-code:focus');
    await page.keyboard.sendCharacter('BAKE10');
    await checkWithoutApplying('keyboard');
    await press('Enter');
    await wait('#kb-save:enabled');
    await page.waitForFunction(()=>document.querySelector('.total output')?.textContent.includes('36.00'));
    await press('F2');
    if(shared){
        await press('F9');
        await wait('#cash-given:focus');
        await chord('Control','a');
        await page.keyboard.sendCharacter('50');
        await page.waitForFunction(()=>document.querySelector('#change-result').textContent.includes('14.00'));
        await press('Enter');
        await wait('#confirm:focus:enabled');
        await press('Enter');
    }else await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:15000}).catch(async error=>{
        console.log('STATE checkout',await page.evaluate(()=>JSON.stringify({
            focus:document.activeElement.id,dialog:document.querySelector('dialog[open]')?.id,
            lines:document.querySelector('.lines').childElementCount,disabled:document.querySelector('#kb-save').disabled,
            statuses:[...document.querySelectorAll('#sale-cart > [role=status]')].map(el=>el.innerText).filter(Boolean).slice(0,3)
        })),await db.collection('sales').countDocuments());
        throw error;
    });
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    if(branch.sales_team_enable)assert.equal(sales[0].salesperson_credit.code,'S014');
    assert.equal(Number(sales[0].sales_total),36);
    assert.equal(String(sales[0].customer_id),String(member));
    if(shared){
        assert.equal(String(sales[0].branch_id),String(branch._id));
        assert.equal(sales[0].cash_received,50);
        assert.equal(sales[0].change_due,14);
        assert.equal(sales[0].multi_payment.Cash,36);
        const person=await db.collection('customers').findOne({_id:member});
        assert.notEqual(String(person.branch_id),String(branch._id));
        assert.equal(String(person.branch_access[0].branch_id),String(branch._id));
    }
    assert.equal(sales[0].coupon_code,'BAKE10');
    assert.equal(Number(sales[0].coupon_discount_value),4);
    // Check the customer-facing bill after checkout without opening a printer.
    for(let step=0;step<35;step++){
        if(await page.evaluate(()=>document.activeElement.matches('.sandbox-preview')))break;
        await press('Tab');
    }
    await wait('.sandbox-preview:focus');
    await press('Enter');
    await wait('.sandbox-receipt[open] footer .primary:focus');
    const checkReceipt=async()=>{
        const rows=await page.$$eval('.sandbox-receipt section dl:not(:first-of-type) > div',nodes=>
            nodes.map(row=>[row.querySelector('dt').innerText,row.querySelector('dd').innerText]));
        const amount=label=>rows.filter(([key])=>key===label).map(([,value])=>value);
        assert.deepEqual(amount('Subtotal'),['₹40.00']);
        assert.deepEqual(amount('Coupon'),['-₹4.00']);
        assert.deepEqual(amount('Sale total'),['₹36.00']);
        assert.deepEqual(amount('Cash'),['₹36.00']);
        assert.deepEqual(amount('Cash received'),shared?['₹50.00']:[]);
        assert.deepEqual(amount('Change to return'),shared?['₹14.00']:[]);
    };
    await checkReceipt();
    await snap('coupon-receipt');
    await require('./preview-paper.cjs').printProof(page,null,checkReceipt);
    await checkReceipt();
    await press('Escape');
    await wait('#product-query:focus');
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await db.collection('coupon_redemptions').countDocuments({coupon_id:offer.insertedId}),1);
    await closed();
    await page.select('.layout-choice','grid');
    await page.goto(origin+'/public/keyboard-sale.html#customer-display',{waitUntil:'domcontentloaded'});
    await wait('.coupon-more[open] #open-customer-display:focus');
    await page.reload({waitUntil:'domcontentloaded'});
    await wait('.coupon-more[open] #open-customer-display:focus');
    // A branch without the module must not advertise the offer or reserve
    // the shortcut. Its existing customer display link still has to work.
    const setMarketing=async enabled=>assert.equal((await db.collection('branches').updateOne(
        {_id:branch._id},{$set:{module_marketing_enable:enabled}})).matchedCount,1);
    await setMarketing(false);
    try{
        await page.reload({waitUntil:'domcontentloaded'});
        await wait('#open-customer-display:focus');
        assert.equal(await page.$('#coupon, #sale-coupon'),null);
        // Receipt browsing still needs More when Marketing is off.
        if(await page.$('.coupon-more #browse-receipts')){
            await wait('.coupon-more[open] #open-customer-display:focus');
            await wait('.coupon-more #browse-receipts');
        }else{
            assert.equal(await page.$$eval('.coupon-more, .coupon-more summary',elements=>
                elements.some(el=>el.getClientRects().length>0)),false);
            assert.equal(await page.$('.coupon-more #open-customer-display'),null);
        }
        await page.select('.layout-choice','keyboard');
        await wait('.keyboard-sale');
        await press('F2');
        await chord('Alt','Digit7');
        await wait('#product-query:focus');
        assert.equal(await page.$('dialog[open]'),null);
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('coupon_redemptions').countDocuments(),1);
    }finally{
        await setMarketing(true);
    }
    console.log('STATE coupon preview, switch, remove, reapply and save 40 to 36, one redemption');
};
