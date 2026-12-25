const assert=require('node:assert/strict');
module.exports=async function saleTools(page,{origin,db}){
    assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const desktop=await page.evaluate(()=>!!window.electronAPI);
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    await page.goto(origin+'/public/dashboard.html#/sales/new',{waitUntil:'domcontentloaded'});
    const assist='.sale-header-time #ai-assist-launch';
    const tools='.sale-header-time #posnic-desktop-fab .fab-btn';
    await page.waitForSelector(assist,{visible:true,timeout:30000});
    await page.waitForFunction(()=>document.querySelectorAll('.wsk-cp-stock .lang_in_stock').length>=2);
    const tile=await page.evaluateHandle(()=>[...document.querySelectorAll('.wsk-cp')].find(el=>el.innerText.includes('Croissant')));
    await tile.asElement().click();
    await page.waitForSelector('#sales_new_items_tbody tr[id^="touch_row_"]',{visible:true});
    for(const width of desktop?[1366]:[1366,1024,768,390,320]){
        if(!desktop)await page.setViewport({width,height:768});
        await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
        const layout=await page.evaluate(()=>{
            const total=document.getElementById('sales_new_grand_total').getBoundingClientRect();
            const rects=[...document.querySelectorAll('#ai-assist-launch,#posnic-desktop-fab .fab-btn')].filter(el=>el.offsetWidth);
            return {amount:document.getElementById('sales_new_grand_total').textContent,
                reachable:rects.every(el=>{
                    const r=el.getBoundingClientRect();
                    return r.left>=0 && r.right<=innerWidth+1 && r.height>=44 && r.width>=44 &&
                        r.bottom<=total.top && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                }),controls:rects.length};
        });
        console.log('STATE tools',width,JSON.stringify(layout));
        await snap('tools-'+width);
        assert.ok(layout.reachable);
        assert.ok(layout.controls>=1);
        assert.equal(Number(layout.amount),40);
    }
    if(!desktop)await page.setViewport({width:1366,height:768});
    if(await page.$(tools)){
        await page.click(tools);
        await page.waitForSelector('#posnic-desktop-menu',{visible:true,timeout:5000});
        assert.ok(await page.$eval('#posnic-desktop-menu',el=>{
            const r=el.getBoundingClientRect();
            return r.left>=0 && r.right<=innerWidth && el.contains(document.elementFromPoint(r.x+30,r.y+20));
        }));
        await page.keyboard.press('Escape');
    }
    await page.focus(assist);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#ai-assist-chat',{visible:true,timeout:7000});
    await page.keyboard.press('Escape');
    await page.waitForSelector('#ai-assist-chat',{hidden:true,timeout:7000});
    await page.focus('#sales_new_item_name');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#tendered_amount:focus');
    await snap('tools-payment');
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE menu keyboard, tender focus and zero postings');
};
