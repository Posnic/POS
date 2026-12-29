// Host-resolved actions only. This fixture has no signed extension or checkout backend.
'use strict';
const assert=require('node:assert/strict');
const run=require('./language-page.cjs');
run(async(page,packs,errors)=>{
    await page.setViewport({width:1366,height:768});
    await page.addScriptTag({content:require('node:fs').readFileSync('frontend/modern/till-keys.js','utf8')});
    await page.evaluate(async()=>{
        const {mountSale}=await import('./new-sale.mjs');
        const bindings=createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'],{get:()=> 'fixture'});
        window.calls=[];
        const wrap={id:'wrap',target:'sale.actions.v1',label:'Gift wrapping',invoke:args=>{
            calls.push(args);
            return new Promise((resolve,reject)=>{window.finish=resolve;window.fail=reject;});
        }};
        const blocked=()=>{throw Error('unexpected call');};
        window.start=(keyboardActions,loadSaleGuides)=>mountSale(document.querySelector('main'),{
            shop:'Willow',registerName:'01',currency:'INR',digits:2,locale:'en',bindings,
            catalog:[],customers:[],keyboardActions,loadSaleGuides,preview:blocked,pay:blocked
        });
        window.removeSale=start([wrap,...Array.from({length:6},(_,i)=>({
            ...wrap,id:'extra-'+i,label:'Optional service '+(i+1)
        })),{...wrap,invoke:blocked},{...wrap,id:'BAD'},
            {...wrap,target:'unknown',id:'other'},{...wrap,id:'long',label:'<b>Wrap</b> · Geschenkverpackung'}]);
    });
    const key=async letter=>{
        await page.keyboard.down('Alt');
        await page.keyboard.press(letter);
        await page.keyboard.up('Alt');
    };
    const button='#kb-ext-wrap';
    for(const layout of ['grid','keyboard','modern']){
        await page.select('.layout-choice',layout);
        const menu=layout==='grid'?'.coupon-more':'.kb-extra';
        assert.equal(await page.$$(menu+' [id^=kb-ext-]').then(list=>list.length),8,layout);
        assert.equal(await page.$('#kb-ext-long b'),null);
        if(layout==='grid'){
            await page.click('#open-guide');
            await page.click('#edit-keys');
            const closed=async()=>assert.equal(await page.$eval('#key-editor section',el=>el.getClientRects().length),0);
            await closed();
            const initial=await page.$eval('#key-action',el=>el.textContent);
            await page.keyboard.press('ArrowDown');
            await page.keyboard.type('Gift');
            await page.keyboard.press('Escape');
            await closed();
            assert.equal(await page.$eval('#key-action',el=>el.textContent),initial);
            await page.keyboard.press('Enter');
            const options='#key-editor [role=option]';
            assert.ok(await page.$$eval(options,items=>items.length)>10);
            await page.keyboard.type('Ft WR');
            assert.deepEqual(await page.$$eval(options,items=>items.map(item=>item.textContent)),['Gift wrapping']);
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
            await closed();
            await page.focus('#key-choice');
            await page.keyboard.press('F2');
            assert.equal(await page.$eval('#key-save',b=>b.disabled),true);
            await key('w');
            await page.click('#key-save');
            await page.click('#close-guide');
        }
        assert.equal(await page.$eval(button,b=>b.getAttribute('aria-keyshortcuts')),'Alt+W');
        await key('a');
        await page.waitForSelector(menu+'[open] '+button,{visible:true,timeout:1500});
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/menu-'+layout+'.png'});
        const before=await page.evaluate(()=>calls.length);
        await page.click(button);
        await key('w');
        assert.equal(await page.evaluate(()=>calls.length),before+1);
        assert.equal(await page.$eval(menu,m=>m.open),false);
        assert.equal(await page.evaluate(()=>document.activeElement.tagName),'SUMMARY');
        await page.focus('#product-query');
        await page.evaluate(()=>fail(Error('private details')));
        await page.waitForSelector('.sale-action-error:not(:empty)',{timeout:1500});
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        assert.equal(await page.$eval(menu,m=>m.open),false);
        assert.doesNotMatch(await page.$eval('main',m=>m.textContent),/private details/);
        await key('w');
        assert.equal(await page.evaluate(()=>calls.length),before+2);
        await page.evaluate(()=>finish());
        assert.equal(await page.$eval(button,b=>b.disabled),false);
        assert.equal(await page.$('.sale-action-error:not(:empty)'),null);
    }
    await page.setViewport({width:320,height:600});
    await page.evaluate(()=>document.documentElement.dir='rtl');
    await page.focus('#product-query');
    await key('w');
    await page.evaluate(()=>fail(Error('late')));
    await page.waitForSelector('#products .sale-action-error',{visible:true,timeout:1500});
    await key('a');
    await page.waitForSelector('.coupon-more[open] '+button,{visible:true,timeout:1500});
    assert.ok(await page.$eval(button,b=>{
        const rect=b.getBoundingClientRect();
        return rect.height>=44 && rect.left>=0 && rect.right<=innerWidth;
    }));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/compact.png'});
    await page.click(button);
    assert.equal(await page.evaluate(()=>{
        const args=calls.at(-1);
        if(!removeSale())return false;
        window.removeSale=start([]);
        fail(Error('late'));
        return args.signal.aborted && Object.keys(args).join()==='signal';
    }),true);
    await key('w');
    assert.equal(await page.evaluate(()=>calls.length),8);
    assert.equal(await page.$('[id^=kb-ext-],.sale-action-error:not(:empty)'),null);
    // A closed guide must not appear again after reconnection. Its text
    // is inert even when a translated instruction resembles HTML.
    await page.evaluate(()=>{
        removeSale();
        window.requests=[];
        window.removeSale=start([],async (availability=false)=>{
            requests.push(availability);
            if(availability)return true;
            return new Promise((resolve,reject)=>{window.loaded=resolve;window.offline=reject;});
        });
    });
    const guide='#sale-extension-guides';
    const help='#kb-ext-sale-guides';
    const open=async()=>{
        await key('a');
        await page.waitForSelector(help+':enabled',{visible:true,timeout:1500});
        await page.keyboard.press('Enter');
        await page.waitForSelector(guide+' button:focus',{timeout:1500});
    };
    await open();
    await page.keyboard.press('Escape');
    await page.waitForSelector(guide,{hidden:true,timeout:1500});
    await page.evaluate(()=>{window.late=loaded;});
    // The old read can still be pending when the cashier comes back.
    await open();
    await page.evaluate(()=>late([{title:'Old',steps:['Late']}]));
    assert.equal(await page.$(guide+' article'),null);
    await page.evaluate(()=>offline(Error('private network details')));
    const retry=guide+' .guide-retry';
    await page.waitForSelector(retry,{visible:true,timeout:1500});
    assert.doesNotMatch(await page.$eval(guide,d=>d.innerText),/private network details/);
    await page.keyboard.press('Tab');
    assert.ok(await page.$(retry+':focus'));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/guides-retry.png'});
    await page.keyboard.down('Enter');
    try{
        await page.waitForSelector(guide+' > div button:focus',{timeout:1500});
        await page.keyboard.down('Enter');
        assert.ok(await page.$(guide+'[open] > div button:focus'),'held Retry closed the guide');
    }finally{
        await page.keyboard.up('Enter');
    }
    assert.equal(await page.$eval(retry,b=>b.hidden),true);
    await page.evaluate(()=>loaded([{id:'example.test',language:'ar',title:'تجهيز الطلب',
        steps:['تحقق من عدد المنتجات.', '<button>ABC-123</button>']}]));
    await page.waitForSelector(guide+' li');
    assert.equal(await page.$(guide+' li button'),null);
    assert.deepEqual(await page.$$eval(guide+' li',items=>items.map(el=>getComputedStyle(el).direction)),['rtl','rtl']);
    assert.deepEqual(await page.$$eval(guide+' li bdi',items=>items.map(el=>getComputedStyle(el).direction)),['rtl','ltr']);
    assert.equal(await page.$eval(guide+' article',el=>el.lang),'ar');
    assert.deepEqual(await page.evaluate(()=>requests),[true,false,false,false]);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/guides-rtl.png'});
    await page.keyboard.press('Escape');
    assert.deepEqual(errors,[]);
    console.log('Touch, Keyboard and Modern commands, remap, retry, focus and unmount passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
