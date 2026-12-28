'use strict';
const assert = require('node:assert/strict');
const run = require('./language-page.cjs');

run(async (page,packs,errors) => {
    for (const width of [360,1024]) {
        await page.setViewport({width,height:width===360?640:768});
        for (const locale of packs) {
            const failures = await page.evaluate(async locale => {
                const {checkoutText,direction}=await import('./language.mjs');
                const {mountQuantity}=await import('./quantity.mjs');
                const t=await checkoutText(locale,{get:()=>null},'');
                document.documentElement.lang=locale;
                document.documentElement.dir=direction(locale);
                const root=document.querySelector('main'),events=new AbortController();
                root.replaceChildren();
                const on=(node,type,fn)=>node.addEventListener(type,fn,{signal:events.signal});
                const number=new Intl.NumberFormat(locale,{useGrouping:false}).format;
                const ask=mountQuantity(root,{on,signal:events.signal,locale,t,money:number,remaining:()=>10});
                const get=id=>document.getElementById(id);
                const input=get('quantity-value'),dialog=get('ask-quantity'),failures=[];
                const item={name:'SKU-42 · Café · தேநீர்',price:10,whole:true};
                const edit=ask(item,1,true);
                input.value=number(1.5);
                for(const control of ['quantity-more','quantity-less','add-quantity']){
                    get(control).click();
                    if(!dialog.open || document.activeElement!==input ||
                        !get('quantity-error').textContent.startsWith(t.dictionary.lang_quantity_whole_unit) ||
                        input.value!==number(1.5) || input.selectionStart!==0 || input.selectionEnd!==input.value.length)
                        failures.push(control);
                    if(dialog.scrollWidth>dialog.clientWidth+1 || dialog.getBoundingClientRect().width>innerWidth)
                        failures.push('overflow');
                }
                input.value=number(2);
                get('add-quantity').click();
                if(await edit!==2)failures.push('edit');
                const add=ask({...item,whole:false});
                input.value=number(2.125);
                get('quantity-more').click();
                if(input.value!==number(3.125))failures.push('step');
                input.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',cancelable:true,bubbles:true}));
                if(dialog.open || await add!==3.125)failures.push('tab');
                events.abort();
                return failures;
            },locale);
            if(failures.length)errors.push({locale,width,failures});
        }
    }
    console.log('Quantity packs',packs.length,'widths',2,'errors',errors.length);
    assert.deepEqual(errors,[]);
}).catch(error=>{console.error(error);process.exitCode=1;});
