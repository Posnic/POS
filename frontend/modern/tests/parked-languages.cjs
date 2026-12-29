// Isolated browser fixture. Never send a real order or alter a register.
'use strict';
const assert=require('node:assert/strict');
const run=require('./language-page.cjs');
run(async(page,packs,errors)=>{
    await page.setViewport({width:320,height:600});
    await page.addScriptTag({content:require('node:fs').readFileSync('frontend/modern/till-keys.js','utf8')});
    const failed=[];
    for(const code of packs){
        const result=await page.evaluate(async code=>{
            const {checkoutText,direction}=await import('./language.mjs');
            const {mountSale}=await import('./new-sale.mjs');
            const t=await checkoutText(code,{get:()=>null},'');
            document.documentElement.dir=direction(code);
            document.documentElement.lang=code;
            const root=document.querySelector('main');
            let reads=0;
            const remove=mountSale(root,{
                shop:'Willow',registerName:'01',currency:'INR',digits:2,locale:code,t,
                bindings:window.createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'],{get:()=>null}),
                catalog:[],customers:[],hold:()=>{throw Error('unexpected hold');},
                previewHold:()=>{throw Error('unexpected inspection');},
                parked:async()=>{
                    reads++;
                    return {rows:Array.from({length:4},(_,i)=>({
                        sales_document_id:String(i),sales_id:'H-'+i,customer_name:'Lea',
                        currencyCode:'',total_amount:150,number_of_items:1
                    })),next:'more'};
                }
            });
            const find=selector=>root.querySelector(selector);
            const list=find('#parked-list'),reload=find('#reload-parked');
            find('#parked').click();
            await document.fonts.ready;
            await new Promise(resolve=>requestAnimationFrame(resolve));
            const box=el=>el.getBoundingClientRect();
            const bad=[];
            if(!find('#parked-list [aria-live]').textContent.includes(t.dictionary.lang_receipt_unspecified_currency))bad.push('warning');
            for(const el of list.querySelectorAll('footer button:not([hidden])')){
                const r=box(el);
                if(r.width<44 || r.height<44 || !el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))bad.push(el.id);
            }
            if([list,...list.querySelectorAll('footer,button,input')].some(el=>el.scrollWidth>el.clientWidth+1))bad.push('overflow');
            if(box(find('#parked-list > div')).height<box(find('.parked-entry')).height+5)bad.push('first row');
            reload.click();
            await Promise.resolve();
            if(reads!==2 || document.activeElement!==find('#parked-list input'))bad.push('focus');
            list.close();
            if(!remove())throw Error('did not unmount');
            return bad;
        },code);
        if(result.length)failed.push([code,result]);
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(failed,[]);
    console.log('Parked warnings, actions and refresh focus passed for',packs.length,'language packs');
}).catch(error=>{console.error(error);process.exitCode=1;});
