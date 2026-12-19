const assert = require('node:assert/strict');

exports.seed = async db=>{
    await db.collection('branches').updateOne({},{$set:{sales_ask_quantity:true}});
    await db.collection('items').updateOne({name:'Sourdough'},{$set:{
        barcode_id:'5011397027414',price:80,selling_price:80,unit:'kg',quantity:4,available_quantity:4
    }});
};
exports.exercise = async ({page,db,classicScan:classic,mobileScan:touch,capture,key,errors,writes})=>{
    const input=classic?'.swal2-input':'#quantity-value';
    const search=classic?'#sales_new_item_name':'#product-query';
    const itemId=String((await db.collection('items').findOne({name:'Sourdough'}))._id);
    const tile=classic?'.wsk-cp[id="'+itemId+'"]':'.shelf [aria-label^="Sourdough "]';
    const replace=async value=>{
        await page.focus(input);
        await page.keyboard.down('Control');
        await key('a');
        await page.keyboard.up('Control');
        await page.keyboard.type(value);
        assert.equal(await page.$eval(input,e=>e.value),value);
    };
    if (touch) await page.setViewport({width:390,height:768,hasTouch:true});
    await page.focus(search);
    await page.keyboard.type('5011397027414',{delay:classic?65:0});
    await key('Enter');
    if (classic) await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    else await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('80.00'));
    await capture('scan');
    await page.waitForSelector(tile,{visible:true});
    const pick=async()=>touch?page.tap(tile):page.click(tile);
    await pick();
    await page.waitForSelector(input,{visible:true});
    await capture('entry');
    await key('Escape');
    await page.waitForSelector(input,{hidden:true});
    assert.equal(writes(),0);
    if (!classic && !touch) {
        await key('F2');
        await page.keyboard.type('Sourdough');
        await key('Enter');
    } else await pick();
    await page.waitForSelector(input,{visible:true});
    if (!classic) {
        await replace('3.001');
        await key('Enter');
        await page.waitForSelector('#quantity-value[aria-invalid=true]');
        assert.ok(await page.$eval('#quantity-error',e=>e.textContent.includes('stock')));
        await capture('stock');
    }
    await replace('1.5');
    if (touch) await page.tap('#add-quantity');
    else await key('Tab');
    if (classic) await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===2.5);
    else {
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('200.00'));
        if (touch) await page.tap('#open-cart');
        assert.match(await page.$eval('.lines',e=>e.innerText),/80.00 \/ kg/);
        await page.click('[aria-label="Increase Sourdough"]');
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('280.00'));
        if (touch) await page.tap('.edit-quantity');
        else {
            await page.keyboard.down('Alt');
            await key('y');
            await page.keyboard.up('Alt');
        }
        await page.waitForSelector(input,{visible:true});
        assert.equal(await page.$eval(input,e=>e.value),'3.5');
        await capture('edit');
        await replace('2.5');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('200.00'));
        assert.ok(await page.$eval('.edit-quantity',b=>b.textContent==='2.5'));
    }
    await capture('cart');
    assert.equal(writes(),0);
    if (touch) await page.tap('#review');
    else await key('F9');
    const save=classic?'#save_btn':'#confirm';
    await page.waitForFunction(s=>{
        const b=document.querySelector(s);
        if (!b || b.disabled) return false;
        const r=b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    },{},save);
    if (!classic) assert.match(await page.$eval('#cash dl',e=>e.innerText),/2\.5 × Sourdough · kg/);
    await capture('review');
    await page.click(save);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),1);
    const item=await db.collection('items').findOne({name:'Sourdough'});
    const sales=await db.collection('sales').find().toArray();
    const logs=await db.collection('stocklogs').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(logs.length,1);
    const [sale]=sales;
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),200);
    if (Object.keys(sale.multi_payment||{}).length) assert.deepEqual(sale.multi_payment,{Cash:200});
    else assert.equal(sale.payment_mode,'Cash');
    assert.equal(sale.items.length,1);
    const [line]=sale.items;
    assert.equal(String(line.item_id),String(item._id));

    assert.equal(Number(line.item_quantity),2.5);
    assert.equal(Number(logs[0].item_quantity),2.5);
    assert.equal(Number(logs[0].opening_balance),4);
    assert.equal(Number(logs[0].closing_balance),1.5);
    assert.equal(item.available_quantity,1.5);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',classic?'Classic':'Modern','scan one, cancel, add 1.5 kg, paid 200, stock 4 to 1.5');
};
