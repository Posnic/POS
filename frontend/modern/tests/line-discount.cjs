const assert=require('node:assert/strict');

// Disposable signed-in shop only. Exercise the real pricing and save endpoints.
module.exports=async function lineDiscount(page,db){
    const press=k=>page.keyboard.press(k);
    const chord=async(mod,key)=>{
        await page.keyboard.down(mod);
        try{await press(key);}finally{await page.keyboard.up(mod);}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const scan=async name=>{
        await press('F2');
        await page.keyboard.sendCharacter(name);
        await press('Enter');
        await wait('#kb-save:enabled');
    };
    const edit=async value=>{
        await chord('Alt','9');
        await wait('#line-discount[open] input:focus');
        await page.keyboard.sendCharacter(value);
        await wait('#line-discount [type=submit]:enabled');
    };
    const priced=amount=>page.waitForFunction(text=>
        document.querySelector('#kb-save:enabled') &&
        document.querySelector('.lines .kb-amount')?.textContent.includes(text),{timeout:6000},amount);
    await scan('Croissant');
    await scan('Cinnamon Roll');
    await wait('.lines > div:nth-child(2)');
    await press('ArrowUp');
    await edit('10%');
    assert.match(await page.$eval('#line-result',el=>el.textContent),/96[.]00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/discount.png'});
    await press('Enter');
    await priced('36.00');
    assert.equal(await page.$$eval('.edit-discount[data-applied]',els=>els.length),1);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/applied.png'});
    await page.click('.edit-discount');
    await wait('#line-discount[open] input');
    await page.click('#restore-line');
    await wait('#line-discount [type=submit]:enabled');
    await press('Escape');
    await priced('36.00');
    await press('F2');
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:8000});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(Number(sales[0].sales_total),96);
    assert.equal(await db.collection('stocklogs').countDocuments(),2);
    console.log('Selected line, preview, cancel, saved discounted total and stock passed');
};
