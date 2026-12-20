'use strict';
const assert=require('node:assert/strict');

module.exports=async function run({page,db,sale,touch,key,capture,press,state}){
    const lost=process.env.CHECK_SPLIT_CORRECTION==='lost';
    const drawer=process.env.CHECK_SPLIT_CORRECTION==='drawer';
    const restart=drawer||process.env.CHECK_SPLIT_CORRECTION==='restart';
    const language=process.env.POSNIC_TEST_HOLD_LANG;
    const pack=require('../../../languages/'+(language||'_english')+'.json');
    const requests=[];
    const settle=async()=>{if(touch)await new Promise(done=>setTimeout(done,300));};
    page.on('request',request=>{
        if(request.url().includes('/sales/modern/payment-correction/'))requests.push(JSON.parse(request.postData()));
    });
    const open=async()=>{
        if(touch)await press('#receipt-status button');
        else{
            await press('#find-receipt');
            await press('#browse-receipts');
            await press('#receipt-picker li button');
        }
        await page.waitForSelector('#saved-receipt iframe');
    };
    await open();
    assert.equal(await page.$eval('#correct-payment',el=>el.hidden),true);
    await key('Escape');
    if(!touch){
        await page.waitForFunction(()=>!document.querySelector('#saved-receipt').open);
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#receipt-picker').open);
        await key('Escape');
    }
    await page.waitForFunction(()=>!document.querySelector('#saved-receipt').open);
    await db.collection('branches').updateOne({_id:sale.branch_id},{$set:{allow_payment_correction:true,enable_multi_payment:true}});
    await db.collection('payment_method').insertOne({branch_id:sale.branch_id,license:sale.license,
        payment_field:'Card',payment_value:'Card',enabled:true,updated_date:new Date()});
    await open();
    console.log('Actions',await page.$eval('#saved-receipt',el=>el.innerText));
    const dialog='#payment-review',submit=dialog+' [type=submit]',confirm=dialog+' footer button:last-child';
    let first=true;
    const review=async()=>{
        await press('#correct-payment');
        await page.waitForSelector(dialog+'[open]');
        const enter=async(method,value)=>{
            const field=dialog+' input[name="'+method+'"]';
            await page.focus(field);
            await page.$eval(field,el=>el.select());
            await page.keyboard.type(value);
        };
        await enter('Cash','15.25');
        await press(submit);
        assert.equal(await page.$eval(dialog+' [role=alert]',el=>el.innerText),pack.lang_pc_amounts_must_equal_the_payment_already_collected_);
        await capture('invalid');
        if(first && touch && !language){
            first=false;
            await page.setViewport({width:320,height:720,hasTouch:true});
            await require('./correction-themes.cjs')(page,capture,dialog,
                ['h2','input','select','[role=alert]','footer [type=submit]'],'edit-');
        }
        await enter('Card','24.75');
        await press(submit);
        assert.equal(await page.$eval(dialog+' [role=alert]',el=>el.innerText),pack.lang_pc_choose_a_reason_for_the_correction_);
        await page.select(dialog+' select','Mixed payment missed');
        await press(submit);
        await page.waitForSelector(confirm,{visible:true});
        assert.match(await page.$eval(dialog+' .pc-decision',el=>el.innerText),/24\.75|٢٤٫٧٥/);
    };
    await review();
    await key('Escape');
    await page.waitForFunction(()=>!document.querySelector('#payment-review').open);
    assert.equal(requests.length,0);
    assert.deepEqual((await state('Cancelled')).docs,[sale]);
    await review();
    await capture('review');
    await key('F1');
    await page.waitForSelector('#payment-review .sale-keytip',{visible:true,timeout:3000});
    await key('Escape');
    assert.ok(await page.$('#payment-review[open]'));
    if(touch&&!language){
        await page.setViewport({width:320,height:720,hasTouch:true});
        await require('./correction-themes.cjs')(page,capture,dialog,['h2','p','strong','.pc-decision bdi','footer button:last-child'],'review-');
    }
    await press(confirm);
    if(restart){
        await page.waitForSelector('#payment-review [role=alert]:not(:empty)',{visible:true});
        const frozen=await db.collection('sales').findOne({_id:sale._id});
        assert.ok(frozen.payment_correction_pending);
        const shift=await db.collection('cashregister').findOne({});
        assert.equal(shift.register_sales[0].multi_payment.Cash,40);
        await page.reload();
        if(touch)await press('#open-cart');
        await page.waitForSelector('#find-receipt',{visible:true,timeout:15000});
        const check='#receipt-drawer-check',shortcut=check+' button';
        if(drawer && process.env.CHECK_DRAWER_PERMISSIONS){
            const users=db.collection('users'),filter={username:'bakery'};
            const user=await users.findOne(filter);
            const request=()=>page.evaluate(()=>new Promise(resolve=>PosnicPro.get({
                url:'sales/modern/locked-receipt',data:{register_id:PosnicPro.local.get('cash_register_id')},
                quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))));
            try{
                await users.updateOne(filter,{$set:{usertype:'cashier','access.pos.reprint_receipt':false}});
                assert.equal(await request(),403);
                await users.updateOne(filter,{$set:{'access.pos.reprint_receipt':true,'access.sales.read':false}});
                assert.equal(await request(),403);
                await users.updateOne(filter,{$set:{'access.sales.read':true,'access.sales.write':false}});
                assert.equal(await request(),403);
                await users.updateOne(filter,{$set:{'access.sales.write':true}});
                assert.equal(await request(),200);
                console.log('PASS reprint, sales read and sales write checked during the open session');
            }finally{
                await users.updateOne(filter,{$set:{usertype:user.usertype,access:user.access}});
            }
        }
        if(drawer){
            const {origin}=frozen.payment_correction_pending;
            const collection=db.collection('sales');
            await collection.updateOne({_id:sale._id},{$unset:{'payment_correction_pending.origin':''}});
            const lookup=()=>page.waitForResponse(r=>r.url().includes('/sales/modern/locked-receipt'),{timeout:8000});
            const blocked=lookup();
            await press('#find-receipt');
            assert.deepEqual(await (await blocked).json(),{blocked:true});
            await page.waitForSelector(shortcut,{visible:true});
            assert.equal(await page.$eval(shortcut,b=>b.innerText),pack.lang_reload);
            await settle();
            assert.ok(!(await page.$eval(check,d=>d.innerText)).includes(sale.sales_id));
            await capture('unowned');
            // Restore the exact test fixture after checking the legacy state.
            await collection.updateOne({_id:sale._id},{$set:{'payment_correction_pending.origin':origin}});
            const ready=lookup();
            await press(shortcut);
            const result=await (await ready).json();
            assert.deepEqual(result,{receipt:{_id:String(sale._id),sale_number:sale.sales_id}});
            await page.waitForFunction(()=>document.querySelector('#receipt-drawer-check bdi'));
            assert.equal(await page.$eval(shortcut+' bdi',n=>n.innerText),'#'+sale.sales_id);
            assert.equal(await page.$eval('#receipt-query',f=>f.value),'');
            assert.equal(await page.$eval(check+' [role=status]',el=>el.innerText),pack.lang_pc_drawer_review);
            assert.equal(await page.$eval(check+' [role=status]',el=>getComputedStyle(el).direction),language==='ar'?'rtl':'ltr');
            await page.$eval(shortcut,b=>b.scrollIntoView({block:'nearest'}));
            await settle();
            await capture('located');
            if(touch&&!language)await require('./correction-themes.cjs')(page,capture,check,['[role=status]','button'],'located-');
        }else{
            await press('#find-receipt');
            await press('#browse-receipts');
        }
        const response=page.waitForResponse(r=>r.url().includes('/sales/modern/receipt/'));
        await press(drawer?shortcut:'#receipt-picker li button');
        const snapshot=await (await response).json();
        assert.deepEqual(Object.keys(snapshot.data),['sales_id']);
        assert.ok(snapshot.pending.resume);
        assert.ok(!JSON.stringify(snapshot).includes(frozen.payment_correction_pending.origin));
        await page.waitForSelector('#correct-payment',{visible:true});
        assert.equal(await page.$('#saved-receipt iframe'),null);
        assert.ok(await page.$eval('#saved-receipt label',el=>!el.offsetWidth));
        await capture('pending');
        await press('#correct-payment');
        await page.waitForSelector(confirm,{visible:true});
        assert.equal(await page.$eval(confirm,b=>b.innerText),pack.lang_finish);
        await settle();
        assert.match(await page.$eval(dialog+' .pc-decision',el=>el.innerText),/24\.75|٢٤٫٧٥/);
        if(touch&&!language)await require('./correction-themes.cjs')(page,capture,dialog,
            ['h2','p','strong','.pc-decision bdi','footer button:last-child'],'resume-');
        for(const name of [pack.lang_cash,pack.lang_card,pack.lang_pc_mixed_payment_missed])
            assert.ok((await page.$eval(dialog+' .pc-decision',el=>el.textContent)).includes(name));
        await capture('resume');
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#payment-review').open);
        assert.deepEqual(await db.collection('sales').findOne({_id:sale._id}),frozen);
        assert.deepEqual(await db.collection('cashregister').findOne({}),shift);
        await press('#correct-payment');
        await press(confirm);
    }
    if(lost){
        await page.waitForFunction(()=>document.querySelector('#payment-review [role=alert]').innerText.includes('Retry'));
        await capture('unconfirmed');
        const replay=page.waitForResponse(r=>r.url().includes('/sales/modern/payment-correction/'));
        await press(confirm);
        assert.equal((await (await replay).json()).duplicate,true);
        assert.deepEqual(requests[0],requests[1]);
    }
    await page.waitForFunction(saved=>document.querySelector('#saved-receipt [role=alert]').innerText.includes(saved),{},pack.lang_pc_payment_correction_saved_);
    assert.equal(requests.length,lost||restart?2:1);
    await press('#receipt-audit summary');
    await page.$eval('#receipt-audit',el=>el.scrollIntoView({block:'center'}));
    for(const name of [pack.lang_cash,pack.lang_card,pack.lang_pc_mixed_payment_missed])
        assert.ok((await page.$eval('#receipt-audit',el=>el.textContent)).includes(name));
    await capture('saved');
    const current=await state('Corrected');
    const register=await db.collection('cashregister').findOne({});
    assert.equal(current.docs.length,1);
    assert.equal(current.stock,9);
    assert.equal(current.logs,1);
    assert.equal(current.ledger,0);
    const bill=current.docs[0];
    assert.equal(bill.sales_id,sale.sales_id);
    assert.deepEqual(bill.items,sale.items);
    assert.equal(bill.sales_total,40);
    assert.equal(bill.payment_corrections.length,1);
    assert.equal(bill.payment_corrections[0].reason,'Mixed payment missed');
    assert.equal(bill.payment_correction_pending,undefined);
    assert.deepEqual(bill.multi_payment,{Cash:15.25,Card:24.75});
    assert.equal(register.register_sales.length,1);
    assert.deepEqual(register.register_sales[0].multi_payment,bill.multi_payment);
    assert.deepEqual(register.payment_correction_locks,[]);
    assert.equal(register.payment_correction_revision,1);
    if(drawer){
        await key('Escape');
        await page.waitForFunction(()=>document.querySelector('#receipt-lookup').open &&
            document.querySelector('#receipt-drawer-check').hidden);
        await capture('cleared');
        console.log('PASS locked register found without a receipt number, unowned job concealed, shortcut removed');
    }
    if(restart)console.log('PASS renderer restart, pending preview, cancellation, single local recovery');
    console.log('PASS opt-in, validation, cancel, review, one split, one drawer and unchanged stock, retry',lost);
};
