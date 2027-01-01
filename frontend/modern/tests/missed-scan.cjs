const assert=require('node:assert/strict');

module.exports=async function missedScan(page,db) {
    const dismiss='.missed-scans button:not(#stock-scan-offer)';
    const press=key=>page.keyboard.press(key);
    const quick=async()=>{
        await page.keyboard.down('Shift');
        await press('F9');
        await page.keyboard.up('Shift');
    };
    const shot=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const scan=async code=>{
        await press('F2');
        await page.keyboard.type(code);
        await press('Enter');
    };
    const toggleBarcode=async()=>{
        if(!await page.$eval('.kb-extra',el=>el.open))await page.click('.kb-extra summary');
        const exact=()=>page.$eval('#barcode-mode',el=>el.getAttribute('aria-pressed'));
        const previous=await exact();
        await page.click('#barcode-mode');
        assert.equal(await exact(),previous==='true'?'false':'true');
    };
    let sends=0;
    page.on('request',request=>{
        if(request.method()==='POST' && new URL(request.url()).pathname==='/sales')sends++;
    });
    const missing='0000999912345',valid='8123000001123';
    const items=db.collection('items');
    await items.updateOne({name:'Danish Pastry'},{$set:{barcodes:[valid]}});
    await scan('Cro');
    await page.waitForSelector('#kb-save:enabled');
    const basketTop=()=>page.$eval('#sale-cart',el=>el.getBoundingClientRect().top);
    const beforeScan=await basketTop();
    await press('F2');
    await page.keyboard.type(valid.slice(0,5));
    const duringScan=await basketTop();
    console.log('STATE cart top',beforeScan,duringScan);
    assert.equal(duringScan,beforeScan,'A numeric scan should not displace the basket');
    assert.ok(await page.$('#kb-save:disabled'));
    assert.equal(await page.$eval('#product-feedback',el=>el.dataset.state),'idle');
    await shot('scanner-entry');
    // Pausing for a partial numeric search must still show a real result or
    // an empty state. Never add an item without submitting the code.
    await page.waitForSelector('#product-feedback:is([data-state=results],[data-state=empty])',{timeout:8000});
    assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
    await press('Escape');
    await page.waitForSelector('#kb-save:enabled',{timeout:8000});
    // Within a scanner burst the first digit locks payment. Later digits
    // must not repeatedly announce loading or rewrite the same disabled state.
    const burst=()=>page.$eval('#product-query',(input,code)=>{
        const write=value=>{
            input.value=value;
            input.dispatchEvent(new Event('input',{bubbles:true}));
        };
        write(code[0]);
        const buttons=['#kb-save','#kb-review','#kb-print'].map(id=>document.querySelector(id)).filter(Boolean);
        const observer=new MutationObserver(()=>{});
        for(const button of buttons)observer.observe(button,{attributes:true,attributeFilter:['disabled']});
        observer.observe(document.querySelector('#product-feedback'),{subtree:true,attributes:true,childList:true});
        observer.observe(document.querySelector('.shelf'),{subtree:true,attributes:true,childList:true,characterData:true});
        const locked=()=>buttons.every(button=>button.disabled);
        let safe=locked();
        for(const digit of code.slice(1)){
            write(input.value+digit);
            safe=safe && locked();
        }
        const mutations=observer.takeRecords().length;
        observer.disconnect();
        write('');
        return {safe,mutations};
    },valid);
    for(let mode=0;mode<2;mode++){
        assert.deepEqual(await burst(),{safe:true,mutations:0});
        await toggleBarcode();
    }
    await page.waitForSelector('#kb-save:enabled');
    // A badge is not a product lookup, even when Sales Team is disabled.
    const badge='PNSELL1-00000000-0000-4000-8000-000000000000';
    const badgeRequests=[];
    const record=req=>{
        if((req.url()+' '+req.postData()).toUpperCase().includes(badge))badgeRequests.push(req.method());
    };
    page.on('request',record);
    for(const code of [badge,badge.toLowerCase()]){
        await scan(code);
        await page.waitForSelector(dismiss,{visible:true,timeout:5000});
        assert.equal(await page.$('#stock-scan-offer:not([hidden])'),null);
        assert.match(await page.$eval(dismiss,el=>el.innerText),/Esc/);
        await quick();
        assert.equal(sends,0);
        assert.equal(await page.$eval('#cash',el=>el.open),false);
        const notice=await page.$eval('.missed-scans',el=>el.innerText);
        assert.match(notice,/Salesperson.*Unavailable/);
        assert.ok(!notice.toUpperCase().includes(badge));
        assert.deepEqual(badgeRequests,[]);
        await press('Escape');
        await toggleBarcode();
    }
    page.off('request',record);
    console.log('Disabled seller badges stayed out of catalogue requests in both modes.');
    await scan(missing);
    await page.waitForSelector(dismiss,{visible:true,timeout:8000});
    assert.ok(await page.$eval(dismiss,el=>el.offsetHeight>=44));
    await shot('missed');
    const blocked=async()=>{
        assert.equal(await page.$eval('#cash',el=>el.open),false);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        assert.ok(await page.$eval('.missed-scans',el=>!el.hidden && !document.querySelector('#product-query').value));
        assert.equal(sends,0);
    };
    for(const action of [quick,()=>press('F7'),()=>press('F9'),()=>page.click('#kb-save'),()=>page.click('#kb-print')]){
        await action();
        await blocked();
    }
    // A busy till can pause long enough to start searching a numeric prefix.
    // Hold the real reply until the full scan has already added the product.
    await page.evaluate(prefix=>{
        const get=window.PosnicPro.get;
        window.PosnicPro.get=function(params,done,fail){
            if(params.data?.kind!=='search'||params.data.query!==prefix)
                return get.call(this,params,done,fail);
            window.PosnicPro.get=get;
            return get.call(this,params,result=>{
                window.releasePrefix=()=>done(result);
            },fail);
        };
    },valid.slice(0,5));
    await press('F2');
    await page.keyboard.type(valid.slice(0,5));
    await page.waitForFunction(()=>typeof window.releasePrefix==='function',{timeout:8000});
    assert.ok(await page.$('#kb-save:disabled'));
    await page.keyboard.type(valid.slice(5));
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines > div').length===2 && !document.querySelector('#kb-save').disabled);
    const current=()=>page.evaluate(()=>({
        lines:document.querySelector('.lines').innerText,
        query:document.querySelector('#product-query').value,
        focus:document.activeElement.id,
        feedback:document.querySelector('#product-feedback').dataset.state,
        results:document.querySelector('.shelf').childElementCount,
        missed:document.querySelector('.missed-scans').innerText
    }));
    const active=await current();
    assert.match(active.lines,/Danish Pastry/);
    assert.equal(active.results,0);
    assert.equal(active.query,'');
    assert.equal(active.focus,'product-query');
    await page.evaluate(async()=>{
        window.releasePrefix();
        delete window.releasePrefix;
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
    });
    assert.deepEqual(await current(),active);
    console.log('PASS delayed numeric prefix kept the complete scan, focus and unresolved warning');
    await quick();
    await blocked();
    await page.select('.layout-choice','grid');
    await page.setViewport({width:390,height:780});
    await page.click('#open-cart');
    await page.click('#review');
    await blocked();
    assert.ok(await page.$eval(dismiss,el=>el.offsetHeight>=44));
    for(const [width,height] of [[320,568],[390,780]]){
        await page.setViewport({width,height});
        await shot('missed-compact-'+width);
        const state=await page.$eval('.missed-scans',warning=>{
            const label=warning.querySelector('[role=alert]');
            const buttons=Array.from(warning.querySelectorAll('button:not([hidden])'));
            return {fits:document.documentElement.scrollWidth<=innerWidth&&label.scrollHeight<=label.clientHeight,
                barcode:label.querySelector('bdi').getClientRects().length,
                actions:buttons.every(button=>{
                    const r=button.getBoundingClientRect();
                    return r.top>=label.getBoundingClientRect().bottom&&r.height>=44&&r.width>=44&&
                        button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                }),cart:document.querySelector('#open-cart').getBoundingClientRect().bottom<=innerHeight};
        });
        console.log('STATE compact missed scan',width,JSON.stringify(state));
        assert.deepEqual(state,{fits:true,barcode:1,actions:true,cart:true});
    }
    await page.click(dismiss);
    assert.equal(await page.$eval('.missed-scans',el=>el.hidden),true);
    await page.setViewport({width:1366,height:768});
    await page.select('.layout-choice','modern');
    await scan(missing);
    await page.waitForSelector(dismiss,{visible:true});
    await press('Escape');
    assert.equal(await page.$eval('.missed-scans',el=>el.hidden),true);
    await scan(missing);
    await page.waitForSelector(dismiss,{visible:true});
    await items.updateOne({name:'Cinnamon Roll'},{$set:{barcodes:[missing]}});
    await scan(missing);
    await page.waitForFunction(()=>document.querySelector('.missed-scans').hidden && !document.querySelector('#kb-save').disabled);
    assert.equal(await page.$$eval('.lines > div',els=>els.length),3);
    assert.equal(sends,0);
    await press('F9');
    await page.waitForSelector('#cash[open]',{timeout:5000});
    assert.match(await page.$eval('#cash',el=>el.innerText),/170[.]00/);
    await press('Escape');
    assert.equal(sends,0);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    console.log('Missed scan protected keyboard, pointer, compact Touch and Modern. Corrected label accepted. No writes.');
};
