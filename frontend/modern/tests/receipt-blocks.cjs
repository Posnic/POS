'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,press,themes,capture,key}){
    const field='#rb-list';
    const choose=async name=>{
        const id=await page.$eval(field,(el,name)=>[...el.options].find(o=>o.text.includes(name))?.value,name);
        assert.ok(id,name);
        await page.select(field,id);
    };
    const disabled=selector=>page.$eval(selector,el=>el.disabled);
    const count=()=>page.$eval(field,el=>el.options.length);
    const insert=async type=>{
        await page.select('#rb-insert',type);
        await press('#rb-add');
    };
    await press('#re-blocks summary');
    const initial=await count();
    await choose('Items');
    assert.ok(await disabled('#rb-remove'));
    assert.ok(await disabled('#rb-down'));
    await press('#rb-showRowNumbers');
    await choose('Totals');
    assert.ok(await disabled('#rb-up'));
    await insert('field:customer_email');
    await page.select('#rb-width','50');
    await press('#rb-remove');
    assert.equal(await count(),initial);
    await press('#re-undo');
    assert.equal(await count(),initial+1);
    assert.equal(await page.$eval('#rb-width',el=>el.value),'50');
    await press('#rb-remove');
    await insert('divider');
    await page.select('#rb-lineStyle','solid');
    await page.select('#rb-width','65');
    await capture('divider');
    await insert('text');
    await page.focus('#rb-text');
    await page.keyboard.type('Welcome <daily> & thanks');
    await page.select('#rb-align','center');
    await page.select('#rb-fontSize','18');
    await press('#rb-bold');
    const steps=await page.$eval(field,el=>el.selectedIndex-[...el.options].findIndex(o=>o.text.includes('Totals')));
    assert.ok(steps>0);
    for(let i=0;i<steps;i++){
        await page.focus('#rb-up');
        await key('Enter');
    }
    assert.equal(await count(),initial+2);
    const frame=await (await page.$('#receipt-editor iframe')).contentFrame();
    await frame.waitForFunction(()=>document.body.innerText.includes('Welcome <daily> & thanks'),{timeout:4000});
    if(await page.evaluate(()=>innerWidth>=721)){
        assert.ok(await page.$eval('#re-save',el=>{
            const box=el.getBoundingClientRect(),panel=el.closest('dialog').getBoundingClientRect();
            const list=document.querySelector('#rb-list').getBoundingClientRect();
            const options=document.querySelector('#receipt-editor .re-options').getBoundingClientRect();
            return box.bottom<=panel.bottom && box.top>=panel.top && list.top>=options.top-1 && list.bottom<=options.bottom+1;
        }));
    }
    await themes('blocks',['#rb-list','#rb-align','#rb-text','#rb-remove']);
    await press('#re-blocks summary');
};
