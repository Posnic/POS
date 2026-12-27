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
        if(classic && process.argv.includes('--late-settings')){
            await page.waitForSelector('#classic-salesperson');
            await page.waitForFunction(()=>PosnicPro.shiftWidget._setting('sales_team_enable',false));
            // Recreate a direct sale link before the branch settings arrive.
            await page.evaluate(()=>{
                const {local,sales,settings}=PosnicPro;
                local.set('general_settings','{}');
                sales.mountSalesperson();
                if(sales.seller)throw Error('Expected initial picker to be unavailable');
                settings.viewSettings(local.get('branch_id_set'));
            });
            await page.waitForFunction(()=>PosnicPro.shiftWidget._setting('sales_team_enable',false));
            await page.waitForFunction(selector=>document.querySelector(selector)?.getClientRects().length,
                {polling:100,timeout:3500},trigger);
            assert.equal(await page.$$eval(trigger,nodes=>nodes.length),1);
            console.log('Late settings mounted one seller picker');
        }
        await page.waitForSelector(trigger,{visible:true});
        await page.waitForSelector(classic?'#classic-salesperson .seller-query input:not([readonly])':'.seller-query input:not([readonly])');
        if(layout==='keyboard'){
            await page.waitForFunction(()=>document.querySelector('#product-query').placeholder.includes('seller badge'));
            // Toggling a mode returns focus to the scanner and closes More actions.
            for(const hint of ['Scan a barcode or seller badge','Scan an item or seller badge, or type an item name']){
                await page.click('.kb-extra summary');
                await page.click('#barcode-mode');
                await page.waitForFunction(text=>document.querySelector('#product-query').placeholder===text,{timeout:5000},hint);
                assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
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
        if(classic){
            assert.ok(await page.evaluate(()=>{
                const before=PosnicPro.sales.seller;
                PosnicPro.sales.syncSalesperson();
                return before===PosnicPro.sales.seller;
            }));
        }
        assert.match(await page.$eval(trigger,el=>el.textContent),/Meena/);
        assert.ok(await focused());
        const names=await page.$$eval(rows,nodes=>nodes.map(el=>el.textContent));
        assert.equal(names.length,2);
        assert.ok(names.some(name=>/Croissant/i.test(name)));
        assert.ok(names.some(name=>/Danish pastry/i.test(name)));
        assert.deepEqual(requests,['/sales-team/resolve']);
        assert.equal(leaks,0);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+layout+'.png'});
        if(layout==='keyboard'){
            // A badge must not replace an unresolved product decision.
            const shared='8123000001298';
            await db.collection('items').updateMany({name:{$in:['Sourdough','Cinnamon Roll']}},
                {$set:{barcodes:[shared]}});
            const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:5000});
            await type(shared);
            await wait('#cancel-scan:focus');
            await page.keyboard.press('ArrowDown');
            await wait('#barcode-options button:focus');
            await type('PNSELL1-00000000-0000-4000-8000-000000000999');
            await wait('.seller-trigger.invalid');
            assert.ok(await page.$('#barcode-options button:focus'),'seller error stole the product decision');
            assert.equal(await page.$('.seller-picker[open]'),null);
            await wait('#barcode-picker .badge-error:not(:empty)');
            assert.equal(await page.$eval('#barcode-picker',el=>/PNSELL1-/i.test(el.textContent)),false);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/badge-rejected.png'});
            await page.keyboard.press('Escape');
            await wait('#product-query:focus');
            await wait('#kb-save:enabled');
            await page.keyboard.down('Shift');await page.keyboard.press('F9');await page.keyboard.up('Shift');
            await wait('.seller-picker[open]');
            assert.equal(writes,0);
            await page.keyboard.press('Escape');
            await page.focus(input);
            await type(shared);
            await wait('#cancel-scan:focus');
            await type('PNSELL1-00000000-0000-4000-8000-000000000154');
            await wait('.seller-trigger.assigned');
            await wait('#cancel-scan:focus');
            assert.equal(await page.$eval('#barcode-picker .badge-error',el=>el.textContent),'');
            await page.keyboard.press('Escape');await wait('#product-query:focus');
            assert.equal(requests.filter(path=>path==='/sales-team/resolve').length,3);
            assert.equal(leaks,0);
            console.log('Seller correction preserves shared product choice and blocks invalid checkout');
        }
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
