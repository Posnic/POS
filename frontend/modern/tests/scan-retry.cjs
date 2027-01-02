const assert=require('node:assert/strict');

// Drop a committed response while the next barcode is arriving.
module.exports=async function scanRetry(page,db){
    const key=k=>page.keyboard.press(k);
    const scan=async code=>{await page.keyboard.type(code);await key('Enter');};
    const counts=()=>Promise.all(['sales','stocklogs'].map(n=>db.collection(n).countDocuments()));
    const baseline=await counts();
    const after=baseline.map(n=>n+1);
    await key('F2');
    await scan('Cro');
    await page.waitForSelector('#kb-save:enabled');
    await key('F9');
    await page.waitForSelector('#cash-given',{visible:true});
    await key('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
    const session=await page.createCDPSession();
    await session.send('Fetch.enable',{patterns:[{urlPattern:'*/sales',requestStage:'Response'}]});
    let resolve,requests=0;
    const held=new Promise(done=>{resolve=done;});
    session.on('Fetch.requestPaused',event=>{
        if(event.request.method==='POST' && ++requests===1)resolve(event);
        else void session.send('Fetch.continueRequest',{requestId:event.requestId});
    });
    let timer;
    try{
        await key('Enter');
        const event=await Promise.race([held,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error('No sale response')),20000);
        })]);
        assert.ok(event.responseStatusCode>=200 && event.responseStatusCode<300);
        assert.deepEqual(await counts(),after);
        await scan('8123000001123');
        await session.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'});
        await page.waitForSelector('#cash[data-retrying] #confirm:enabled',{timeout:24000});
        await page.focus('#confirm');
        await key('Enter');
        await page.waitForFunction(()=>document.activeElement.id==='product-query'&&!document.querySelector('#cash').open);
        assert.deepEqual(await counts(),after);
        assert.equal(await page.$('.lines > div'),null);
        const warned=await page.$eval('.missed-scans',el=>!el.hidden && !!el.innerText.trim());
        console.log('Scan retry',requests,'requests, one saved sale and movement, warning',warned);
        assert.equal(requests,2);
        assert.ok(warned,'Rescan notice lost after retry');
        await key('Escape');
        await page.waitForSelector('.missed-scans',{hidden:true});
        await scan('Cro');
        await page.waitForSelector('#kb-save:enabled');
        assert.equal(await page.$$eval('.lines > div',rows=>rows.length),1);
        assert.deepEqual(await counts(),after);
    }finally{
        clearTimeout(timer);
        await session.detach();
    }
};
