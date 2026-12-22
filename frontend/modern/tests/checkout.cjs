const assert=require('node:assert/strict');

module.exports=async function checkout(page,db){
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const ready=()=>wait('#kb-save:enabled');
    const type=text=>page.keyboard.type(text,{delay:24});
    const tabTo=async selector=>{
        for(let i=0;i<30;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return;
            await press('Tab');
        }
        throw Error('Tab did not reach '+selector);
    };
    const name='Sandbox Till Sample';
    const scan=async()=>{
        await press('F2');
        await type('Cro');
        await press('Enter');
        await ready();
    };
    await scan();
    await press('F3');
    await wait('#new-name');
    await type(name);
    await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#customer-entry').open,{timeout:8000});
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    assert.equal(await db.collection('customers').countDocuments({name}),1);
    await ready();
    const shot=async name=>{
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'buyer-'+name+'.png')});
    };
    await shot('sale');
    await press('F7');
    await wait('.sandbox-receipt');
    const text=await page.$eval('.sandbox-receipt',el=>el.innerText);
    assert.match(text,/Croissant/);
    assert.match(text,/Sandbox Till Sample/);
    assert.doesNotMatch(text,/NaN/);
    await shot('preview');
    if(process.env.BOARD)await page.pdf({path:require('node:path').join(process.env.BOARD,'buyer-preview.pdf'),format:'A5'});
    await page.emulateMediaType('print');
    assert.equal(await page.$eval('.sandbox-receipt footer',el=>getComputedStyle(el).display),'none');
    await page.emulateMediaType('screen');
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await scan();
    await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
    await wait('#customer-picker input');
    await type('Till Sample');
    await wait('#customer-picker div button');
    await press('ArrowDown');await press('Enter');
    await ready();
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
    await press('F9');
    await wait('#split-toggle');
    await tabTo('#split-toggle');await press('Enter');
    await type('15');
    await tabTo('#cash-given');
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await type('100');
    await shot('split');
    await tabTo('#confirm');await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount,{timeout:8000});
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await tabTo('.sandbox-preview');await press('Enter');
    await wait('.sandbox-receipt');
    const rows=await page.$$eval('.sandbox-receipt dl:last-of-type dt',labels=>
        labels.map(el=>[el.textContent,Number(el.nextElementSibling.textContent.replace(/[^0-9.]/g,''))]));
    assert.deepEqual(rows.map(row=>row[1]),[25,15,100,75]);
    assert.match(rows[2][0],/cash received/i);
    await shot('change');
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    const sales=await db.collection('sales').find().sort({_id:1}).toArray();
    assert.equal(sales.length,2);
    const customer=await db.collection('customers').findOne({name});
    for(const sale of sales)assert.equal(String(sale.customer_id),String(customer._id));
    assert.equal(Number(sales[1].multi_payment.Card),15);
    assert.equal(Number(sales[1].multi_payment.Cash),25);
    assert.equal(await db.collection('stocklogs').countDocuments(),2);
    console.log('Customer creation, lookup, F7 preview and saved split passed');
};
