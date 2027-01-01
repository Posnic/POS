const assert=require('node:assert/strict');

module.exports=async function switchLayout(page,db,name){
    const press=key=>page.keyboard.press(key);
    const chord=async(mod,key)=>{
        await page.keyboard.down(mod);
        try{await press(key);}finally{await page.keyboard.up(mod);}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const shot=async file=>{
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,file+'.png')});
    };
    await chord('Alt','8');
    await wait('#note-editor[open] textarea');
    await page.keyboard.type('Pack separately');
    await chord('Control','Enter');
    await wait('#product-query:focus');
    await chord('Alt','5');
    await wait('.discount input:focus');
    await page.keyboard.type('5');
    await press('Tab');
    await wait('#kb-save:enabled');
    const choose=async layout=>{
        await page.focus('.layout-choice');
        await page.select('.layout-choice',layout);
        await wait('[data-view="'+(layout==='grid'?'touch':layout)+'"]');
        assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
        assert.equal(await page.$eval('.discount input',e=>Number(e.value)),5);
        assert.match(await page.$eval('.lines',e=>e.innerText),/Croissant/);
        assert.ok(await page.$eval('.layout-choice',e=>e===document.activeElement));
    };
    for(const layout of ['grid','keyboard','modern'])await choose(layout);
    await shot('basket');
    await press('F9');
    await wait('#cash[open]');
    assert.equal(await page.$eval('#cash-notes div',e=>e.textContent),'Pack separately');
    let requestId,sends=0;
    const channel=await page.createCDPSession();
    await channel.send('Fetch.enable',{patterns:[{urlPattern:'*/sales',requestStage:'Response'}]});
    channel.on('Fetch.requestPaused',event=>{
        if(event.request.method==='POST' && ++sends===1)requestId=event.requestId;
        else void channel.send('Fetch.continueRequest',{requestId:event.requestId});
    });
    try{
        await page.click('#confirm');
        for(let i=0;i<100&&!requestId;i++)await new Promise(r=>setTimeout(r,50));
        assert.ok(requestId,'Waiting for payment response');
        await page.setViewport({width:920,height:768});
        await wait('[data-view="touch"]');
        await press('Enter');
        await press('F7');
        await page.keyboard.type('8123');
        await shot('saving');
        await page.setViewport({width:1366,height:768});
        await wait('[data-view="modern"]');
        assert.ok(await page.$eval('.layout-choice',e=>e.disabled));
    }finally{
        await channel.send('Fetch.disable');
        await channel.detach();
    }
    await wait('#product-query:focus');
    await page.keyboard.type('Cro');
    await press('Enter');
    await new Promise(r=>setTimeout(r,500));
    await shot('after');
    assert.equal(sends,1);
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(sales[0].sales_description,'Pack separately');
    assert.equal(Number(sales[0].sales_total),35);
    assert.equal(String(sales[0].customer_id),String((await db.collection('customers').findOne({name}))._id));
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await page.$eval('.lines',e=>e.childElementCount),0);
    await wait('.missed-scans button:not(#stock-scan-offer)');
    await press('Escape');
    await wait('.layout-choice:enabled');
    console.log('STATE saved once and interrupted scan discarded');
};
