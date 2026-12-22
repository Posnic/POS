'use strict';
const assert = require('node:assert/strict');

module.exports = async function checkoutHints(page, capture) {
    const config = await page.evaluate(()=>({
        presets:Object.keys(PosnicPro.themeManager.presets),
        original:PosnicPro.themeManager.getFromLocal() || {preset:'default'},
        dir:document.documentElement.dir
    }));
    assert.ok(config.presets.length);
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    try {
        for (const preset of [...config.presets,'custom']) {
            const measurements = await page.evaluate(async name=>{
                document.documentElement.dir=name==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
                const hint=document.querySelector('.tooltip.show');
                const style=getComputedStyle(hint.querySelector('.tooltip-inner'));
                const ring=getComputedStyle(document.querySelector('#themelink'));
                const light=color=>color.match(/\d+/g).slice(0,3).reduce((value,raw,i)=>{
                    const c=Number(raw)/255;
                    return value+[0.2126,0.7152,0.0722][i]*(c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
                },0);
                const l1=light(style.color),l2=light(style.backgroundColor);
                const box=hint.getBoundingClientRect();
                return {name,contrast:(Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05),
                    focus:document.activeElement.id==='themelink' && parseFloat(ring.outlineWidth)>=2,
                    motion:getComputedStyle(hint).transitionDuration,fits:box.left>=-1 && box.right<=innerWidth+1};
            },preset);
            console.log('Hint palette',JSON.stringify(measurements));
            assert.ok(measurements.contrast>=4.5 && measurements.focus && measurements.fits &&
                measurements.motion==='0s',JSON.stringify(measurements));
            if (['default','dark','custom'].includes(preset)) await capture('hint-'+preset);
        }
    } finally {
        await page.evaluate(({dir,original})=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(original);
        },config);
        await page.emulateMediaFeatures([]);
    }
};
