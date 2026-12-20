'use strict';
const assert=require('node:assert/strict');

module.exports=async function header({page,capture,key,touch,pack}){
    const viewport=page.viewport();
    const measure=()=>page.evaluate(()=>{
        const bar=document.querySelector('.modern-sale > header');
        const name=bar.querySelector('strong');
        const controls=[...bar.querySelectorAll(':scope > button')].filter(el=>el.offsetWidth);
        return {name:name.offsetWidth,overflow:bar.scrollWidth-bar.clientWidth,
            bad:controls.filter(el=>{
                const r=el.getBoundingClientRect();
                return r.left<0 || r.right>innerWidth+1 || r.height<44 || r.width<44 ||
                    el.scrollWidth>el.clientWidth+1;
            }).map(el=>el.id)};
    });
    const original=await page.evaluate(()=>{
        const root=document.querySelector('.modern-sale');
        const prev=root.style.fontSize;
        root.style.fontSize='20px';
        return prev;
    });
    await page.setViewport({...viewport,width:320,height:740});
    await capture('header-large');
    const result=await measure();
    console.log('Header 320 large',JSON.stringify(result));
    assert.ok(result.name>=60 && result.overflow<=1 && !result.bad.length);
    const activate=async selector=>{
        if(touch)return page.tap(selector);
        await page.focus(selector);
        await key('Enter');
    };
    const fit=async selector=>{
        const issues=await page.$eval(selector,dialog=>[dialog,...dialog.querySelectorAll('button,input,select,kbd,h2')]
            .filter(el=>el.offsetWidth && (el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().left<0 ||
                el.getBoundingClientRect().right>innerWidth+1)).map(el=>el.id || el.tagName));
        assert.deepEqual(issues,[]);
    };
    if(pack){
        assert.equal(await page.$eval('#classic',el=>el.textContent),pack.lang_modern_keys_classic);
        assert.equal(await page.$eval('#open-guide',el=>el.getAttribute('aria-label')),pack.lang_shortcut_title);
    }
    await activate('#open-guide');
    await page.waitForSelector('#sale-guide[open]');
    await capture('guide-large');
    await fit('#sale-guide');
    assert.ok(await page.$$eval('.guide-list kbd',keys=>keys.length>=4 && keys.every(k=>getComputedStyle(k).direction==='ltr')));
    if(pack)assert.equal(await page.$eval('#guide-title',el=>el.textContent),pack.lang_shortcut_title);
    await activate('#edit-keys');
    await page.waitForSelector('#key-action',{visible:true});
    await capture('editor-large');
    await fit('#sale-guide');
    if(pack)assert.equal(await page.$eval('#guide-title',el=>el.textContent),pack.lang_modern_keys_edit);
    await page.focus('#key-action');
    await key('End');
    assert.ok(await page.$eval('#key-action',el=>el.selectedIndex===el.options.length-1));
    await key('ArrowUp');
    assert.ok(await page.$eval('#key-action',el=>el.selectedIndex===el.options.length-2));
    await key('Home');
    assert.equal(await page.$eval('#key-action',el=>el.selectedIndex),0);
    await key('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'key-choice');
    await key('F9');
    assert.equal(await page.$eval('#key-save',el=>el.disabled),true);
    if(pack)assert.equal(await page.$eval('#key-message',el=>el.textContent),pack.lang_modern_keys_used);
    await key('Escape');
    await page.waitForSelector('#sale-guide:not([open])');
    await activate('#about-design');
    await page.waitForSelector('#design-story[open]');
    await key('Escape');
    await page.waitForSelector('#design-story:not([open])');
    for(const width of [360,480,481,760,768,980,981,1024]){
        await page.setViewport({...viewport,width,height:768});
        const metrics=await measure();
        console.log('Header',width,JSON.stringify(metrics));
        assert.ok(metrics.name>=60 && metrics.overflow<=1 && !metrics.bad.length);
    }
    await page.evaluate(size=>document.querySelector('.modern-sale').style.fontSize=size,original);
    await page.setViewport(viewport);
    await page.focus('#product-query');
    await page.keyboard.down('Alt');
    await key('/');
    await page.keyboard.up('Alt');
    await page.waitForSelector('#sale-guide[open]');
    await key('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await key('F1');
    await page.waitForSelector('.sale-keytip');
    await key('Escape');
    assert.equal(await page.$('.sale-keytip'),null);
    assert.equal(await page.$eval('#review',el=>el.disabled),true);
    await capture('header-restored');
    console.log('PASS header, guide, conflict, About, Alt+/, F1 and focus');
};
