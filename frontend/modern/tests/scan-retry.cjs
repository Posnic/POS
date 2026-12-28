const assert=require('node:assert/strict');

// Drop a committed response while the next barcode is arriving.
module.exports=async function scanRetry(page,db,{direct=false,preview=false,capture=async()=>{},product='Cro'}={}){
    const save=async()=>{
        await page.keyboard.down('Shift');
        try{await page.keyboard.press('F9');}finally{await page.keyboard.up('Shift');}
    };
    const key=k=>page.keyboard.press(k);
    const scan=async code=>{await page.keyboard.type(code);await key('Enter');};
    const counts=()=>Promise.all(['sales','stocklogs'].map(n=>db.collection(n).countDocuments()));
    const baseline=await counts();
    const after=baseline.map(n=>n+1);
    await key('F2');
    await scan(product);
    await page.waitForSelector('#kb-save:enabled');
    if(direct){
        // Simulate a synchronous pricing update while the modal takes focus.
        // The cashier has only confirmed the previous quote.
        await page.evaluate(()=>document.querySelector('#cash').addEventListener('focusin',()=>{
            const field=document.querySelector('.discount input');
            field.value='10%';
            field.dispatchEvent(new Event('input',{bubbles:true}));
        },{once:true}));
        await save();
        await page.waitForFunction(()=>!document.querySelector('#cash').open &&
            document.querySelector('#kb-save:enabled') &&
            document.querySelector('#sale-cart .total output').textContent.includes('36.00'),{timeout:8000});
        assert.deepEqual(await counts(),baseline);
        await capture('repriced');
        await page.evaluate(()=>{
            const field=document.querySelector('.discount input');
            field.value='';
            field.dispatchEvent(new Event('input',{bubbles:true}));
        });
        await page.waitForFunction(()=>document.querySelector('#kb-save:enabled') &&
            document.querySelector('#sale-cart .total output').textContent.includes('40.00'),{timeout:8000});
        await key('F2');
    }
    if(!direct){
        await key('F9');
        await page.waitForSelector('#cash-given',{visible:true});
        await key('Enter');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
    }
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
        if(preview)await key('F7');
        else if(direct)await save();
        else await key('Enter');
        const event=await Promise.race([held,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error('No sale response')),20000);
        })]);
        assert.ok(event.responseStatusCode>=200 && event.responseStatusCode<300);
        assert.deepEqual(await counts(),after);
        if(direct){
            await capture('pending');
            const aligned=await page.evaluate(print=>{
                const action=document.querySelector(print?'#kb-print':'#kb-save').getBoundingClientRect();
                const dialog=document.querySelector('#cash');
                const status=dialog.getBoundingClientRect();
                return dialog.matches(':modal') && dialog.getAttribute('aria-labelledby')==='cash-progress' &&
                    !!dialog.querySelector('#cash-progress').innerText &&
                    ['left','top','width','height'].every(field=>Math.abs(status[field]-action[field])<2);
            },preview);
            assert.ok(aligned,'keep the native lock and place progress on the selected action');
            await key('Escape');
            await save();
            assert.ok(await page.$('#cash[open]'));
            assert.equal(requests,1);
            assert.equal(await page.$eval('#cash-given',el=>el.getClientRects().length),0,
                'exact cash must not flash an editable amount while saving');
        }
        await scan('8123000001123');
        await session.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'});
        await page.waitForSelector('#cash[data-retrying] #confirm:enabled',{timeout:24000});
        if(direct){
            await page.waitForSelector('#cash[data-retrying] #confirm:focus',{visible:true});
            assert.equal(await page.$eval('#cash',el=>el.getAttribute('aria-labelledby')),'cash-title');
            await capture('retry');
        }
        await page.focus('#confirm');
        await key('Enter');
        await page.waitForFunction(()=>document.activeElement.id==='product-query'&&!document.querySelector('#cash').open);
        assert.deepEqual(await counts(),after);
        assert.equal(await page.$('.lines > div'),null);
        if(preview)assert.equal(await page.$('.sandbox-receipt[open]'),null,'do not reprint an uncertain save');
        const warned=await page.$eval('.missed-scans',el=>!el.hidden && !!el.innerText.trim());
        console.log('Scan retry',requests,'requests, one saved sale and movement, warning',warned);
        assert.equal(requests,2);
        assert.ok(warned,'Rescan notice lost after retry');
        await key('Escape');
        await page.waitForSelector('.missed-scans',{hidden:true});
        await scan(product);
        await page.waitForSelector('#kb-save:enabled');
        assert.equal(await page.$$eval('.lines > div',rows=>rows.length),1);
        assert.deepEqual(await counts(),after);
    }finally{
        clearTimeout(timer);
        await session.detach();
    }
};
