const assert=require('node:assert/strict');
module.exports=async function basketFields(page,{db},session){
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const press=key=>page.keyboard.press(key);
    const requests=[];
    const details=r=>new URL(r.url()).searchParams.get('kind')==='basket-details';
    page.on('response',r=>{if(details(r)){requests.push(r.status());console.log('basket fields',r.status());}});
    await wait('#product-query:focus');
    for(const [i,code] of ['Cro','Cin','Cro'].entries()){
        await page.focus('#product-query');
        await page.keyboard.type(code,{delay:25});
        await press('Enter');
        await page.waitForFunction(n=>document.querySelectorAll('.lines > div').length===n &&
            document.querySelector('#kb-save:enabled'),{timeout:8000},Math.min(i+1,2));
    }
    if(process.argv.includes('--sale-guides'))await require('./sale-guides.cjs')(page,db,session);
    assert.deepEqual(requests,[]);
    const open=async()=>{
        await page.keyboard.down('Alt');await press('j');await page.keyboard.up('Alt');
        await wait('#basket-finder input:focus');
        await page.keyboard.type('roiss');
    };
    const fields=()=>page.$$eval('.basket-details [data-field]',cells=>cells.map(c=>c.dataset.field));
    await open();
    if(process.argv.includes('--basket-no-access')){
        assert.equal(Object.hasOwn(session,'basketDetailsAvailable'),false);
        assert.equal(await page.$('.basket-details,.basket-retry'),null);
        assert.equal((await page.$$('#basket-matches [role=option]')).length,1);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/staff.png'});
        await press('Enter');
        await wait('.lines > div:focus-within');
        assert.deepEqual(requests,[]);
        console.log('Cashier without extension read access used basket search without a field request');
        return;
    }
    assert.equal(session.basketDetailsAvailable,true);
    await wait('.basket-details dd');
    const value=key=>page.$eval('.basket-details [data-field='+key+'] dd',el=>el.textContent);
    assert.match(await value('unit-price'),/40[.]00/);
    assert.match(await value('line-total'),/80[.]00/);
    assert.deepEqual(await fields(),['barcode','unit-price','line-total']);
    assert.equal(await page.$eval('[data-field=barcode] dd',e=>e.textContent),'8123000001199');
    assert.ok(await page.$eval('[data-field=barcode] dd',e=>{
        const r=document.createRange();r.selectNodeContents(e);
        return r.getClientRects().length===1;
    }));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/details.png'});
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await page.keyboard.type('8123000001199');
    assert.equal((await page.$$('#basket-matches [role=option]')).length,1);
    await page.keyboard.type('zzz');
    assert.deepEqual(await fields(),[]);
    await press('Escape');
    const {license,branch_id}=await db.collection('extension_installations').findOne({extensionId:'example.pick'});
    await db.collection('extension_namespaces').insertOne({license,branch_id,extensionId:'example.pick',lifecycle:{enabled:false}});
    await open();
    await wait('.basket-details dd');
    assert.deepEqual(await fields(),['unit-price','line-total']);
    await press('Escape');
    await db.collection('extension_installations').updateOne({license,branch_id,extensionId:'example.total'},{$set:{enabled:false}});
    await db.collection('extension_installations').updateOne({license,branch_id,extensionId:'example.pick'},{$set:{enabled:false}});
    const response=page.waitForResponse(details);
    await open();
    assert.deepEqual((await (await response).json()).fields,[]);
    assert.deepEqual(await fields(),[]);
    await press('Enter');
    await wait('#kb-save:enabled');
    assert.equal((await page.$$('.lines > div')).length,2);
    assert.deepEqual(requests,[200,200,200]);
    await press('Escape');
    // Simulate an older reply arriving after a failed second lookup.
    const pending=()=>page.waitForRequest(details,{timeout:6000});
    await page.setRequestInterception(true);
    page.on('request',r=>{
        if(r.isInterceptResolutionHandled())return;
        if(!details(r))return r.continue();
    });
    const [delayed]=await Promise.all([pending(),open()]);
    const url=new URL(delayed.url());
    assert.equal(delayed.method(),'GET');
    assert.equal(delayed.postData(),undefined);
    assert.ok(!url.search.includes('8123000001199'));
    await press('Escape');
    const [retry]=await Promise.all([pending(),open()]);
    const position=()=>page.$eval('#basket-matches [aria-selected=true]',el=>{
        const {x,y}=el.getBoundingClientRect();
        return {id:el.id,x,y};
    });
    const selected=await position();
    await retry.respond({status:503,body:'{}',contentType:'application/json'});
    await delayed.respond({status:200,contentType:'application/json',body:JSON.stringify({
        branch:url.searchParams.get('expectedBranch'),user:url.searchParams.get('expectedUser'),fields:['barcode']
    })});
    await page.waitForFunction(()=>document.querySelector('#basket-finder input:focus'));
    await page.keyboard.type('ant');
    await wait('.basket-retry');
    assert.deepEqual(await fields(),[]);
    assert.deepEqual(await position(),selected);
    assert.match(await page.$eval('#basket-finder [role=status]',el=>el.innerText),/Lines.*1/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/retry-details.png'});
    await press('Tab');
    await wait('.basket-retry:focus');
    // The authorised package has been re-enabled. The next read goes to
    // the signed package directory via the normal branch-scoped endpoint.
    await db.collection('extension_installations').updateOne({license,branch_id,extensionId:'example.total'},{$set:{enabled:true}});
    const [refresh]=await Promise.all([pending(),press('Enter')]);
    await refresh.continue();
    await wait('.basket-details dd');
    assert.deepEqual(await fields(),['unit-price','line-total']);
    assert.equal(await page.$eval('#basket-finder input:focus',el=>el.value),'roissant');
    assert.equal(await page.$eval('.basket-retry',el=>el.hidden),true);
    assert.deepEqual(await position(),selected);
    assert.match(await value('line-total'),/80[.]00/);
    await press('Escape');
    const [offline]=await Promise.all([pending(),open()]);
    await offline.respond({status:503,body:'{}',contentType:'application/json'});
    await wait('.basket-retry');
    const wide=page.viewport();
    await page.setViewport({...wide,width:320,height:600});
    await wait('#basket-finder input:focus');
    assert.ok(await page.$eval('.basket-retry',button=>{
        const box=button.getBoundingClientRect();
        const panel=button.closest('dialog');
        return panel.scrollWidth<=panel.clientWidth && box.height>=44 &&
            document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===button;
    }));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/retry-compact.png'});
    const [refused]=await Promise.all([pending(),page.click('.basket-retry')]);
    const settled=page.waitForResponse(details);
    await refused.respond({status:403,body:'{}',contentType:'application/json'});
    assert.equal((await settled).status(),403);
    await wait('#basket-finder input:focus');
    await page.keyboard.type('a');
    await press('Backspace');
    assert.equal(await page.$eval('.basket-retry',el=>el.hidden),true);
    assert.deepEqual(await fields(),[]);
    await press('Escape');
    await page.setViewport(wide);
    await wait('#kb-save:enabled');
    const [down]=await Promise.all([pending(),open()]);
    await down.respond({status:503,body:'{}',contentType:'application/json'});
    await wait('.basket-retry');
    await page.keyboard.type('zzz');
    assert.equal(await page.$eval('.basket-retry',el=>el.hidden),true);
    assert.equal(await page.$('#basket-matches [role=option]'),null);
    for(let i=0;i<3;i++)await press('Backspace');
    await wait('.basket-retry');
    await press('Enter');
    await wait('.lines > div:focus-within');
    assert.equal((await page.$$('.lines > div')).length,2);
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE retry retained search and line position, offline selection worked, no sale');
};
