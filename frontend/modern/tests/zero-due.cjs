'use strict';
const assert=require('node:assert/strict');

module.exports=async function zeroDue(page,{db}){
    const pack=require('../../../languages/ta.json');
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const press=key=>page.keyboard.press(key);
    const shot=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const item=await db.collection('items').findOne({name:'Croissant'});
    const layout=process.argv.includes('--touch')?'grid':process.argv.includes('--modern')?'modern':'keyboard';
    const keyboard=layout==='keyboard';
    const save=layout==='grid'?'#review':'#kb-save';
    if(layout==='grid')await page.setViewport({width:1024,height:768,hasTouch:true});
    await wait('.layout-choice');
    await page.select('.layout-choice',layout);
    const activate=async selector=>layout==='grid'?page.tap(selector):page.click(selector);
    if(keyboard){
        await wait('#product-query');
        await press('F2');
        await page.keyboard.type('Croissant');
        await press('Enter');
        await wait('#kb-save:enabled');
        await page.keyboard.down('Alt');
        try{await press('5');}finally{await page.keyboard.up('Alt');}
    }else{
        await wait('#product-results button:enabled');
        const row=await page.$$eval('#product-results button',buttons=>buttons.findIndex(b=>b.innerText.includes('Croissant')));
        assert.ok(row>=0);
        const product=(await page.$$('#product-results button'))[row];
        if(layout==='grid')await product.tap();else await product.click();
        await wait(save+':enabled');
        await shot('zero-cart');
        await activate(layout==='modern'?'#kb-discount':'.discount input');
    }
    await wait('.discount input:focus');
    await page.keyboard.type('40');
    await page.waitForFunction(()=>document.querySelector('.total output')?.textContent.includes('₹0.00') &&
        document.querySelector('#review:enabled'),{timeout:15000});
    if(keyboard){
        await page.keyboard.down('Shift');
        try{await press('F9');}finally{await page.keyboard.up('Shift');}
    }else await activate(save);
    const confirmation=keyboard?'#cash[open] #confirm:focus':'#cash[open] #confirm:enabled';
    await wait(confirmation);
    assert.equal(await page.$eval('#cash-title',el=>el.innerText),pack.lang_modern_no_payment_due);
    for(const id of ['cash-given','use-wallet','pay-later','split-toggle']){
        assert.equal(await page.$eval('#'+id,el=>el.checkVisibility()),false,id);
    }
    await shot('zero-review');
    if(keyboard)await press('Escape');else await activate('#cancel');
    await page.waitForSelector('#cash',{hidden:true});
    assert.equal(await db.collection('sales').countDocuments(),0);
    if(keyboard)await press('F9');else await activate(save);
    await wait(confirmation);
    const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    if(keyboard)await press('Enter');else await activate('#confirm');
    const result=await (await reply).json();
    assert.equal(result.type,'success');
    assert.equal(result.data.drawerSale,undefined);
    if(keyboard)await wait('#product-query:focus');
    await page.waitForFunction(label=>document.querySelector('#sale-cart > [role=status]')?.innerText.includes(label),
        {timeout:15000},pack.lang_modern_recorded);
    const text=await page.$eval('#sale-cart > [role=status]',el=>el.innerText);
    assert.ok(text.includes(pack.lang_modern_recorded) && text.includes(pack.lang_modern_no_payment_due));
    await shot('zero-saved');
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(sales[0].sales_total,0);
    assert.equal(sales[0].payment_status,'Paid');
    assert.equal(await db.collection('stocklogs').countDocuments({view_item_id:item._id}),1);
    const current=await db.collection('items').findOne({_id:item._id});
    assert.equal(current.available_quantity,item.available_quantity-1);
    console.log('STATE zero review, cancel, deliberate confirmation, no tender, one sale and movement');
};
