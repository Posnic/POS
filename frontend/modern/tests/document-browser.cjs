'use strict';

const assert=require('node:assert/strict');

module.exports=function browserChecks({page,key,touch,capture,panel,input,row}){
    const visible=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const press=selector=>touch?page.tap(selector):page.click(selector);
    const search=async value=>{
        await page.focus(input);
        await page.keyboard.down('Control');
        await key('a');
        await page.keyboard.up('Control');
        await page.keyboard.type(value);
        await key('Enter');
    };
    const rows=async count=>page.waitForFunction((s,n)=>document.querySelectorAll(s).length===n,{timeout:6000},row,count);
    const evaluateBounds=async()=>assert.ok(await page.$eval(panel,el=>
        el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().right<=innerWidth &&
        [...el.querySelectorAll('button,input:not(#rb-itemLayout input),select,#rb-itemLayout label')].filter(b=>b.offsetWidth).every(b=>
            b.getBoundingClientRect().height>=44 && b.getBoundingClientRect().right<=innerWidth)));
    const themes=async (step,selectors)=>{
            const contrast=require('./contrast.cjs');
            const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...presets,'custom']){
                await page.evaluate(async preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                        ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                for(const selector of selectors)
                    assert.ok(await contrast(page,panel+' '+selector)>=4.5,preset+' '+selector);
                await evaluateBounds();
                if(step==='automatic'){
                    assert.ok(await page.$eval('#re-behaviour',el=>{
                        el.scrollIntoView({block:'center',behavior:'instant'});
                        return el.scrollHeight<=el.clientHeight+1 &&
                            ['#re-auto','#re-auto-help'].every(selector=>{
                                const field=el.querySelector(selector),r=field.getBoundingClientRect();
                                return r.height>0 && [r.top+2,r.bottom-2].every(y=>
                                    field.contains(document.elementFromPoint(r.left+r.width/2,y)));
                            });
                    }),preset+' automatic printing control or explanation clipped');
                }
                if(step==='form' || step==='review'){
                    assert.ok(await page.$eval(step==='form'?'#invoice-review':'#invoice-confirm',el=>{
                        const r=el.getBoundingClientRect(), box=el.closest('.qb-detail').getBoundingClientRect();
                        return r.top>=box.top-1 && r.bottom<=box.bottom+1;
                    }),preset+' '+step+' action clipped');
                }
                if(['dark','default','custom'].includes(preset))await capture(step+'-'+preset);
            }
            console.log('PASS '+panel+' '+step,presets.length,'themes and custom RTL');
            await page.evaluate(()=>{document.documentElement.dir='ltr';PosnicPro.themeManager.applyTheme({preset:'default',overrides:{}});});
    };

    return {visible,press,search,rows,evaluateBounds,themes};
};
