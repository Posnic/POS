// Local display fixture only. Use the signed-in sandbox for live extension reads.
'use strict';
const assert=require('node:assert/strict');
const run=require('./language-page.cjs');
run(async(page,packs,errors)=>{
    await page.setViewport({width:320,height:600});
    const failures=[];
    for(const locale of packs){
        const pack=require('../../../languages/'+locale+'.json');
        const issue=await page.evaluate(async locale=>{
            const {checkoutText,direction}=await import('./language.mjs');
            const {cartLabels}=await import('./layout.labels.mjs');
            const {mountBasketFinder}=await import('./basket-finder.mjs');
            const t=await checkoutText(locale,{get:()=>null},'');
            const root=document.querySelector('main');
            document.documentElement.lang=locale;
            document.documentElement.dir=direction(locale);
            root.innerHTML='<button id="find-basket-line"></button><aside id="sale-cart"><div class="line-heading"><b>சாய் · 茶</b></div></aside>';
            const row=root.querySelector('aside');
            row.setAttribute('aria-label',cartLabels(t).title);
            const life=new AbortController();
            const {signal}=life;
            const cart=new Map([['1',{row,count:2,item:{sku:'ABC-123'}}]]);
            mountBasketFinder(root,{
                t,locale,signal,cart,number:new Intl.NumberFormat(locale).format,
                on:(el,type,fn)=>el.addEventListener(type,fn,{signal}),
                loadBasketFields:async()=>{throw Error('fixture');}
            });
            root.querySelector('button').click();
            await new Promise(resolve=>requestAnimationFrame(resolve));
            const dialog=root.querySelector('dialog');
            const button=dialog.querySelector('.basket-retry');
            const rect=button.getBoundingClientRect();
            const input=dialog.querySelector('input');
            const css=getComputedStyle(input);
            const measure=document.createElement('canvas').getContext('2d');
            measure.font=getComputedStyle(input,'::placeholder').font || css.font;
            const available=input.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight);
            const result={
                hintFits:measure.measureText(input.placeholder).width<=available,
                title:dialog.querySelector('h2').textContent,
                ok:dialog.scrollWidth<=dialog.clientWidth+1 && button.scrollWidth<=button.clientWidth+1 &&
                    rect.height>=44 && document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===button &&
                    document.activeElement===dialog.querySelector('input'),
                status:dialog.querySelector('[role=status]').textContent,label:button.textContent
            };
            life.abort();
            return result;
        },locale);
        if(!issue.ok || !issue.hintFits || !issue.title.includes(pack.lang_modern_cart) || !issue.status.includes(pack.lang_failed_to_load_details) ||
            issue.label!==pack.lang_desktop_retry)failures.push({locale,...issue});
        if(process.env.BOARD && ['ar','lt','ta','ja'].includes(locale)){
            await page.screenshot({path:process.env.BOARD+'/basket-'+locale+'.png'});
        }
        await page.evaluate(()=>document.querySelector('dialog').close());
    }
    console.log('Basket detail retry',packs.length,'packs',JSON.stringify(failures));
    assert.deepEqual(failures,[]);
    assert.deepEqual(errors,[]);
    console.log('Basket retry labels and hit targets passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
