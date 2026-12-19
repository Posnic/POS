const assert = require('node:assert/strict');

exports.seed = async db => {
    await require('./barcode.cjs').seed(db,13);
    await db.collection('items').updateOne({name:'Croissant'},{$set:{unit:'piece',
        selling_units:[{unit:'Box',factor:6,price:215,whole_units:true},{unit:'Case',factor:24,price:null}]
    }});
};

exports.exercise = async ({page,db,classicScan:classic,mobileScan:touch,capture,key,errors,writes}) => {
    const search = classic ? '#sales_new_item_name' : '#product-query';
    const options = classic ? '#selling-unit-buttons button' : '#unit-options button';
    const rows = classic ? '#sales_new_items_table .cart-qty' : '.lines [role=spinbutton]';
    async function choose(index,expected,shared=false) {
        const value=shared?'0000000000042':'5011397027414';
        if (classic || index===null) await page.focus(search);
        else await page.waitForFunction(()=>!document.querySelector('[data-scanning]') && document.activeElement.id==='product-query');
        await page.keyboard.type(value,{delay:classic ? 65 : 0});
        if (!classic) assert.equal(await page.$eval(search,e=>e.value),value);
        await key('Enter');
        if (shared) {
            const products = classic ? '#sharedBarcodePicker .list-group button' : '#barcode-options button';
            await page.waitForSelector(products,{visible:true});
            for (const b of await page.$$(products)) if (await b.evaluate(e=>e.innerText.includes('Croissant'))) {
                await b.click();
                break;
            }
        }
        await page.waitForSelector(options,{visible:true});
        const buttons = await page.$$(options);
        assert.equal(buttons.length,3);
        if (!classic) assert.ok(await buttons[2].evaluate(b=>b.disabled));
        await capture(expected?'choice-'+expected.join('-'):'cancel');
        if (index===null) await key('Escape');
        else await buttons[index].click();
        await page.waitForSelector(options,{hidden:true});
        await page.waitForFunction((rows,expected)=>JSON.stringify([...document.querySelectorAll(rows)].map(e=>Number(e.value||e.innerText)).sort())===JSON.stringify(expected||[]),{},rows,expected);
        console.log('Chosen',index,expected);
    }
    if (touch) {
        await page.setViewport({width:390,height:768,hasTouch:true});
        for (const [step,index] of [1,1,0].entries()) {
            await page.tap('.shelf [aria-label^="Croissant "]');
            await page.waitForSelector('#unit-picker[open]');
            await capture('touch-'+step);
            await page.tap('#unit-options button:nth-child('+(index+1)+')');
            await page.waitForSelector('#unit-picker:not([open])');
            await page.waitForFunction(amount=>document.querySelector('#open-cart b').textContent.endsWith(amount),
                {},['215.00','430.00','470.00'][step]);
        }
        await page.tap('#open-cart');
    } else {
        await choose(null,null);
        await choose(1,[1],true);
        await choose(1,[2]);
        await choose(0,[1,2]);
    }
    assert.equal(writes(),0);
    if (!classic) {
        await page.waitForFunction(()=>document.querySelector('output').innerText.endsWith('470.00'));
        await page.click('[aria-label="Increase Croissant · Box"]');
        assert.match(await page.$eval('#stock-notice',e=>e.innerText),/Not enough stock/);
    }
    await capture('cart');
    if (touch) await page.tap('#review');
    else await key('F9');
    const save = classic?'#save_btn':'#confirm';
    await page.waitForFunction(s=>{
        const b=document.querySelector(s);
        if (!b || b.disabled) return false;
        const r=b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    },{},save);
    await capture('review');
    if (touch) {
        await page.tap(save);
        await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
        assert.equal(await db.collection('sales').countDocuments(),1);
        await capture('interrupted');
        await page.tap(save);
    } else await page.click(save);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),touch ? 2 : 1);
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    const logs=await db.collection('stocklogs').find().toArray();
    console.log('Lines',sale.items.map(i=>[i.item_unit,i.item_quantity,i.item_price]),'movements',logs.map(l=>[l.opening_balance,l.closing_balance]));
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),470);
    if (Object.keys(sale.multi_payment||{}).length) assert.deepEqual(sale.multi_payment,{Cash:470});
    else assert.equal(sale.payment_mode,'Cash');
    const item=await db.collection('items').findOne({name:'Croissant'});
    assert.equal(sale.items.length,2);
    assert.ok(sale.items.every(i=>i.line_id && String(i.item_id)===String(item._id)));
    assert.notEqual(sale.items[0].line_id,sale.items[1].line_id);
    for (const [unit,qty,price,factor] of [['Box',2,215,6],['piece',1,40,1]]) {
        const line=sale.items.find(i=>i.item_unit===unit);
        assert.deepEqual([Number(line.item_quantity),Number(line.item_price),line.unit_conversion.factor],[qty,price,factor]);
    }
    assert.equal(item.available_quantity,0);
    assert.ok(logs.every(l=>String(l.view_item_id)===String(item._id)));
    assert.equal(logs.reduce((sum,l)=>sum+Number(l.item_quantity),0),13);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',classic?'Classic':'Modern','two boxes and a single, one paid 470 cash sale, stock 13 to 0');
};
