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
        window.start=keyboardActions=>mountSale(document.querySelector('main'),{
            shop:'Willow',registerName:'01',currency:'INR',digits:2,locale:'en',bindings,
            catalog:[],customers:[],keyboardActions,preview:blocked,pay:blocked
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
            await page.keyboard.press('Enter');
            const options='#key-editor [role=option]';
            assert.ok(await page.$$eval(options,items=>items.length)>10);
            await page.keyboard.type('Ft WR');
            assert.deepEqual(await page.$$eval(options,items=>items.map(item=>item.textContent)),['Gift wrapping']);
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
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
    assert.deepEqual(errors,[]);
    console.log('Touch, Keyboard and Modern commands, remap, retry, focus and unmount passed');
}).catch(error=>{console.error(error);process.exitCode=1;});
