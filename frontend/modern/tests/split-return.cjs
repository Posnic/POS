const assert=require('node:assert/strict');

module.exports=async({page,db,key,capture,verifyFloat,touch,sale,fixture})=>{
    assert.equal(sale.manual_card_amount,70);
    const press=selector=>touch?page.tap(selector):page.click(selector);
    const trigger=touch?'#receipt-status .return-items':'#sale-cart .return-items';
    const submit='#refund .primary';
    const check='#terminal-refund';
    const cash='#refund-cash';
    const records=[];
    page.on('request',request=>{
        if(request.url().endsWith('/sales/modern/return-record'))records.push(request);
    });
    const open=async count=>{
        await press(trigger);
        await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:4000});
        for(let i=0;i<count;i++){
            if(touch)await press('#refund .refund-line button:last-child');
            else await key('ArrowUp');
        }
        await press(submit);
    };
    const record=async(amount,index)=>{
        await page.waitForSelector(check,{visible:true,timeout:5000});
        assert.equal(await page.$eval(submit,el=>el.disabled),true);
        assert.ok((await page.$eval('.card-confirmation',el=>el.innerText)).includes(amount));
        await capture('split-confirm-'+index);
        await press(check);
        await page.$eval(submit,button=>{button.click();button.click();});
        if(process.env.POSNIC_TEST_RETURN==='manager'){
            await page.waitForSelector('#refund-approval[open]',{timeout:5000});
            assert.ok((await page.$eval('#refund-approval',el=>el.innerText)).includes(amount));
            if(index===1){
                await page.type('#refund-approval input',fixture.managerPin);
                await key('Enter');
                await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').textContent.includes('declined'));
                assert.equal(records.length,0);
                await capture('split-declined');
            }
            await page.type('#refund-approval input',fixture.managerPin);
            await key('Enter');
        }
        if(process.env.POSNIC_TEST_RETURN==='lost'&&index===1){
            await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('Do not refund'));
            await capture('split-unknown');
            await press(submit);
            await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('24.75'));
            assert.match(await page.$eval('#refund p',el=>el.innerText),/Do not refund/);
        }else await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('recorded.'),{timeout:5000});
        assert.equal(records.length,index);
        await capture('split-done-'+index);
        await press('#refund footer button:first-child');
    };
    await open(1);
    await page.waitForSelector(cash,{visible:true,timeout:5000});
    await page.type(cash,'41');
    await press(submit);
    assert.match(await page.$eval('#refund [role=alert]',el=>el.innerText),/Cash refund/);
    assert.equal(records.length,0);
    await capture('split-limit');
    await page.$eval(cash,el=>{el.value='';});
    await page.type(cash,'15.25');
    await capture('split-choose');
    await press(submit);
    await page.waitForSelector(check,{visible:true,timeout:5000});
    await press(check);
    await press('#refund footer button:first-child');
    assert.equal(await page.$eval(cash,el=>el.value),'15.25');
    await press(submit);
    await record('24.75',1);
    const session=()=>db.collection('cashregister').findOne({});
    const first=await session();
    assert.deepEqual(first.register_sales[0].multi_payment,{Cash:34.75,Card:45.25});
    assert.equal((await verifyFloat(db,first,59.75)).Card,45.25);
    await open(2);
    await record('45.25',2);
    const final=await session();
    assert.deepEqual(final.register_sales[0].multi_payment,{Cash:0,Card:0});
    await verifyFloat(db,final,25);
    const bill=await db.collection('sales').findOne({_id:sale._id});
    assert.deepEqual(bill.multi_payment,{Cash:50,Card:70});
    assert.deepEqual(bill.return_refund_transactions.map(row=>row.refund_allocation),
        [{Cash:15.25,Card:24.75},{Cash:34.75,Card:45.25}]);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10);
    await press(trigger);
    await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('Total refunded'),{timeout:4000});
    await capture('split-history');
    console.log('PASS two refunds 40 and 80, cash 75 to 59.75 to 25, Card 70 to 45.25 to 0, stock restored');
};
