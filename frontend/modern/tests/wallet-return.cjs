const assert=require('node:assert/strict');

module.exports=async({page,db,key,mobileScan:touch,capture,sale,buyer,fixture})=>{
    const mode=process.env.POSNIC_TEST_RETURN;
    const ledger=db.collection('transaction');
    const customer=db.collection('customers');
    const match={_id:buyer._id};
    const press=selector=>touch?page.tap(selector):page.click(selector);
    const trigger=touch?'#receipt-status .return-items':'#sale-cart .return-items';
    const submit='#refund .primary';
    const replies=[];
    page.on('response',response=>{
        if(response.url().endsWith('/sales/modern/return-record'))replies.push(response.status());
    });
    const open=async(recheck=false)=>{
        if(!recheck)await press(trigger);
        await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:5000});
        if(touch)await press('#refund .refund-line button:last-child');
        else await key('ArrowUp');
        await press(submit);
        await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('original customer wallet'),{timeout:5000});
        assert.ok((await page.$eval('#refund section',el=>el.innerText)).includes(sale.wallet_amount.toFixed(2)));
    };
    if(mode==='replica'){
        const debit=await ledger.findOne({sale_id:sale._id,type:'out'});
        await ledger.deleteOne({_id:debit._id});
        await press(trigger);
        await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('issuing till'),{timeout:5000});
        assert.equal(await page.$eval(submit,el=>el.hidden),true);
        await capture('wallet-replica');
        await press('#refund footer button:first-child');
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal(replies.length,0);
        await ledger.insertOne(debit);
    }
    if(mode==='expired'){
        const claims=db.collection('wallet_checkouts');
        const row={...match,license:buyer.license,branch_id:buyer.branch_id,token:sale._id,
            request:'synthetic-review',expires:new Date(Date.now()+120000)};
        await claims.insertOne(row);
        await press(trigger);
        const ready=()=>page.waitForFunction(()=>document.querySelector('#refund .primary')===document.activeElement&&
            document.activeElement.textContent==='Check wallet again'&&!document.activeElement.disabled,{timeout:6000});
        await ready();
        assert.match(await page.$eval('#refund p',el=>el.innerText),/Do not repeat/);
        assert.equal(await page.$('#refund .refund-line input'),null);
        assert.equal(await page.$('#start-exchange:not([hidden])'),null);
        assert.ok(await page.$eval('#refund',el=>el.scrollWidth<=el.clientWidth+1));
        await capture('wallet-pending');
        const check=async()=>{
            const response=page.waitForResponse(r=>r.url().endsWith('/sales/modern/return-review'));
            if(touch)await press(submit);else await key('Enter');
            assert.equal((await response).status(),200);
        };
        await check();
        await ready();
        assert.deepEqual(await claims.findOne(match),row);
        await claims.updateOne(match,{$set:{expires:new Date(0)}});
        await check();
        await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:6000});
        assert.equal((await claims.findOne(match)).expires.getTime(),0);
        assert.equal(await ledger.countDocuments({sale_id:sale._id,type:'in'}),0);
        assert.equal((await customer.findOne(match)).balance,buyer.balance);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.deepEqual(replies,[]);
        await capture('wallet-available');
    }
    await open(mode==='expired');
    let expected=buyer.balance+sale.wallet_amount;
    if(mode==='changed'){
        await ledger.insertOne({license:buyer.license,branch_id:buyer.branch_id,customer_id:buyer._id,type:'in',amount:7.25});
        await customer.updateOne(match,{$inc:{balance:7.25}});
        expected+=7.25;
        await press(submit);
        await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('refused'),{timeout:5000});
        await capture('wallet-changed');
        assert.deepEqual(replies,[409]);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal(await db.collection('wallet_checkouts').countDocuments(),0);
        await press('#refund footer button:first-child');
        await open();
    }
    await capture('wallet-confirm');
    await page.$eval(submit,el=>{el.click();el.click();});
    if(mode==='manager'){
        await page.waitForSelector('#refund-approval[open]',{timeout:5000});
        assert.match(await page.$eval('#refund-approval',el=>el.innerText),/Wallet/);
        await page.type('#refund-approval input',fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').textContent.includes('declined'));
        await capture('wallet-declined');
        assert.equal(replies.length,0);
        assert.equal((await customer.findOne(match)).balance,buyer.balance);
        await page.type('#refund-approval input',fixture.managerPin);
        await key('Enter');
    }
    if(mode==='lost'){
        await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('Do not credit twice'),{timeout:5000});
        await capture('wallet-lost');
        await press(submit);
        await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('Wallet'),{timeout:5000});
    }else await page.waitForFunction(()=>document.querySelector('#refund p').innerText.includes('recorded.'),{timeout:6000});
    await capture('wallet-record');
    assert.deepEqual(replies,mode==='changed'?[409,200]:mode==='lost'?[503]:[200]);
    const bill=await db.collection('sales').findOne({_id:sale._id});
    assert.equal(bill.items_return.length,1);
    assert.equal(bill.items_return[0].returnArray.review_required,undefined);
    assert.deepEqual(bill.return_refund_transactions[0].refund_allocation,{Cash:40-sale.wallet_amount,Wallet:sale.wallet_amount});
    const credits=await ledger.find({sale_id:sale._id,type:'in'}).toArray();
    assert.equal(credits.length,1);
    assert.equal(credits[0].amount,sale.wallet_amount);
    assert.equal(String(credits[0]._id),String(bill.items_return[0].returnArray.returnObjId));
    assert.equal((await customer.findOne(match)).balance,expected);
    assert.equal(await db.collection('wallet_checkouts').countDocuments(),0);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10);
    await press('#refund footer button:first-child');
    await press(trigger);
    await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('Wallet'),{timeout:5000});
    assert.equal(await page.$eval(submit,el=>el.hidden),true);
    await capture('wallet-history');
    console.log('PASS original wallet credited once',sale.wallet_amount,'balance',expected,'stock 10',mode);
};
