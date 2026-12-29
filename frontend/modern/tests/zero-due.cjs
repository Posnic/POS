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
    const preview=process.argv.includes('--zero-preview');
    let reads=0;
    page.on('request',r=>{
        if(new URL(r.url()).pathname==='/sales/keyboard-receipt')reads++;
    });
    const save=layout==='grid'?'#review':'#kb-save';
    if(layout==='grid')await page.setViewport({width:1024,height:768,hasTouch:true});
    await wait('.layout-choice');
    await page.select('.layout-choice',layout);
    const checkHoldSlot=async full=>{
        if(layout==='grid')return;
        const slot=full?'#hold-sale':'#parked', inactive=full?'#parked':'#hold-sale';
        await wait(slot+':enabled');
        assert.equal(await page.$eval(inactive,el=>el.checkVisibility()),false);
        return page.$eval(slot,el=>el.getBoundingClientRect().left);
    };
    const parkedLeft=await checkHoldSlot(false);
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
    assert.equal(await checkHoldSlot(true),parkedLeft);
    const caption=selector=>page.$eval(selector,el=>el.firstChild.nodeValue);
    if(layout!=='grid'){
        assert.equal(await caption('#kb-save'),pack.lang_save_title);
        assert.equal(await caption('#kb-review'),pack.lang_ask_review_sale);
        assert.ok(await page.$eval('#kb-save kbd',el=>el.textContent.trim().length>0));
    }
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
    if(layout!=='grid'){
        await press('F7');
        await wait('#cash[open] #confirm:focus');
        await shot('zero-f7');
        assert.equal(await caption('#confirm'),await caption('#kb-print'));
        await press('Escape');
        await page.waitForSelector('#cash',{hidden:true});
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(reads,0);
    }
    if(preview)await press('F7');
    else if(keyboard)await press('F9');else await activate(save);
    await wait(confirmation);
    assert.equal(await caption('#confirm'),preview?await caption('#kb-print'):pack.lang_finish);
    if(process.argv.includes('--zero-lost-reply')){
        assert.ok(keyboard && !preview);
        await require('./checkout.cjs').recoverSplit(page,db,shot,1,pack);
    }else{
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        if(preview){
            // Keep Enter down as focus moves from Confirm to the receipt.
            await page.evaluate(()=>{
                window.testPrints=0;
                window.print=()=>{window.testPrints++;};
            });
            await page.keyboard.down('Enter');
        }else if(keyboard)await press('Enter');else await activate('#confirm');
        const result=await (await reply).json();
        assert.equal(result.type,'success');
        assert.equal(result.data.drawerSale,undefined);
    }
    if(preview){
        await wait('.sandbox-receipt[open]');
        await wait('.sandbox-receipt footer .primary:focus');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        await page.waitForFunction(()=>!document.querySelector('.sandbox-receipt footer .primary').disabled);
        assert.equal(await page.evaluate(()=>window.testPrints),0,'holding confirm must not trigger Print');
        await shot('zero-slip');
        assert.equal(reads,1);
        const slip=await page.$eval('.sandbox-receipt',el=>el.innerText);
        for(const value of [result.data.sale_number,pack.lang_walk_in_customer,pack.lang_discount_title,
            pack.lang_modern_no_payment_due,'₹0.00'])assert.ok(slip.includes(value),value);
        assert.ok(!slip.includes('Walk-In-Customer'));
        const file=process.env.BOARD && require('node:path').join(process.env.BOARD,'zero-receipt.pdf');
        await require('./preview-paper.cjs').printProof(page,file,async()=>{
            const paper=await page.$eval('.sandbox-receipt',el=>el.innerText);
            assert.ok(paper.includes(result.data.sale_number) && paper.includes(pack.lang_modern_no_payment_due));
        });
        await press('Escape');
        await page.waitForSelector('.sandbox-receipt',{hidden:true});
    }
    if(keyboard)await wait('#product-query:focus');
    if(!preview)assert.equal(reads,0);
    await page.waitForFunction(label=>document.querySelector('#sale-cart > [role=status]')?.innerText.includes(label),
        {timeout:15000},pack.lang_modern_recorded);
    const text=await page.$eval('#sale-cart > [role=status]',el=>el.innerText);
    assert.ok(text.includes(pack.lang_modern_recorded) && text.includes(pack.lang_modern_no_payment_due));
    if(layout!=='grid')assert.equal(await caption('#kb-save'),pack.lang_save_title+' · '+pack.lang_cash);
    assert.equal(reads,preview?2:0);
    assert.equal(await checkHoldSlot(false),parkedLeft);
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
