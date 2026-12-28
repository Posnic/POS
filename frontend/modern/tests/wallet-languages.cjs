// Offline component check. All money operations are simulated here. Run the
// signed-in sandbox with --wallet-previous-shift --wallet-rtl for real posting.
'use strict';
const assert = require('node:assert/strict');
const run = require('./language-page.cjs');
run(async (page,packs,errors) => {
        for (const width of [360,1024]) {
            await page.setViewport({ width, height:width===360?640:768 });
            for (const locale of packs) {
                const pack = require('../../../languages/' + locale + '.json');
                const keys = ['lang_wallet_return_finish','lang_wallet_return_interrupted',
                    'lang_wallet_earlier_shift','lang_wallet_earlier_done'];
                assert.ok(keys.every(k => pack[k]?.trim()), locale);
                assert.equal(new Set(keys.map(k => pack[k])).size, 4, locale);
                const failures = await page.evaluate(async ({locale,pack}) => {
                    const {checkoutText,direction} = await import('./language.mjs');
                    const {mountRefund} = await import('./refund.mjs');
                    const t = await checkoutText(locale, {get:()=>null}, '');
                    document.documentElement.dir=direction(locale);
                    document.documentElement.lang=locale;
                    const root=document.querySelector('main'), failures=[];
                    const money = new Intl.NumberFormat(locale,{style:'currency',currency:'INR'}).format;
                    const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
                    for(const earlierShift of [false,true]){
                        root.replaceChildren();
                        const events = new AbortController();
                        const on=(node,type,callback)=>node.addEventListener(type,callback,{signal:events.signal});
                        let posts=0;
                        const client={
                            review:async()=>({wallet:true,history:[],walletRecovery:{
                                earlierShift,walletAmount:25,reference:'RFS0123456789abcdef01234567',amount:40,requestId:'test',
                            }}),
                            finishWallet:async()=>{posts++; return {earlierShift,return_amount:40,
                                return_id:'RFS0123456789abcdef01234567',refund_allocation:{Cash:15,Wallet:25}};},
                        };
                        const refund=mountRefund(root,{on,t,money,locale,client,refresh:()=>{}});
                        refund.open({_id:'fixture',sale_number:'POS-2034-000045'});
                        await tick();
                        const dialog=refund.dialog, button=dialog.querySelector('.primary');
                        const inspect=stage=>{
                            for(const el of [dialog,...dialog.querySelectorAll('form,p,h2,section,footer,button,bdi')]){
                                if(!el.offsetWidth)continue;
                                const r=el.getBoundingClientRect();
                                if((el.clientWidth && el.scrollWidth>el.clientWidth+1) || r.left<0 || r.right>innerWidth+1 ||
                                   (el.tagName==='BUTTON' && (r.bottom>innerHeight+1 || r.top<0)))
                                    failures.push([stage,el.tagName,el.clientWidth,el.scrollWidth,Math.round(r.bottom)]);
                            }
                        };
                        const expected=earlierShift?pack.lang_wallet_earlier_shift:pack.lang_wallet_return_interrupted;
                        if(dialog.querySelector('footer button').textContent!==pack.lang_close ||
                            dialog.querySelector('p').textContent!==expected || button.textContent!==pack.lang_wallet_return_finish ||
                            posts || dialog.querySelector('h2 bdi')?.dir!=='ltr')failures.push('review');
                        inspect('review');
                        button.click();
                        await tick();
                        if(posts!==1 || (earlierShift && dialog.querySelector('p').textContent!==pack.lang_wallet_earlier_done))
                            failures.push('confirmation');
                        inspect('confirmation');
                        dialog.close();
                        events.abort();
                    }
                    return failures;
                }, {locale,pack:Object.fromEntries([...keys,'lang_close'].map(key=>[key,pack[key]]))});
                if(failures.length)errors.push({locale,width,failures});
            }
        }
        console.log('Language packs',packs.length,'states',packs.length*8,'failures',errors.length);
        assert.deepEqual(errors,[]);
}).catch(error=>{console.error(error);process.exitCode=1;});
