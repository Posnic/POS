const assert=require('node:assert/strict');

module.exports=async function creditSale(page,db,{product='Cro',name='Willow Books',snapshot}={}){
    const initial=await db.collection('sales').countDocuments();
    const press=k=>page.keyboard.press(k);
    const type=text=>page.keyboard.type(text,{delay:26});
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const capture=snapshot || (name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
    const tab=async selector=>{
        for(let i=0;i<25;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
            await press('Tab');
        }
        throw Error('Cannot reach '+selector);
    };
    const scan=async()=>{
        await press('F2');await type(product);await press('Enter');
        await wait('#kb-save:enabled');
    };
    const review=async()=>{
        await press('F9');await wait('#cash[open]');
    };
    const later=async()=>{
        await wait('#pay-later');await tab('#pay-later');await press('Enter');
        await wait('#credit-cash:focus');
    };
    const branches=db.collection('branches'),customers=db.collection('customers'),sales=db.collection('sales');
    assert.equal(await customers.countDocuments({name}),0);
    const branch={branch_name:'Test Bakery'};
    const enabled=async value=>assert.equal((await branches.updateOne(branch,{$set:{module_credit_enable:value}})).matchedCount,1);
    const hidden=async()=>assert.equal(await page.$eval('#pay-later',e=>e.hidden),true);
    await enabled(true);
    await scan();
    await review();await hidden();await press('Escape');
    await enabled(false);
    await press('F3');await wait('#new-name');await type(name);await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#customer-entry').open);
    const customer=await customers.findOne({name});
    assert.ok(customer);
    await wait('#kb-save:enabled');await review();await hidden();await press('Escape');
    await enabled(true);
    await customers.updateOne({name},{$set:{creditLimit:10}});
    await scan();await review();await later();
    assert.ok(await page.$eval('#confirm',e=>e.disabled));
    await type('0');await press('Enter');await wait('#confirm:focus');
    assert.equal(await sales.countDocuments(),initial);
    await press('Enter');
    await wait('#credit-cash:focus[aria-invalid=true]');
    assert.equal(await sales.countDocuments(),initial);
    await capture('minimum');
    await type('75');await press('Enter');await wait('#confirm:focus');
    await capture('partial');
    await press('Enter');await page.waitForFunction(()=>!document.querySelector('#cash').open);
    const first=await sales.findOne({customer_id:customer._id});
    assert.equal(first.payment_status,'Partialy Paid');
    assert.equal(first.partial_balance,75);
    assert.equal(first.payment_pending,5);
    assert.equal(String(first.customer_id),String(customer._id));
    await customers.updateOne({name},{$set:{creditLimit:45}});
    const nextSale=async()=>{
        await scan();
        await page.keyboard.down('Alt');
        try{await press('c');}finally{await page.keyboard.up('Alt');}
        await wait('#customer-picker input');await type(name);
        await wait('#customer-picker div button');await press('Enter');
        await page.waitForFunction(()=>!document.querySelector('#customer-picker').open);
        await wait('#kb-save:enabled');await review();await later();
    };
    await nextSale();await type('0');
    await press('Enter');await wait('#confirm:focus');await capture('unpaid');
    await press('Enter');await page.waitForFunction(()=>!document.querySelector('#cash').open);
    const second=await sales.findOne({customer_id:customer._id,payment_status:'Unpaid'});
    assert.equal(second.partial_balance,0);
    assert.equal(second.payment_pending,40);
    assert.equal(String(second.customer_id),String(customer._id));
    assert.equal(await sales.countDocuments(),initial+2);
    const ledger=await db.collection('transaction').findOne({customer_id:customer._id});
    assert.equal(ledger.pending,5);
    assert.equal(String(ledger.sale_id),String(first._id));
    await capture('recorded');
    await nextSale();
    // A branch change between review and confirmation must not save a receipt.
    await type('0');await press('Enter');await wait('#confirm:focus');
    await enabled(false);
    await press('Enter');await page.waitForFunction(()=>!document.querySelector('#cash').open);
    await wait('#kb-save:enabled');
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    assert.equal(await sales.countDocuments(),initial+2);
    console.log('STATE credit limit corrected, partial 75 due 5, unpaid 40, exactly two receipts');
};
