const assert=require('node:assert/strict');
const active='.posnic-workspace';
const menu='#dropdown-theme .dropdown-menu';
async function settled(page){
    await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1)
            .map(a=>a.finished.catch(()=>{})));
    });
}
async function change(page,capture,value){
    await page.click('#themelink');
    await page.waitForSelector(menu+'.show',{visible:true,timeout:4000});
    await settled(page);
    if(value==='modern') await capture('layout-picker');
    await page.click('#workspace-layout [value='+value+']');
    await page.waitForSelector(menu,{hidden:true,timeout:4000});
    await settled(page);
    assert.equal(!!await page.$(active),value==='modern');
}
exports.switchDraft=async(page,capture)=>{
    await page.waitForSelector('#workspace-layout',{timeout:5000});
    const state=()=>page.evaluate(()=>({
        lines:[...document.querySelectorAll('#sales_new_items_table .cart-qty')].map(el=>[el.id,el.value]),
        total:document.querySelector('#sales_new_grand_total').textContent,route:location.hash,
        theme:PosnicPro.themeManager.getFromLocal(),customer:document.querySelector('#sales_new_customer_id').value
    }));
    const before=await state();
    assert.equal(before.lines.length,1);
    await page.evaluate(()=>{window.saleField=document.querySelector('#sales_new_item_name');});
    for(const value of ['modern','classic','modern']){
        await change(page,capture,value);
        assert.deepEqual(await state(),before);
        assert.equal(await page.evaluate(()=>window.saleField===document.querySelector('#sales_new_item_name')),true);
        await capture('draft-'+value);
    }
    await page.focus('#sales_new_item_name');
    console.log('PASS preserved live draft, product, total, customer, theme and route across layout changes');
};
exports.pages=async(page,capture)=>{
    assert.ok(await page.$(active));
    await page.waitForSelector('#settings-workspace-layout',{visible:true,timeout:5000});
    await settled(page);
    await capture('workspace-settings');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector(active+' #settings-workspace-layout',{visible:true,timeout:45000});
    await settled(page);
    await capture('workspace-reload');
    await page.click('#settings-workspace-layout [value=classic]');
    assert.equal(await page.$(active),null);
    await settled(page);
    await capture('settings-classic');
    console.log('PASS Modern survived reload and rolled back from Settings');
};

exports.preview=async(page,capture,interactive)=>{
    await page.waitForSelector('#workspace-layout',{timeout:6000});
    await change(page,capture,'modern');
    await page.focus('#sales_new_item_name');
    if(interactive) return;
    await capture('sale');
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('#cmdk-input',{visible:true});
    await page.type('#cmdk-input','Layout');
    await capture('layout-search');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement.closest('#workspace-layout')?.id==='workspace-layout',{timeout:5000});
    assert.ok(await page.$(active));
    await page.keyboard.press('Escape');
    await page.waitForSelector(menu,{hidden:true,timeout:5000});
    for(const [tab,route] of [
        ['inventory','items'],['customer','customers'],['dashboard','quotes'],['dashboard','invoices'],
        ['dashboard','sales'],['manage','settings/modules'],['manage','extensions'],['manage','settings/theme']
    ]){
        await page.locator('#v-pills-'+tab+'-tab').setTimeout(6000).click();
        await settled(page);
        const link='.vertical-menu a[href="#/'+route+'"]';
        await page.locator(link).setTimeout(6000).click();
        await page.waitForFunction(route=>location.hash==='#/'+route && !jQuery.active,{timeout:12000},route);
        await settled(page);
        const state=await page.evaluate(()=>({width:innerWidth,content:document.documentElement.scrollWidth,
            route:location.hash,modern:document.body.classList.contains('posnic-workspace')}));
        console.log('Workspace page',state);
        assert.ok(state.modern);
        assert.ok(state.content<=state.width+1);
        await capture(route.replace('/','-'));
        if(route==='settings/modules'){
            const checkRows=async()=>{
                await page.waitForSelector(active+' #modules_search',{visible:true});
                await settled(page);
                const count=await page.$$eval('#v-pills-modules .module-card',cards=>{
                    let visible=0;
                    for(const card of cards){
                        const icon=card.querySelector('.module-ico')?.getBoundingClientRect();
                        if(!icon?.width) continue;
                        visible++;
                        for(const text of card.querySelectorAll('.module-title,.module-desc')){
                            const range=document.createRange();
                            range.selectNodeContents(text);
                            for(const box of range.getClientRects())
                            if(Math.min(icon.right,box.right)-Math.max(icon.left,box.left)>1 &&
                               Math.min(icon.bottom,box.bottom)-Math.max(icon.top,box.top)>1)
                                throw Error('Feature icon overlaps '+text.textContent.trim());
                        }
                    }
                    return visible;
                });
                assert.ok(count>0);
                console.log('Feature rows checked',count);
            };
            await checkRows();
            const flags=()=>page.$$eval('#v-pills-modules .module-card input[type=checkbox]',
                nodes=>nodes.map(el=>[el.id,el.checked]));
            const initial=await flags();
            await page.type('#modules_search','Quotes');
            await page.waitForFunction(()=>document.querySelector('#v-pills-modules .module-card.search-miss'));
            await capture('features-filtered');
            assert.deepEqual(await flags(),initial);
            await page.click('#modules_search',{clickCount:3});
            await page.keyboard.press('Backspace');
            await page.click('[data-fg-filter=off]');
            assert.deepEqual(await flags(),initial);
            await page.click('[data-fg-filter=all]');
            await page.setViewport({width:390,height:844,hasTouch:true});
            await checkRows();
            await capture('features-phone');
            await page.tap('.topbar-mobile .menu-hamburger');
            await settled(page);
            await capture('menu-phone');
            await page.tap('.topbar-mobile .menu-hamburger');
            await page.setViewport({width:1366,height:768,hasTouch:false});
            await settled(page);
        }
    }
    await page.click('#themelink');
    await page.locator('#dropdown-theme [data-preset=dark]').setTimeout(5000).click();
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark' &&
        PosnicPro.themeManager.getFromLocal()?.preset==='dark',{timeout:5000});
    await settled(page);
    assert.ok(await page.$(active));
    await capture('settings-dark');
    await exports.pages(page,capture);
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark');
};
