const assert=require('node:assert/strict');
module.exports=async(page,db,session)=>{
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:5000});
    const press=key=>page.keyboard.press(key);
    const open=async()=>{
        await page.keyboard.down('Alt');
        try{await press('q');}finally{await page.keyboard.up('Alt');}
    };
    const sales=db.collection('sales'), items=db.collection('items');
    const stock=await items.find().toArray();
    if(process.argv.includes('--quick-sale-denied')){
        assert.equal(session.quickSaleEnabled,false);
        await open();
        assert.equal(await page.$('#quick-sale-launch'),null);
        assert.equal(await page.$('#quick-item-launch'),null);
        assert.equal(await sales.countDocuments(),0);
        console.log('Quick sale excluded for restricted cashier');
        return;
    }
    assert.equal(session.quickSaleEnabled,true);
    if(process.argv.includes('--mixed-quick'))return require('./mixed-quick.cjs')(page,db);
    let count=0;
    for(const layout of ['keyboard','grid','modern']){
        await page.select('.layout-choice',layout);
        await press('F2');
        await open();
        await wait('#quick-amount:focus');
        await page.keyboard.type('0.001');
        assert.equal(await page.$eval('#quick-sale .primary',el=>el.disabled),true);
        await press('Escape');
        await press('F2');
        if(layout==='grid'){
            await page.click('.coupon-more summary');
            await page.click('#quick-sale-launch');
        }else await open();
        await wait('#quick-amount:focus');
        assert.equal(await page.$eval('#quick-method-label',el=>el.textContent),'Payment method');
        await page.keyboard.type('12.50');
        if(!count){
            await press('Tab');
            await page.keyboard.type('Gift wrap');
        }
        if(layout==='modern'){
            await press('Tab');
            await press('Tab');
            await press('Enter');
            await wait('#quick-sale [role=combobox]:focus');
            await page.keyboard.type('ar');
            await press('Enter');
            await page.focus('#quick-amount');
        }
        await press('Enter');
        await wait('#quick-sale .primary:focus');
        assert.equal(await sales.countDocuments(),count);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/quick-'+layout+'.png'});
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        await wait('#product-query:focus');
        const rows=await sales.find().sort({_id:1}).toArray();
        assert.equal(rows.length,++count);
        const sale=rows.at(-1);
        assert.equal(sale.sales_total,12.5);
        assert.equal(sale.items[0].item_name,count===1?'Gift wrap':'Service');
        assert.equal(sale.payment_mode,layout==='modern'?'Card':'Cash');
        if(layout==='keyboard'){
            await press('F7');
            await wait('#saved-receipt iframe');
            const html=await page.$eval('#saved-receipt iframe',frame=>frame.srcdoc);
            assert.match(html,/Gift wrap/);
            assert.match(html,/12[.]50/);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/quick-receipt.png'});
            await press('Escape');
        }
        console.log('Quick sale',layout,count);
    }
    assert.deepEqual(await items.find().toArray(),stock);
    await open();
    await wait('#quick-amount:focus');
    await page.keyboard.type('7');
    await db.collection('branches').updateMany({},{ $set:{quick_sale_enable:false}});
    await press('Enter');
    await press('Enter');
    await wait('#quick-sale [role=alert]');
    assert.equal(await sales.countDocuments(),count);
    assert.equal(await page.$eval('#quick-sale footer button',el=>el.textContent),'Close');
    await press('Escape');
    await page.reload();
    await wait('#product-query:focus');
    assert.equal(await page.$('#quick-sale-launch'),null);
    await db.collection('branches').updateMany({},{ $set:{quick_sale_enable:true}});
    await page.reload();
    await wait('#product-query:focus');
    await page.keyboard.type('Croissant');
    await press('Enter');
    await wait('.lines>div');
    await open();
    assert.equal(await page.$('#quick-sale[open]'),null);
    assert.equal(await sales.countDocuments(),count);
    assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
    await page.click('.lines>div>button:first-of-type');
    await page.waitForSelector('#quick-sale-launch:enabled',{timeout:4000});
    console.log('Quick sale stale settings, disabled branch and active basket passed');
    await press('F2');
    await open();
    await wait('#quick-amount:focus');
    await page.keyboard.type('22');
    // Discard a genuine successful response after persistence.
    const sessionCDP=await page.createCDPSession();
    await sessionCDP.send('Fetch.enable',{patterns:[{urlPattern:'*/sales',requestStage:'Response'}]});
    let lost=0;
    sessionCDP.on('Fetch.requestPaused',async event=>{
        if(event.request.method==='POST' && event.responseStatusCode>=200 && event.responseStatusCode<300){
            lost++;
            await sessionCDP.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'});
        }else await sessionCDP.send('Fetch.continueRequest',{requestId:event.requestId});
    });
    await press('Enter');
    await press('Enter');
    await wait('#quick-sale [role=alert]');
    await sessionCDP.detach();
    assert.equal(lost,1);
    await press('Escape');
    await open();
    assert.ok(await page.$('#quick-sale[open] .primary[hidden]'));
    assert.equal(await page.$eval('#quick-sale footer button',el=>el.textContent),'Reload');
    await page.click('#quick-sale footer button');
    await wait('.pending-review [data-sale-entry]');
    assert.equal(await sales.countDocuments(),count+1);
    console.log('Quick sale stale settings, basket, lost acknowledgement and review passed');
};
