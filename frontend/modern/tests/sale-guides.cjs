const assert=require('node:assert/strict');
module.exports=async function exercise(page,db,session){
    const button='#kb-ext-sale-guides';
    const panel='#sale-extension-guides';
    if(process.argv.includes('--basket-no-access')){
        assert.equal(session.saleGuidesAvailable,undefined);
        assert.equal(await page.$(button),null);
        return;
    }
    assert.equal(session.saleGuidesAvailable,true);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:5000});
    const before=await page.$eval('.lines',el=>el.childElementCount);
    const open=async(keyboard=false)=>{
        await page.keyboard.down('Alt');
        await page.keyboard.press('a');
        await page.keyboard.up('Alt');
        await wait(button);
        if(keyboard){
            const count=await page.$$eval('.kb-menu button',buttons=>buttons.length);
            for(let i=0;i<count && !await page.$(button+':focus');i++)await page.keyboard.press('ArrowDown');
            assert.ok(await page.$(button+':focus'));
            await page.keyboard.press('Enter');
        }else await page.click(button);
        await wait(panel+' button:focus');
    };
    const close=async()=>{
        await page.keyboard.press('Escape');
        await page.waitForSelector(panel,{hidden:true});
    };
    // Block the guide read on this test page only. Retry through the real
    // authenticated service without refreshing or rebuilding the basket.
    const client=await page.createCDPSession();
    try{
        await client.send('Network.enable');
        await client.send('Network.setBlockedURLs',{urls:['*sales/keyboard-preview*kind=sale-guides*']});
        await open(true);
        await wait(panel+' .guide-retry');
        assert.equal(await page.$(panel+' article'),null);
    }finally{
        await client.send('Network.setBlockedURLs',{urls:[]});
        await client.detach();
    }
    await page.keyboard.press('Tab');
    await wait(panel+' .guide-retry:focus');
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/retry.png'});
    await page.keyboard.press('Enter');
    await wait(panel+' article:nth-child(2)');
    await wait(panel+' button:focus');
    await close();
    await wait('.kb-extra summary:focus');
    await page.keyboard.press('F2');
    await wait('#product-query:focus');
    assert.equal(await page.$eval('.lines',el=>el.childElementCount),before);
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE signed guide retried, scanner ready and basket preserved');
    for(const layout of ['keyboard','grid','modern']){
        await page.select('.layout-choice',layout);
        await open();
        await wait(panel+' article:nth-child(2)');
        assert.deepEqual(await page.$$eval(panel+' article > bdi',nodes=>nodes.map(n=>n.textContent)),['Order packing','Gift service']);
        assert.deepEqual(await page.$$eval(panel+' h3',nodes=>nodes.map(n=>n.textContent)),['Pack the order','Gift collection']);
        assert.equal(await page.$eval(panel,el=>el.scrollWidth<=el.clientWidth),true);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/guides-'+layout+'.png'});
        await close();
        assert.equal(await page.$eval('.lines',el=>el.childElementCount),before);
    }
    const viewport=page.viewport();
    await page.setViewport({width:320,height:600});
    await open();
    await wait(panel+' article:nth-child(2)');
    assert.equal(await page.$eval(panel,el=>el.scrollWidth<=el.clientWidth),true);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/guides-compact.png'});
    await close();
    await page.setViewport(viewport);
    const rows=db.collection('extension_installations');
    const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));
    const {ObjectId}=api('mongodb');
    const current=await rows.findOne({extensionId:'example.pick',branch_id:new ObjectId(session.branch)});
    const filter={license:current.license,branch_id:current.branch_id};
    await rows.updateMany(filter,{$set:{enabled:false}});
    await open();
    await page.waitForFunction(()=>document.querySelector('#kb-ext-sale-guides').hidden);
    assert.equal(await page.$(panel+' article'),null);
    await close();
    await rows.updateMany(filter,{$set:{enabled:true}});
    await page.select('.layout-choice','keyboard');
    await page.focus('#product-query');
    console.log('Signed guide layouts and revocation passed');
};
