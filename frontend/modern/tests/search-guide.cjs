'use strict';
const assert=require('node:assert/strict');

module.exports=async function searchGuide({page,capture,key,touch,pack}){
    const input='#product-query';
    const state=async name=>page.waitForSelector('#product-feedback[data-state="'+name+'"]');
    const focus=async()=>assert.equal(await page.$eval(input,el=>el===document.activeElement),true);
    const check=async name=>{
        await state(name);
        await capture('search-'+name);
        assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('#product-feedback button:not([hidden])')]
            .filter(b=>{const r=b.getBoundingClientRect();return r.left<0 || r.right>innerWidth || r.height<44 || b.scrollWidth>b.clientWidth+1;})
            .map(b=>b.id)),[]);
        assert.equal(await page.$eval('#review',el=>el.disabled),true);
        const text=await page.$eval('#product-feedback p',el=>el.textContent);
        console.log('Product feedback',name,text);
        assert.doesNotMatch(text,/&hellip;|synthetic-detail/);
        return text;
    };
    const activate=async target=>{
        if(touch)return page.tap(target);
        await key('Tab');
        assert.equal(await page.$eval(target,el=>el===document.activeElement),true);
        await key('Enter');
    };
    const viewport=page.viewport();
    await state('idle');
    await capture('search-start');
    if(touch)await page.setViewport({...viewport,width:360,height:740,hasTouch:true});
    await page.focus(input);
    await page.keyboard.type('MissingProduct765');
    const empty=await check('empty');
    if(pack?.lang_sl_no_matches)assert.equal(empty,pack.lang_sl_no_matches);
    await key('Enter');
    await state('empty');
    await activate('#reset-products');
    await focus();
    await state('idle');
    assert.equal(await page.$eval(input,el=>el.value),'');
    // Delay a real matching response and simulate one transient transport failure.
    await page.evaluate(()=>{
        const get=PosnicPro.get;
        PosnicPro.get=function(params,done,fail){
            if(params.url!=='items/getOnlineItemsAjaxList' || params.data.query!=='Croiss')
                return get.apply(this,arguments);
            PosnicPro.get=get;
            return get.call(this,params,()=>{
                window.rejectSearch=()=>fail({status:503,responseJSON:{message:'synthetic-detail'}});
            },fail);
        };
    });
    await page.keyboard.type('Croiss');
    await page.waitForFunction(()=>!!window.rejectSearch);
    await check('loading');
    await key('Enter');
    await page.evaluate(()=>{window.rejectSearch();delete window.rejectSearch;});
    const error=await check('error');
    if(pack?.lang_could_not_load_try_again)assert.equal(error,pack.lang_could_not_load_try_again);
    if(process.env.CHECK_SEARCH_THEMES==='1'){
        const contrast=require('./contrast.cjs');
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        assert.ok(presets.length>=11);
        for(const preset of [...presets,'custom']){
            await page.evaluate(async preset=>{
                PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                    ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
            },preset);
            const selectors=['#product-feedback p','#retry-products','#reset-products'];
            if(!touch)selectors.push('.cart-guide strong','.cart-guide span');
            for(const selector of selectors){
                assert.ok(await contrast(page,selector)>=4.5,preset+' '+selector);
                assert.ok(await page.$eval(selector,el=>{
                    const box=el.getBoundingClientRect();
                    return box.width>0 && box.height>0 && box.left>=0 && box.right<=innerWidth+1 &&
                        box.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1 &&
                        (!el.matches('button') || box.height>=44);
                }),preset+' '+selector+' fit');
            }
            if(['default','dark','custom'].includes(preset))await capture('search-'+preset);
        }
        console.log('PASS feedback contrast and bounds',presets.length,'presets plus custom');
        await page.evaluate(()=>PosnicPro.themeManager.applyTheme({preset:'default',overrides:{}}));
    }
    await activate('#retry-products');
    await focus();
    await check('results');
    assert.equal(await page.$eval(input,el=>el.value),'Croiss');
    assert.equal(await page.$$eval('.shelf button',els=>els.length),1);
    await key('Escape');
    await state('idle');
    if(touch)await page.setViewport(viewport);
    await page.focus(input);
    console.log('PASS no match, reset, loading, failed search, retry without adding and Escape');
};
