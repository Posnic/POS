'use strict';
const assert=require('node:assert/strict');

module.exports=async function correctionThemes(page,capture,dialog,selectors,prefix=''){
    const contrast=require('./contrast.cjs');
    const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    for(const preset of [...presets,'custom']){
        await page.evaluate(async name=>{
            document.documentElement.dir=name==='custom'?'rtl':'ltr';
            PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            await document.fonts.ready;
        },preset);
        for(const selector of selectors){
            const ratio=await contrast(page,dialog+' '+selector);
            assert.ok(ratio>=4.5,preset+' '+selector+' '+ratio);
        }
        if(dialog==='#payment-review'){
            const dimensions=await page.$eval(dialog,d=>{
                const controls=[...d.querySelectorAll('input,select,button')].filter(el=>!el.closest('[hidden]'));
                return {overflow:d.scrollWidth-d.clientWidth,heights:controls.map(el=>el.offsetHeight)};
            });
            assert.ok(dimensions.overflow<=1,preset+' horizontal overflow '+dimensions.overflow);
            assert.equal(dimensions.heights.length,prefix==='edit-'?5:2);
            assert.ok(dimensions.heights.every(height=>height>=44),preset+' '+dimensions.heights);
        }else assert.ok(await page.$eval(dialog,d=>d.scrollWidth<=d.clientWidth+1 &&
            [...d.querySelectorAll('button:not([hidden]),input,select')].every(el=>el.offsetHeight>=44)));
        if(dialog==='#receipt-drawer-check'){
            assert.ok(await page.$eval('#receipt-lookup',d=>d.scrollWidth<=d.clientWidth+1));
            assert.equal(await page.$eval(dialog+' bdi',n=>getComputedStyle(n).direction),'ltr');
        }else if(dialog==='#receipt-audit'){
            assert.ok(await page.$eval(dialog+' summary',el=>el.offsetHeight>=44));
            await page.$eval(dialog,el=>el.scrollIntoView({block:'center'}));
        }else if(preset==='custom' && dialog!=='#sale-time-editor'){
            // The fixture uses English fallback inside an RTL shell. Prefixes
            // and sentence punctuation must follow the actual text direction.
            assert.equal(await page.$eval(dialog+' p',p=>getComputedStyle(p).direction),'ltr');
            if(dialog==='#discount-approval')
                assert.ok(await page.$eval(dialog+' p',p=>p.textContent.startsWith('\u2066#') && p.textContent.includes('\u2069')));
        }
        if(preset==='dark'||preset==='custom')await capture(prefix+preset);
    }
    console.log('Themes',dialog,presets,'and custom RTL');
    await page.evaluate(()=>{
        document.documentElement.dir='ltr';
        PosnicPro.themeManager.applyTheme({preset:'default'});
    });
};
