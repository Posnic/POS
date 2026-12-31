const assert=require('node:assert/strict');

// Drop a real committed response. The next Enter must look up the existing
// customer without retrying the write or abandoning the cashier's basket.
module.exports=async function customerRecovery(page,db){
    const empty=process.argv.includes('--empty-customer-response');
    const name='Till Sample '+Date.now();
    const press=key=>page.keyboard.press(key);
    const sales=await db.collection('sales').countDocuments();
    const logs=await db.collection('stocklogs').countDocuments();
    await page.evaluate(()=>localStorage.setItem('language_code','ta'));
    await page.reload();
    await page.waitForSelector('.keyboard-sale');
    await press('F2');
    await page.keyboard.type('Cro');
    await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    const basket=()=>page.$eval('.lines',node=>node.textContent);
    const before=await basket();
    assert.ok(before.includes('Croissant'));
    const session=await page.createCDPSession();
    const attempts=[];
    await session.send('Fetch.enable',{patterns:[{urlPattern:'*/customers',requestStage:'Response'}]});
    session.on('Fetch.requestPaused',({requestId,request,responseStatusCode})=>{
        if(request.method==='POST' && new URL(request.url).pathname==='/customers'){
            attempts.push(responseStatusCode);
            if(empty)return session.send('Fetch.fulfillRequest',{
                requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],
                body:Buffer.from('null').toString('base64')
            });
            return session.send('Fetch.failRequest',{requestId,errorReason:'ConnectionClosed'});
        }
        return session.send('Fetch.continueRequest',{requestId});
    });
    try{
        await press('F3');
        await page.waitForSelector('#new-name',{visible:true});
        await page.keyboard.type(name);
        await press('Enter');
        await page.waitForFunction(()=>document.activeElement.id==='cancel-customer' &&
            document.querySelector('#save-customer').disabled,{timeout:12000});
        assert.equal(attempts.length,1);
        assert.ok(attempts[0]>=200 && attempts[0]<300);
        assert.equal(await db.collection('customers').countDocuments({name}),1);
        const labels=require('../../../languages/ta.json');
        assert.equal(await page.$eval('#customer-error',el=>el.innerText),labels.lang_modern_customer_unconfirmed);
        assert.equal(await page.$eval('#cancel-customer',el=>el.innerText),labels.lang_find_an_existing_customer);
        assert.ok(await page.evaluate(()=>['#save-customer','#customer-effect'].every(
            selector=>!document.querySelector(selector).getClientRects().length)));
        const original=page.viewport();
        for(const [width,height] of [[390,690],[320,568],[1024,600]]){
            await page.setViewport({width,height});
            await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
            const visible=await page.evaluate(()=>{
                const entry=document.querySelector('#customer-entry');
                const action=document.querySelector('#cancel-customer').getBoundingClientRect();
                const warning=document.querySelector('#customer-error').getBoundingClientRect();
                return document.activeElement.id==='cancel-customer' && entry.scrollWidth<=entry.clientWidth &&
                    warning.height>0 && warning.top>=0 && warning.bottom<=action.top && action.bottom<=innerHeight;
            });
            assert.ok(visible,'Recovery warning and action at '+width);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/uncertain-'+width+'.png'});
        }
        await page.setViewport(original);
        await press('Enter');
        await page.waitForSelector('#customer-picker[open] input',{visible:true});
        assert.equal(await page.evaluate(()=>document.activeElement.value),name);
        const previous=await page.$eval('#choose-customer',el=>el.textContent);
        await press('Enter');
        await page.waitForSelector('#customer-picker[open] .customer-result:focus',{timeout:4000});
        assert.equal(await page.$eval('#choose-customer',el=>el.textContent),previous);
        assert.equal(attempts.length,1);
        await press('Enter');
        await page.waitForFunction(n=>document.querySelector('#choose-customer').textContent===n,{},name);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        // Selecting a customer reprices the basket before the next save.
        await page.waitForSelector('#kb-save:enabled',{timeout:6000});
        assert.equal(await basket(),before);
        assert.equal(attempts.length,1);
        assert.equal(await db.collection('customers').countDocuments({name}),1);
        assert.equal(await db.collection('sales').countDocuments(),sales);
        assert.equal(await db.collection('stocklogs').countDocuments(),logs);
        await press('F3');
        await page.waitForSelector('#save-customer:enabled',{visible:true,timeout:3000});
        await page.waitForSelector('#new-phone',{visible:true,timeout:3000});
        assert.equal(await page.$eval('#customer-effect',el=>el.innerText),labels.lang_modern_customer_saved_now);
        await press('Escape');
        console.log('One customer recovered after lost response. Cart and scan focus preserved, no sale or stock change.');
    }finally{
        await session.detach();
    }
};

// Chrome owns this prompt. Electron handles will-prevent-unload in its main process.
module.exports.checkReload=async function checkReload(page,db){
    const counts=()=>Promise.all(['sales','stocklogs','customers'].map(name=>db.collection(name).countDocuments()));
    const snapshot=await counts();
    const basket=()=>page.$eval('.lines',el=>el.textContent);
    const before=await basket();
    assert.match(before,/Croissant/);
    const stamp=await page.evaluate(()=>performance.timeOrigin);
    async function choose(leave){
        const prompt=new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(Error('Missing unsaved sale prompt')),10000);
            page.once('dialog',async dialog=>{
                clearTimeout(timer);
                try{
                    assert.equal(dialog.type(),'beforeunload');
                    if(leave)await dialog.accept();
                    else await dialog.dismiss();
                    resolve();
                }catch(error){reject(error);}
            });
        });
        await Promise.all([prompt,page.evaluate(()=>{setTimeout(()=>location.reload(),0);})]);
    }
    await choose(false);
    assert.equal(await page.evaluate(()=>performance.timeOrigin),stamp);
    assert.equal(await basket(),before);
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),choose(true)]);
    await page.waitForSelector('.keyboard-sale');
    assert.notEqual(await page.evaluate(()=>performance.timeOrigin),stamp);
    assert.equal(await page.$$eval('.lines > div',rows=>rows.length),0);
    assert.deepEqual(await counts(),snapshot);
    console.log('Stay and Leave protected the basket decision and retained saved records.');
};
