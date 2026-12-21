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
    assert.equal(await page.$('.ws-rail,.workspace-symbol,.workspace-module'),null);
    await capture('settings-classic');
    console.log('PASS Modern survived reload and rolled back from Settings');
};

exports.rail=async(page,capture)=>{
    const rail='.ws-rail-till';
    await page.waitForSelector(rail,{visible:true,timeout:6000});
    await settled(page);
    const before=await page.evaluate(()=>({hash:location.hash,count:document.querySelectorAll('.cart-qty').length}));
    const tabs=await page.$$eval(rail+' [role=tab]',all=>all.filter(el=>el.offsetWidth).map(el=>{
        const r=el.getBoundingClientRect();
        const label=document.getElementById(el.getAttribute('aria-labelledby'));
        return {id:el.id,width:r.width,height:r.height,text:label?.innerText,visible:!!label?.offsetWidth,
            lines:Math.round(label.offsetHeight/parseFloat(getComputedStyle(label).lineHeight)),
            clipped:el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1};
    }));
    console.log('Rail controls',JSON.stringify(tabs));
    await capture('rail');
    assert.ok(tabs.length>=2 && tabs.every(el=>el.width>=44 && el.height>=44 && el.text && el.visible && !el.clipped));
    assert.ok(tabs.every(el=>el.lines===1),'English labels fit without breaking a word');
    const focus=()=>page.evaluate(()=>document.activeElement.id);
    await page.focus('#'+tabs[0].id);
    for(const [key,index] of [['ArrowDown',1],['End',tabs.length-1],['ArrowDown',0],['ArrowUp',tabs.length-1],['Home',0]]){
        await page.keyboard.press(key);
        assert.equal(await focus(),tabs[index].id);
    }
    await capture('rail-focus');
    const contrast=require('./contrast.cjs');
    const original=await page.evaluate(()=>({dir:document.documentElement.dir,
        settings:PosnicPro.themeManager.getFromLocal()||{preset:document.documentElement.dataset.theme}}));
    const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    try {
        for(const preset of [...presets,'custom']){
            await page.evaluate(preset=>{
                document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            },preset);
            await settled(page);
            const active=await contrast(page,rail+' [role=tab].active');
            const rest=await contrast(page,rail+' [role=tab]:not(.active)');
            console.log('Rail contrast',preset,active,rest);
            assert.ok(Math.min(active,rest)>=4.5,preset);
            const readable=await page.$$eval(rail+' [role=tab]',items=>items.filter(el=>el.offsetWidth).every(el=>{
                const original=el.querySelector('img');
                const label=el.querySelector('.workspace-module');
                return getComputedStyle(original).visibility==='hidden' &&
                    label.offsetHeight<=parseFloat(getComputedStyle(label).lineHeight)+1;
            }));
            assert.ok(readable,'One icon and one line per English module in '+preset);
            if(['dark','custom'].includes(preset)) await capture('rail-'+preset);
        }
    } finally {
        await page.evaluate(({dir,settings})=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(settings);
        },original);
        await settled(page);
    }
    assert.deepEqual(await page.evaluate(()=>({hash:location.hash,count:document.querySelectorAll('.cart-qty').length})),before);
    await page.focus('#sales_new_item_name');
    console.log('PASS labelled rail, keyboard focus without navigation');
};

exports.preview=async(page,capture,interactive)=>{
    await page.waitForSelector('#workspace-layout',{timeout:6000});
    const scenario=process.env.CHECK_WORKSPACE_ENTRY;
    if(scenario){
        await page.waitForFunction(()=>document.querySelector('#layout-choice button:last-child')?.hidden);
        const invitation='#workspace-invitation:not([hidden])';
        const reload=async()=>{
            await page.reload({waitUntil:'domcontentloaded'});
            await page.waitForSelector('#workspace-layout',{timeout:45000});
            await page.waitForSelector('#sales_new_item_name',{visible:true,timeout:45000});
            await page.waitForFunction(()=>document.querySelector('#layout-choice button:last-child')?.hidden &&
                window.jQuery?.isReady && !window.jQuery.active);
        };
        const verify=async(modern,offer)=>{
            assert.equal(!!await page.$(active),modern);
            assert.equal(!!await page.$(invitation),offer);
            assert.ok(await page.$eval('#layout-choice button:last-child',b=>b.hidden));
        };
        const signup=scenario==='signup';
        await verify(signup,!signup);
        await capture(signup?'signup':'invitation');
        if(interactive){
            await page.focus('#sales_new_item_name');
            return;
        }
        if(signup){
            await reload();
            await verify(true,false);
            await change(page,capture,'classic');
            await reload();
            await verify(false,false);
            await capture('classic-saved');
            await change(page,capture,'modern');
        }else{
            const defer=scenario==='later';
            await page.focus(invitation+' button[value='+(defer?'later':'modern')+']');
            await page.keyboard.press('Enter');
            await page.waitForSelector(invitation,{hidden:true,timeout:5000});
            await verify(!defer,false);
            assert.equal(await page.evaluate(()=>document.activeElement.id),'sales_new_item_name');
            await reload();
            await verify(!defer,false);
            await capture(defer?'dismissed':'accepted');
            if(defer) await change(page,capture,'modern');
        }
        console.log('PASS workspace entry and saved choice',scenario);
    }else await change(page,capture,'modern');
    await page.focus('#sales_new_item_name');
    if(interactive) return;
    if(process.env.CHECK_RAIL==='1') await exports.rail(page,capture);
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
