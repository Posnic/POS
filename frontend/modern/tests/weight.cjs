const assert = require('node:assert/strict');

exports.seed = async (db,scale) => {
    await require('./barcode.cjs').seed(db,.5);
    await db.collection('items').updateOne({name:'Croissant'},{$set:{
        name:'Ground coffee',item_name:'Ground coffee',unit:'kg',item_weight_machine_based:true,
        price:400,selling_price:400
    }});
    if (scale) await db.collection('branches').updateOne({},{$set:{hardware_weight_machine_enable:true}});
};
exports.exercise = async ({page,db,classicScan:classic,mobileScan:touch,scale,retryPrice,capture,key,errors,writes})=>{
    const input=classic?'#weigh_quantity':'#measured';
    if (touch) {
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.tap('.shelf [aria-label^="Ground coffee "]');
    } else {
        await page.focus(classic?'#sales_new_item_name':'#product-query');
        await page.keyboard.type('5011397027414',{delay:classic?65:0});
        await key('Enter');
    }
    await page.waitForSelector(input,{visible:true});
    await capture('entry');
    if (classic) {
        await page.click('[data-weigh-source="manual"]');
        await page.type(input,'0.305');
        await capture('measured');
        await page.click('.swal2-confirm');
        await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===.305);
    } else {
        await modern({page,input,key,touch,scale,retryPrice,capture});
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('122.00'));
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
    await capture('review');
    await page.click(save);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),1);
    const item=await db.collection('items').findOne({name:'Ground coffee'});
    const sales=await db.collection('sales').find().toArray();
    const logs=await db.collection('stocklogs').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(logs.length,1);
    const [sale]=sales;
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),122);
    if (Object.keys(sale.multi_payment||{}).length) assert.deepEqual(sale.multi_payment,{Cash:122});
    else assert.equal(sale.payment_mode,'Cash');
    assert.equal(sale.items.length,1);
    const [line]=sale.items;
    assert.equal(String(line.item_id),String(item._id));
    assert.equal(line.item_unit,'kg');
    assert.equal(Number(line.item_quantity),.305);
    assert.equal(Number(logs[0].item_quantity),.305);
    assert.equal(Number(logs[0].opening_balance),.5);
    assert.equal(Number(logs[0].closing_balance),.195);
    assert.equal(item.available_quantity,.195);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',classic?'Classic':'Modern',scale?'simulated scale':'manual','0.305 kg, paid 122 cash, stock 0.500 to 0.195');
};

async function modern({page,input,key,touch,scale,retryPrice,capture}) {
    const set = async (id,value) => {
        await page.focus(id);
        await page.keyboard.down('Control');
        await key('a');
        await page.keyboard.up('Control');
        await key('Backspace');
        await page.keyboard.type(value);
        assert.equal(await page.$eval(id,e=>e.value),value);
    };
    const enabled = ()=>page.waitForSelector('#set-weight:enabled');
    if (scale) {
        assert.ok(await page.$eval(input,e=>e.readOnly));
        await page.waitForFunction(()=>document.querySelector('#measured').value==='0.305');
        await enabled();
        await capture('stable');
        await page.waitForFunction(()=>!document.querySelector('#measured').value);
        assert.ok(await page.$eval('#set-weight',e=>e.disabled));
        await capture('expired');
        await page.click('#manual');
        await page.click('#scale');
        await enabled();
        assert.equal(await page.$eval(input,e=>e.value),'0.305');
    } else {
        assert.ok(await page.$eval('#scale',e=>e.disabled));
        await set(input,'0.3051');
        assert.ok(await page.$eval('#set-weight',e=>e.disabled));
        await set(input,'0.510');
        assert.match(await page.$eval('#weight-feedback',e=>e.textContent),/stock/);
        await capture('stock');
        await set('#requested','120');
        await set(input,touch?'0.305':'0.300');
        if (retryPrice) {
            await page.waitForSelector('#retry-weight',{visible:true});
            assert.equal(await page.$eval('#set-weight',b=>b.disabled),true);
            assert.equal(await page.$eval(input,e=>e.value),'0.300');
            await capture('price-error');
            await page.click('#retry-weight');
        }
        await enabled();
        await page.waitForFunction(()=>document.querySelector('#weight-target').innerText.includes('0.3'));
        if (touch) {
            assert.match(await page.$eval('#set-weight',e=>e.textContent),/Accept/);
            await key('Enter');
            assert.ok(await page.$('#weigh[open]'));
        }
    }
    await capture('measured');
    if (touch) await page.tap('#set-weight');
    else await page.click('#set-weight');
    await page.waitForSelector('#weigh:not([open])');
    if (touch) await page.tap('#open-cart');
    if (!touch && !scale) {
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('120.00'));
        await page.keyboard.down('Alt');
        await key('y');
        await page.keyboard.up('Alt');
        await page.waitForSelector('#weigh[open]');
        await set(input,'0.305');
        await enabled();
        await capture('edit');
        await key('Enter');
    }
}
