const assert=require('node:assert/strict');

module.exports=async function scanDraft(page,db){
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:7000});
    const scan=async code=>{
        await press('F2');
        await page.keyboard.type(code,{delay:25});
        await press('Enter');
    };
    await scan('Cro');
    await wait('#hold-sale:enabled');
    await scan('0000999912345');
    await wait('.missed-scans button:not(#stock-scan-offer)');
    for(const [layout,width] of [['keyboard',1366],['modern',1024],['grid',720]]){
        await press('F2');
        await wait('#product-query:focus');
        await page.select('.layout-choice',layout);
        await page.setViewport({width,height:768});
        const touch=layout==='grid';
        if(touch)await wait('#open-cart');
        for(const id of ['hold-sale','save-quotation','save-invoice']){
            if(touch)await page.click('#open-cart');
            if(id!=='hold-sale')await page.click(touch?'.coupon-more summary':'.kb-extra summary');
            await wait('#'+id+':enabled');
            if(id!=='hold-sale' && !touch){
                await page.waitForFunction(()=>document.querySelector('.kb-menu').style.maxHeight!=='');
                const hit=await page.$eval('#'+id,button=>{
                    button.scrollIntoView({block:'center'});
                    const r=button.getBoundingClientRect();
                    return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                });
                assert.ok(hit,layout+' menu hit target '+id);
                if(id==='save-quotation' && process.env.BOARD)
                    await page.screenshot({path:process.env.BOARD+'/'+layout+'-menu.png'});
            }
            if(id==='hold-sale'&&!touch)await press('F4');
            else await page.click('#'+id);
            assert.equal(await page.$('dialog[open]'),null,layout+' '+id);
            await wait('#product-query:focus');
            await wait('.missed-scans button:not(#stock-scan-offer)');
            assert.equal(await page.$eval('.lines',el=>el.childElementCount),1);
        }
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+layout+'.png'});
    }
    await page.click('.missed-scans button:not(#stock-scan-offer)');
    await page.keyboard.type('00009');
    await page.click('#open-cart');
    await page.click('#hold-sale');
    await wait('#product-query:focus');
    assert.equal(await page.$eval('#product-query',field=>field.value),'00009');
    await page.click('.clear-query');
    for(const kind of ['quotation','invoice']){
        await page.click('#open-cart');
        await page.click('.coupon-more summary');
        await page.click('#save-'+kind);
        await wait('#cart-'+kind+'[open]');
        await press('Escape');
        await page.waitForSelector('#cart-'+kind+':not([open])');
        if(await page.$('.show-cart'))await page.click('#back-products');
    }
    await page.click('#open-cart');
    await page.click('#hold-sale');
    await wait('#park-cart[open] #park-confirm:enabled');
    await press('Escape');
    for(const name of ['sales','stocklogs','quotes','invoices'])assert.equal(await db.collection(name).countDocuments(),0);
    console.log('STATE missed scan protected nine draft actions and dismissal restored Hold');
};
