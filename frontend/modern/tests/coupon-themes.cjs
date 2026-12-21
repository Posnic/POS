'use strict';
const assert = require('node:assert/strict');

module.exports = async function checkCoupon(page, capture, layout, state) {
    const classic = layout === 'classic';
    const viewport=page.viewport();
    const narrow=process.env.CHECK_COUPON_NARROW==='1';
    if (narrow) await page.setViewport({...viewport,width:360,height:740});
    if (narrow && !classic && state==='applied') {
        if (await page.$eval('#open-cart',el=>el.getBoundingClientRect().width>0)) await page.click('#open-cart');
        await page.waitForSelector('#coupon',{visible:true});
    }
    const original = await page.evaluate(()=>({
        dir:document.documentElement.dir, theme:PosnicPro.themeManager.getFromLocal() || {preset:'default'},
        presets:Object.keys(PosnicPro.themeManager.presets)
    }));
    assert.ok(original.presets.length);
    const selectors = classic ? {
        entry:['#sales_coupon_code','#sales_coupon_code::placeholder','#sales_coupon_apply'],
        invalid:['#sales_coupon_status span','#sales_coupon_code'],
        applied:['#sales_coupon_applied','#sales_coupon_clear']
    } : {
        entry:['#coupon-code','#sale-coupon .primary','#cancel-coupon'],
        invalid:['#coupon-result','#coupon-code'],
        applied:['#coupon','#coupon bdi','#coupon .coupon-saving']
    };
    const problems=[];
    await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
    try {
        for (const preset of [...original.presets,'custom']) {
            const rows=await page.evaluate(async (name,selectors)=>{
                document.documentElement.dir=name==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme(name==='custom'?{preset:'custom',overrides:{
                    primaryColor:'#006455',bodyBg:'#edf5f1',cardBg:'#fcfffe',textPrimary:'#132e24',fontSize:17
                }}:{preset:name});
                await document.fonts.ready;
                await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                await Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition)
                    .map(a=>a.finished.catch(()=>{})));
                document.querySelector(selectors[0]).scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
                await new Promise(resolve=>requestAnimationFrame(resolve));
                const rgb = color=>color.match(/[\d.]+/g).map(Number);
                const blend = (fg,bg,opacity=1)=>fg.slice(0,3).map((v,i)=>bg[i]+(v-bg[i])*(fg[3]??1)*opacity);
                const light = values=>values.reduce((sum,v,i)=>{
                    const c=v/255;
                    return sum+[.2126,.7152,.0722][i]*(c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
                },0);
                return selectors.map(selector=>{
                    const [id,pseudo]=selector.split('::');
                    const el=document.querySelector(id);
                    const useLabel=pseudo && getComputedStyle(el,'::placeholder').opacity==='0';
                    const label=useLabel && document.querySelector('label[for="'+id.slice(1)+'"]');
                    const target=label || el;
                    const style=getComputedStyle(target,pseudo && !useLabel?'::'+pseudo:null);
                    const rect=target.getBoundingClientRect();
                    if (id==='#sales_coupon_apply' && target.textContent.trim()==='Apply') {
                        const range=document.createRange();
                        range.selectNodeContents(target);
                        if (range.getClientRects().length>1) throw new Error(name+' split the Apply label');
                    }
                    let bg=[255,255,255];
                    const ancestors=[];
                    for (let node=target;node;node=node.parentElement) ancestors.unshift(node);
                    for (const node of ancestors) bg=blend(rgb(getComputedStyle(node).backgroundColor),bg);
                    const l1=light(blend(rgb(style.color),bg,Number(style.opacity))),l2=light(bg);
                    return {selector:label?'label':selector,ratio:+((Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05)).toFixed(2),
                        outline:parseFloat(style.outlineWidth),focus:target===document.activeElement,
                        control:target.matches('button,input'),
                        fits:rect.width>0 && rect.left>=-1 && rect.right<=innerWidth+1 &&
                            rect.top>=-1 && rect.bottom<=innerHeight+1 && (!target.matches('button,input') ||
                            target.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2))),
                        height:Math.round(rect.height),bg:bg.map(Math.round).join(',')};
                });
            },preset,selectors[state]);
            console.log('Coupon contrast',layout,state,preset,JSON.stringify(rows));
            for (const row of rows) {
                if (row.ratio<4.5 || !row.fits || (row.focus && row.outline<2 && !row.selector.includes('::')) ||
                    (narrow && row.control && row.height<44))
                    problems.push([preset,row]);
            }
            if (['dark','default','custom'].includes(preset)) await capture(state+'-'+preset);
        }
    } finally {
        await page.evaluate(({theme,dir})=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(theme);
        },original);
        await page.emulateMediaFeatures([]);
        if (narrow) await page.setViewport(viewport);
    }
    assert.deepEqual(problems,[]);
};
