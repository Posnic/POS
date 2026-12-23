// Synthetic Test Bakery only. Delay one badge response while the next item arrives.
const assert=require('node:assert/strict');

module.exports=async(page,{db})=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(await db.collection('branches').countDocuments({branch_name:'Test Bakery'}),1);
    const first='8123000001199',second='8123000001205';
    for(const [name,code] of [['Croissant',first],[/^Danish pastry$/i,second]]){
        const result=await db.collection('items').updateOne({name},{$set:{barcodes:[code]}});
        assert.equal(result.matchedCount,1);
    }
    let held,leaks=0,writes=0;
    const requests=[];
    await page.setRequestInterception(true);
    page.on('request',request=>{
        const path=new URL(request.url()).pathname;
        if(path.startsWith('/sales-team/'))requests.push(path);
        if(path==='/sales' && request.method()==='POST')writes++;
        if(/PNSELL1-/i.test(request.url()) ||
           (path!=='/sales-team/resolve' && /PNSELL1-/i.test(request.postData()||'')))leaks++;
        if(path==='/sales-team/resolve' && !held){held=request;return;}
        return request.continue();
    });
    const type=async value=>{
        await page.keyboard.type(value);
        await page.keyboard.press('Enter');
    };
    for(const layout of ['classic','grid','modern','keyboard']){
        const classic=layout==='classic';
        if(classic){
            await page.waitForFunction(()=>location.hash==='#/dashboard' && window.PosnicPro?.sales);
            await page.evaluate(()=>{location.hash='#/sales/new';});
        }else{
            await page.goto(origin+'/public/keyboard-sale.html',{waitUntil:'domcontentloaded'});
            await page.waitForSelector('.layout-choice');
            await page.select('.layout-choice',layout);
            assert.equal(await page.$eval('.layout-choice',el=>el.value),layout);
        }
        const trigger=classic?'#classic-salesperson .seller-trigger':'.seller-trigger';
        const input=classic?'#sales_new_item_name':'#product-query';
        const rows=classic?'#sales_new_items_tbody tr[id^="touch_row_"]':'.lines > div';
        await page.waitForSelector(trigger,{visible:true});
        await page.waitForSelector(classic?'#classic-salesperson select:enabled':'.seller-query input:not([readonly])');
        if(layout==='keyboard'){
            await page.waitForFunction(()=>document.querySelector('#product-query').placeholder.includes('seller badge'));
            const mode=await page.$('#barcode-mode');
            if(mode && await mode.evaluate(el=>!el.hidden && !el.disabled)){
                await page.click('.kb-extra summary');
                await page.click('#barcode-mode');
                await page.waitForFunction(()=>document.querySelector('#product-query').placeholder==='Scan a barcode or seller badge');
                await page.click('#barcode-mode');
                await page.waitForFunction(()=>document.querySelector('#product-query').placeholder.includes('item name'));
                await page.click('.kb-extra summary');
            }
            assert.match(await page.$eval(input,el=>el.getAttribute('aria-description')),/seller badge/);
        }
        requests.length=0;
        await page.focus(input);
        await type(first);
        const waitLines=count=>page.waitForFunction((s,n)=>document.querySelectorAll(s).length===n,
            {timeout:10000},rows,count);
        await waitLines(1);
        assert.deepEqual(requests,[]);
        held=null;
        await type('PNSELL1-00000000-0000-4000-8000-000000000154');
        for(let i=0;!held && i<300;i++)await new Promise(resolve=>setTimeout(resolve,10));
        assert.ok(held);
        const focused=()=>page.evaluate(s=>document.activeElement===document.querySelector(s),input);
        try{
            assert.ok(await focused());
            await type(second);
            await waitLines(2);
        }finally{await held.continue();}
        await page.waitForSelector(trigger+'.assigned',{visible:true,timeout:10000});
        assert.match(await page.$eval(trigger,el=>el.textContent),/Meena/);
        assert.ok(await focused());
        const names=await page.$$eval(rows,nodes=>nodes.map(el=>el.textContent));
        assert.equal(names.length,2);
        assert.ok(names.some(name=>/Croissant/i.test(name)));
        assert.ok(names.some(name=>/Danish pastry/i.test(name)));
        assert.deepEqual(requests,['/sales-team/resolve']);
        assert.equal(leaks,0);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+layout+'.png'});
        // Remove the two synthetic items before navigating. Never bypass unsaved basket protection.
        if(!classic){
            for(const left of [1,0]){
                await page.click('.lines > div > button[aria-label^="Decrease "]');
                await waitLines(left);
            }
        }
        console.log(layout,'two products, one badge validation, seller assigned, scan focus retained');
    }
    assert.equal(writes,0);
    assert.equal(await db.collection('sales').countDocuments(),0);
};
