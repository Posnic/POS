const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,verifyFloat,fixture,sale})=>{
    assert.equal(sale.manual_card_amount,120);
    const records=[];
    const external=[];
    page.on('request',request=>{
        const route=new URL(request.url()).pathname;
        if(route==='/sales/modern/return-record')records.push(request);
        if(/dojo|razorpay|payment-intents|terminal-session/.test(route))external.push(route);
    });
    const card=await page.evaluate(()=>!!window.electronAPI);
    const press=selector=>card?page.tap(selector):page.click(selector);
    const trigger=card?'#receipt-status .return-items':'#sale-cart .return-items';
    const submit='#refund .primary';
    const check='#terminal-refund';
    await press(trigger);
    await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:5000});
    if(card)await press('#refund .refund-line button:last-child');
    else await key('ArrowUp');
    await page.click(submit);
    await page.waitForSelector(check,{visible:true,timeout:5000});
    assert.equal(await page.$eval(submit,el=>el.disabled),true);
    assert.match(await page.$eval('#refund p',el=>el.textContent),/will not send money/);
    await capture('card-review');
    await page.click('#refund footer button:first-child');
    await page.click(submit);
    await page.waitForSelector(check,{visible:true});
    assert.equal(records.length,0);
    await press(check);
    await capture('card-checked');
    await page.$eval(submit,button=>{button.click();button.click();});
    const mode=process.env.POSNIC_TEST_RETURN;
    if(mode==='manager'){
        const pin='#refund-approval input';
        await page.waitForSelector('#refund-approval[open]',{timeout:4000});
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').textContent.includes('declined'));
        assert.equal(records.length,0);
        assert.equal(await page.$eval(pin,el=>el.value),'');
        await capture('card-declined');
        await page.type(pin,fixture.managerPin);
        await key('Enter');
    }
    if(mode==='lost'){
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('Do not refund'),{timeout:8000});
        await capture('card-unknown');
        await press(submit);
        await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('40.00'));
        assert.equal(await page.$eval(submit,el=>el.hidden),true);
        await capture('card-check');
    }else{
        await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('recorded.'),{timeout:6000});
        await capture('card-record');
    }
    if(mode==='manager')assert.equal(await db.collection('audit_log').countDocuments({event:'manager_approval',branch_id:fixture.branch}),1);
    assert.equal(records.length,1);
    assert.ok(JSON.parse(records[0].postData()).cardRefundConfirmed);
    const bill=await db.collection('sales').findOne({_id:sale._id});
    assert.deepEqual(bill.multi_payment,{Card:120});
    assert.equal(bill.items_return_total,40);
    assert.equal(bill.items_return[0].returnArray.manual_refund_method,'Card');
    assert.equal(bill.items_return[0].returnArray.review_required,undefined);
    assert.equal(bill.return_refund_transactions[0].manual_refund_method,'Card');
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,8);
    const session=await db.collection('cashregister').findOne({});
    assert.deepEqual(session.register_sales[0].multi_payment,{Card:80});
    assert.equal(session.register_sales[0].register_amount,80);
    assert.equal((await verifyFloat(db,session,25)).Card,80);
    if(card)assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[String(sale._id),'pulse']);
    await key('Escape');
    await page.click(trigger);
    await page.waitForSelector('#refund .refund-line input',{visible:true});
    assert.match(await page.$eval('#refund section',el=>el.innerText),/Card ·/);
    assert.equal(await page.$eval('#refund input',el=>el.max),'2');
    await capture('card-history');
    assert.deepEqual(external,[]);
    assert.equal(records.length,1);
    console.log('PASS manual card 120 minus 40, net 80, cash 25, one recorded return and no provider calls');
    if(!mode && !card){
        await key('ArrowUp');
        await key('ArrowUp');
        await press(submit);
        await page.waitForSelector(check,{visible:true,timeout:4000});
        assert.equal(await page.$eval(check,el=>el.checked),false);
        assert.match(await page.$eval('#refund section',el=>el.innerText),/80.00/);
        await press(check);
        await press(submit);
        await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('recorded.'),{timeout:6000});
        await key('Escape');
        await press(trigger);
        await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('Total refunded'),{timeout:4000});
        await capture('card-full');
        const final=await db.collection('sales').findOne({_id:sale._id});
        assert.equal(final.items_return_total,120);
        assert.deepEqual(final.multi_payment,{Card:120});
        assert.equal(final.return_refund_transactions.length,2);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10);
        const closed=await db.collection('cashregister').findOne({_id:session._id});
        assert.deepEqual(closed.register_sales[0].multi_payment,{Card:0});
        assert.equal((await verifyFloat(db,closed,25)).Card||0,0);
        assert.equal(records.length,2);
        assert.deepEqual(external,[]);
        console.log('PASS remaining 80 separately confirmed, Card net zero, original 120, stock restored');
    }
};
