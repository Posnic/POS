'use strict';
const assert=require('node:assert/strict');
exports.seed=async(db,quote,invoice)=>{
    const items=Array.from({length:24},(_,i)=>({
        item_name:['Café noir','抹茶','தேநீர்','قهوة'][i%4]+' · '+(i+1),
        qty:2,unit_price:20,line_total:40
    }));
    for(const [name,doc] of [['quotes',quote],['invoices',invoice]]){
        const result=await db.collection(name).updateOne({_id:doc._id,branch_id:doc.branch_id},{$set:{
            items,subtotal:960,total:961,...(name==='invoices'?{balance:941}:{})
        }});
        assert.equal(result.modifiedCount,1);
    }
};
exports.exercise=async(page,{db})=>{
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const records=()=>Promise.all(['quotes','invoices','sales'].map(name=>db.collection(name).find().sort({_id:1}).toArray()));
    const initial=await records();
    const wait=s=>page.waitForSelector(s,{visible:true,timeout:8000});
    const press=k=>page.keyboard.press(k);
    const shot=name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    await wait('#product-query:focus');
    await page.keyboard.sendCharacter('Croissant');await press('Enter');await wait('#kb-save:enabled');
    const basket=()=>page.$eval('.lines',el=>el.innerText);
    const original=await basket();
    for(const kind of ['quote','invoice']){
        const panel='#'+kind+'-browser',rows=panel+' .qb-rows',detail=panel+' .qb-detail',find='#'+kind+'-item-find';
        await page.focus('#product-query');
        await page.keyboard.down('Alt');await press('a');await page.keyboard.up('Alt');
        await wait('#saved-'+kind+'s');
        await page.click('#saved-'+kind+'s');
        await wait(rows+' button');
        await page.focus('#'+kind+'-query');
        await page.keyboard.sendCharacter('1000');await press('ArrowDown');
        await wait(rows+' button:focus');await press('Enter');await wait(find);
        const text=()=>page.$eval(detail,e=>e.textContent);
        const before=await text();
        assert.equal(await page.$$eval(detail+' dt[data-document-item]',els=>els.length),24);
        if(process.argv.includes('--no-customers'))assert.ok(!before.includes('Orchid Bakery'));
        await page.keyboard.down('Control');await press('f');await page.keyboard.up('Control');
        await wait(find+':focus');
        await page.keyboard.sendCharacter('CAFÉ');await press('ArrowUp');
        const match=detail+' dt[data-match]';
        assert.match(await page.$eval(match,e=>e.innerText),/Café noir · 21/);
        await shot(kind+'-long');
        for(const [width,height,dir] of [[1024,768,'ltr'],[360,640,'rtl']]){
            await page.setViewport({width,height});
            await page.evaluate(d=>document.documentElement.dir=d,dir);
            await page.click('#'+kind+'-item-next');
            await page.focus(find);await press('ArrowUp');
            await shot(kind+'-'+width);
            assert.ok(await page.$eval(match,e=>{
                const box=e.closest('.qb-detail').getBoundingClientRect();
                const panel=e.closest('dialog');
                return panel.scrollWidth<=panel.clientWidth+1 && [e,e.nextElementSibling].every(el=>{
                    const b=el.getBoundingClientRect();
                    return b.top>=box.top-1 && b.bottom<=box.bottom+1 && b.right<=innerWidth+1 && b.left>=-1;
                });
            }));
        }
        await page.keyboard.type('missing');assert.equal(await page.$(match),null);
        await press('Escape');await wait(find+':focus');
        assert.equal(await text(),before);
        await page.keyboard.sendCharacter('தேநீர்');await press('Enter');
        assert.match(await page.$eval(match,e=>e.innerText),/தேநீர் · 7/);
        await press('Escape');await press('Escape');await wait(rows+' button:focus');
        assert.equal(await page.$(find),null);
        await press('Escape');
        await page.setViewport({width:1366,height:768});
        await page.evaluate(()=>document.documentElement.dir='ltr');
        await wait('.keyboard-sale .kb-amount');
        assert.equal(await basket(),original);
        console.log('STATE document search',kind,'24 items, keyboard, RTL and preserved basket');
    }
    assert.deepEqual(await records(),initial);
};
