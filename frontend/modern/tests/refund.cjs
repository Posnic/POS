const assert=require('node:assert/strict');
module.exports=async({page,db,recorded,capture,compact,fixture,key,mode})=>{
    const trigger=(compact?'#receipt-status':'#sale-cart > [role=status]')+' .return-items';
    const next='#refund .primary';
    const input='#refund input';
    const record='/sales/modern/return-record';
    let attempts=0;
    page.on('request',request=>{if(new URL(request.url()).pathname===record) attempts++;});
    await page.click(trigger);
    await page.waitForSelector(input,{visible:true,timeout:5000});
    await capture('refund-choose');
    await page.click(next);
    await page.waitForFunction(()=>document.querySelector('#refund [role=alert]').textContent.length>0);
    await page.focus(input);
    if(compact)await page.tap('#refund section button:last-child');
    else await key('ArrowUp');
    await page.click(next);
    await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('36.00'),{timeout:5000});
    await capture('refund-review');
    await page.click('#refund footer button');
    assert.equal(await page.$eval(input,el=>el.value),'1');
    await page.click(next);
    await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('36.00'));
    assert.equal(attempts,0);
    await page.click(next);
    if(mode==='manager'||mode==='card'){
        const pin='#refund-approval input';
        await page.waitForSelector('#refund-approval[open]',{timeout:4000});
        await capture('refund-approve');
        await key('Escape');
        assert.equal(attempts,0);
        await page.click(next);
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').textContent.includes('declined'));
        assert.equal(attempts,0);
        assert.equal(await page.$eval(pin,el=>el.value),'');
        await capture('refund-declined');
        if(mode==='card')await page.select('#refund-approval select','card');
        await page.type(pin,mode==='card'?fixture.managerCard:fixture.managerPin);
        await key('Enter');
    }
    if(mode==='lost'){
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('unconfirmed'),{timeout:8000});
        await capture('refund-unknown');
        await page.click(next);
        await page.waitForFunction(()=>document.querySelector('#refund section').innerText.includes('36.00'));
        assert.equal(await page.$eval(next,el=>el.hidden),true);
        await capture('refund-check');
    }else{
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('recorded.'),{timeout:8000});
        await capture('refund-done');
    }
    if(mode==='manager'||mode==='card'){
        const evidence=await db.collection('audit_log').find({event:'manager_approval'}).toArray();
        assert.equal(evidence.length,1);
        assert.equal(String(evidence[0].branch_id),String(fixture.branch));
        assert.ok(JSON.stringify(evidence[0]).includes('refund'));
    }
    const bill=await db.collection('sales').findOne({_id:recorded._id});
    assert.equal(attempts,1);
    assert.equal(bill.items_return_total,36);
    assert.equal(bill.items[0].item_quantity,1);
    assert.equal(bill.return_refund_transactions.length,1);
    assert.equal(bill.items_return[0].returnArray.review_required,undefined);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,99);
    assert.equal(await db.collection('stocklogs').countDocuments({process:'Return Sale'}),1);
    await key('Escape');
    await page.click(trigger);
    await page.waitForSelector(input,{visible:true,timeout:5000});
    assert.equal(await page.$eval(input,el=>el.max),'1');
    await capture('refund-history');
    if(mode==='modern'){
        await key('ArrowUp');
        await page.click(next);
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('before recording'));
        await page.click(next);
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('recorded.'));
        await key('Escape');
        await page.click(trigger);
        await page.waitForFunction(()=>document.querySelector('#refund p').textContent.includes('Refunded'));
        assert.equal(await page.$(input),null);
        assert.match(await page.$eval('#refund section',el=>el.innerText),/72[.]00/);
        assert.equal(attempts,2);
        const final=await db.collection('sales').findOne({_id:recorded._id});
        assert.equal(final.items_return_total,72);
        assert.equal(final.sale_process,'FullReturn');
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,100);
        await capture('refund-full');
        console.log('PASS second explicit return, full 72, stock 100, read-only review');
    }
    console.log('PASS Modern first return 36, one retained, stock 99, one initial POST, review reopened',mode);
};
