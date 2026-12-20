'use strict';
const assert=require('node:assert/strict');

module.exports=async function discountCorrection({page,db,touch,key,capture,fixture,state,verifyFloat,mode,sync,beforePayment}){
    const percent=mode.includes('percent'),line=mode.endsWith('-line');
    const approval=!percent && !line;
    const total=value=>page.waitForFunction(n=>document.querySelector('output').textContent.endsWith(n+'.00'),{},value);
    await page.click('[aria-label="Increase Croissant"]');
    await total(line?90:80);
    if(line){
        await page.click('.edit-discount');
        await page.waitForSelector('#line-discount[open]');
        await page.keyboard.type('2');
        await page.waitForFunction(()=>document.querySelector('#line-result').textContent.includes('86.00'));
        await key('Enter');
    }else await page.type('.discount input',percent?'10%':'6');
    await total(line?86:percent?72:74);
    await page.type('#discount-note','Damaged box');
    await key('F9');
    await page.waitForSelector('#confirm:enabled',{visible:true,timeout:6000});
    await beforePayment?.();
    await page.click('#confirm');
    const recorded=require('../../../languages/'+(process.env.POSNIC_TEST_HOLD_LANG||'_english')+'.json').lang_modern_recorded;
    await page.waitForFunction(text=>document.querySelector('#receipt-status').textContent.includes(text),{},recorded);
    const [sale]=(await state('Original')).docs;
    if(sync)await sync(sale);
    const buyers=await db.collection('customers').countDocuments();
    assert.equal(sale.extra_discount_type,percent?'percent':'price');
    assert.equal(sale.discount_description,'Damaged box');
    await verifyFloat(db,await db.collection('cashregister').findOne({}),25+sale.sales_total);
    if(touch)await page.setViewport({width:390,height:768,hasTouch:true});
    const press=async s=>{
        await page.waitForSelector(s,{visible:true,timeout:6000});
        if(touch)await page.tap(s);
        else{await page.focus(s);await key('Enter');}
    };
    const revised=line?43:percent?36:34;
    if(mode.endsWith('-switch')){
        await press('#classic');
        await page.waitForSelector('#sales_new_item_name',{visible:true});
        await page.waitForFunction(()=>!window.jQuery.active);
        await page.evaluate(id=>hasher.setHash('sales/'+id+'/edit'),String(sale._id));
        const selector='#sales_new_items_table .cart-qty';
        await page.waitForFunction(s=>Number(document.querySelector(s)?.value)===2 && !window.jQuery.active,{},selector);
        await capture('edit');
        await page.click(selector,{clickCount:3});
        await page.keyboard.type('1');
        await key('Tab');
        await page.waitForFunction(()=>!window.jQuery.active);
        await page.focus('#sales_new_item_name');
        await key('F9');
        await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth &&
            !window.jQuery(':animated').length && !document.body.innerText.includes('Loading print preview'));
        await capture('review');
        assert.equal(await page.$eval('#tendered_amount',el=>Number(el.value)),34);
        const gate=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/sales/'+sale._id);
        await page.click('#save_btn');
        const refusal=await gate;
        const reason=await refusal.json();
        console.log('Edit approval',refusal.status(),reason.message,reason.data?.code);
        assert.equal(refusal.status(),403);
        await page.waitForSelector('#manager_pin_input',{visible:true,timeout:6000});
        await page.waitForFunction(()=>document.activeElement.id==='manager_pin_input');
        await capture('approval');
        await key('Escape');
        await page.waitForFunction(()=>!window.jQuery('#manager_pin_modal').is(':visible') &&
            !document.querySelector('#save_btn').disabled);
        assert.equal(await page.evaluate(()=>location.hash),'#/sales/'+sale._id+'/edit');
        assert.deepEqual((await state('Before approval')).docs,[sale]);
        await page.click('#save_btn');
        await page.waitForSelector('#manager_pin_input',{visible:true,timeout:6000});
        await page.waitForFunction(()=>document.activeElement.id==='manager_pin_input');
        const put=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/sales/'+sale._id);
        await page.type('#manager_pin_input',fixture.managerPin);
        await page.click('#manager_pin_submit');
        const response=await put;
        assert.equal(response.status(),200);
        console.log('Approved reply',(await response.json()).type);
        await page.waitForFunction(()=>!window.jQuery.active && !window.jQuery(':animated').length);
        await page.waitForSelector('#sales_list_rows tr[data-id="'+sale._id+'"]',{visible:true});
        assert.equal(await page.evaluate(()=>location.hash),'#/sales');
        assert.equal(await page.$('#infobar-settings-sidebar-tender-details.sidebarview'),null);
        await capture('saved');
    }else{
        await press(touch?'#receipt-status button':'#sale-cart > [role=status] button');
        const receiptFrame=await (await page.waitForSelector('#saved-receipt iframe')).contentFrame();
        await receiptFrame.waitForSelector('.rd-totals');
        await capture('receipt');
        await press('#correct-bill');
        const field='#bill-correction input',action='#bill-correction footer button:last-child';
        await page.$eval(field,el=>el.select());
        await page.keyboard.type('1');
        await press('#bill-correction [type=submit]');
        await page.waitForSelector(action+':enabled:not([hidden])',{timeout:6000});
        const review=await page.$eval('#bill-correction',el=>el.innerText);
        console.log('Repriced',review);
        assert.match(review,line?/Line discount.*2[.]00/:percent?/Order discount 10%.*4[.]00/:/Order discount.*6[.]00/);
        assert.ok(review.includes(revised+'.00'));
        await capture('review');
        if(approval){
            assert.match(review,/Request manager approval/);
            assert.match(review,/Discount for approval 15%.*Your limit 10%/);
            assert.doesNotMatch(review,/Give back cash/);
            if(touch)await require('./correction-themes.cjs')(page,capture,'#bill-correction',
                ['h2','input','.correction-discounts','dd','p','footer button:last-child'],'review-');
            const denied=await page.evaluate(async id=>{
                const post=(path,data)=>new Promise(resolve=>PosnicPro.post({url:'sales/modern/'+path,
                    data:JSON.stringify({...data,register_id:PosnicPro.local.get('cash_register_id')}),quietStatuses:[403]},
                    resolve,xhr=>resolve({status:xhr.status,code:xhr.responseJSON?.code})));
                const receipt=await post('receipt-lookup',{number:id.number});
                const draft={id:id.value,revision:receipt.correction.revision,quantities:[1]};
                const decision=await post('retail-review',draft);
                return post('retail-confirm',{...draft,pricing:decision.pricing,total:decision.total});
            },{number:sale.sales_id,value:String(sale._id)});
            assert.deepEqual(denied,{status:403,code:'retail_discount_approval'});
            await press(action);
            await page.waitForSelector('#discount-approval[open]');
            await capture('approval');
            if(touch)await require('./correction-themes.cjs')(page,capture,'#discount-approval',
                ['h2','p','select','input','.primary'],'approval-');
            await key('Escape');
            assert.deepEqual((await state('Approval cancelled')).docs,[sale]);
            await press(action);
            if(touch)await page.select('#discount-approval select','card');
            await page.type('#discount-approval input',touch?fixture.managerCard:fixture.managerPin);
            await key('Enter');
            await page.waitForFunction(()=>document.querySelector('#bill-correction').innerText.includes('Give back cash'),{timeout:7000});
            await capture('approved');
        }else assert.match(review,/Give back cash/);
        const before=await state('Before explicit confirmation');
        assert.deepEqual(before.docs,[sale]);
        assert.equal(before.stock,8);
        const commit=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/retail-confirm');
        await press(action);
        assert.equal((await commit).status(),200);
        await page.waitForFunction(()=>document.querySelector('#saved-receipt [role=alert]').textContent.includes('Bill updated'));
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('.rd-totals');
        assert.ok((await frame.evaluate(()=>document.body.innerText)).includes(revised+'.00'));
        await frame.evaluate(()=>document.querySelector('.rd-totals').scrollIntoView({block:'center'}));
        await capture('saved');
    }
    const final=await state('Revised discount');
    assert.equal(final.docs.length,1);
    assert.equal(await db.collection('customers').countDocuments(),buyers);
    assert.equal(final.docs[0].customer_id,sale.customer_id);
    assert.equal(final.docs[0].customer_name,sale.customer_name);
    assert.equal(final.stock,9);
    assert.equal(final.logs,2);
    const [changed]=final.docs;
    for(const name of ['_id','sales_id','date','user_id','extra_discount_type','extra_discount','discount_description'])
        assert.deepEqual(changed[name],sale[name],name);
    console.log('Revision delta',changed.updated_date-sale.updated_date,'Change delta',changed.changes.at(-1).timestamp-sale.date);
    assert.ok(changed.updated_date>sale.updated_date,'sync revision must advance');
    assert.ok(changed.changes.at(-1).timestamp>sale.date,'edit time must reflect the correction');
    assert.equal(changed.sales_total,revised);
    assert.equal(changed.sale_extra_discount,line?0:percent?4:6);
    if(line){
        assert.equal(changed.items[0].sale_inline_discount_value,2);
        assert.equal(changed.discount,2);
        assert.equal(changed.tax,4.75);
    }
    const shift=await db.collection('cashregister').findOne({});
    assert.equal(shift.register_sales.length,1);
    await verifyFloat(db,shift,25+revised);
    assert.equal(await db.collection('activitylogs').countDocuments({
        branch:sale.branch_id,entity:'sale',action:'discount','details.changes.revised_total':revised
    }),1);
    const audit=db.collection('audit_log');
    assert.equal(await audit.countDocuments({event:'manager_approval'}),approval?1:0);
    assert.equal(await audit.countDocuments({event:'discount_applied'}),2);
    console.log('PASS discount retained and audited, only the over-cap change required approval');
};