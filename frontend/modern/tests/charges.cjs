const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    if (mode==='--charge-off') return;
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const tax=await db.collection('grouptax').insertOne({branch_id,license,name:'VAT',rate:10,status:'active'});
    if (mode==='--charge-foreign') {
        const {ObjectId}=require('../../../api/node_modules/mongodb');
        await db.collection('grouptax').updateOne({_id:tax.insertedId},{$set:{branch_id:new ObjectId()}});
    }
    const enabled=mode!=='--charge-net';
    await db.collection('branches').updateOne({},{$set:{
        custom_charges_enable:true,module_tax_enable:enabled,tax_checkbox:enabled,default_tax:tax.insertedId
    }});
};

exports.exercise = async ({page,db,chargeCase,classicScan:classic,mobileScan:touch,key,capture,errors,writes})=>{
    const search=classic?'#sales_new_item_name':'#product-query';
    const total=value=>page.waitForFunction(v=>document.querySelector('output').textContent.endsWith(v),{},value);
    const net=chargeCase==='--charge-net' || chargeCase==='--charge-foreign';
    const stale=chargeCase==='--charge-stale';
    const lost=chargeCase==='--charge-lost';
    await page.focus(search);
    await page.keyboard.type('5011397027414',{delay:classic?65:0});
    await key('Enter');
    if (classic) {
        await page.waitForSelector('#sales_new_items_table .cart-qty',{visible:true});
        await page.waitForSelector('#sale_add_charge',{visible:true});
        for (const [name,amount] of [['Parcel','5'],['Delivery','10']]) {
            await page.click('#sale_add_charge');
            await page.type('#sale_charge_entry .sc-name',name);
            await page.type('#sale_charge_entry .sc-amt',amount);
            await key('Enter');
            await page.waitForSelector('.sale-charge-row');
        }
        await capture('net');
        await page.waitForSelector('.sale-charge-tax',{visible:true});
        await (await page.$$('.sale-charge-tax'))[1].click();
    } else {
        await total('40.00');
        if (chargeCase==='--charge-off') {
            assert.equal(await page.$('#charges'),null);
            await capture('off');
            assert.equal(writes(),0);
            console.log('PASS charge feature unset, no control or sale');
            return;
        }
        if (touch) {
            await page.setViewport({width:390,height:768,hasTouch:true});
            await page.tap('#open-cart');
        }
        const activate=async selector=>{
            if (touch) return page.tap(selector);
            for (let i=0;i<50;i++) {
                if (await page.evaluate(s=>document.activeElement.matches(s),selector)) return key('Enter');
                await key('Tab');
            }
            assert.fail('Cannot reach '+selector);
        };
        const open=async()=>{
            await activate('#charges');
            await page.waitForSelector('#sale-charges[open]');
            await page.waitForSelector('#sale-charges .primary:enabled');
            assert.equal(await page.evaluate(()=>document.activeElement.id),'charge-name');
        };
        const add=async(name,amount,taxed=false)=>{
            await page.type('#charge-name',name);
            await page.type('#charge-amount',amount);
            if (taxed) await page.click('.charge-tax input');
            await activate('#charge-add');
        };
        const priced=value=>page.waitForFunction(v=>document.querySelector('#charge-result').textContent.includes(v)
            && !document.querySelector('#sale-charges .primary').disabled,{},value);
        await open();
        assert.equal(await page.$eval('.charge-tax',el=>el.hidden),net);
        await add('Parcel','0');
        await page.waitForSelector('#charge-amount[aria-invalid=true]');
        await capture('invalid');
        await key('Escape');
        await total('40.00');
        await open();
        await add('Packing','5');
        if (chargeCase==='--charge-fixed') {
            await page.waitForSelector('#charge-retry',{visible:true});
            assert.equal(await page.$eval('#sale-charges .primary',b=>b.disabled),true);
            await capture('retry');
            await activate('#charge-retry');
        }
        await priced('45.00');
        await activate('#sale-charges li button:last-child');
        await priced('40.00');
        await add('Parcel','4');
        await priced('44.00');
        await activate('#sale-charges li button:first-child');
        await page.click('#charge-amount',{count:3});
        await page.keyboard.type('5');
        await activate('#charge-add');
        await priced('45.00');
        await add('Delivery','10',!net);
        await priced(net?'55.00':'56.00');
        await capture('edit');
        await activate('#sale-charges .primary');
        await total(net?'55.00':'56.00');
        assert.equal(writes(),0);
    }
    await capture('cart');
    if (touch) await page.tap('#review');
    else await key('F9');
    // Classic resizes the payment panel while loading the receipt.
    if (classic) await page.waitForFunction(()=>{
        const save=document.querySelector('#save_btn');
        return save && !window.jQuery(':animated').length &&
            !document.body.innerText.includes('Loading print preview') &&
            !document.getAnimations().some(a=>a.effect?.target?.contains(save) && a.playState==='running');
    });
    const save=classic?'#save_btn':'#confirm';
    await page.waitForFunction(s=>{
        const b=document.querySelector(s);
        if (!b || b.disabled) return false;
        const r=b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    },{},save);
    if (stale) {
        await db.collection('grouptax').updateOne({name:'VAT'},{$set:{rate:20}});
        await page.click(save);
        await total('57.00');
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('changed'));
        assert.equal(writes(),0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        await capture('changed');
        await page.click('#charges');
        await page.waitForSelector('#sale-charges .primary:enabled');
        assert.match(await page.$eval('.charge-tax',el=>el.innerText),/20%/);
        await capture('new-rate');
        await key('Escape');
        await key('F9');
        await page.waitForSelector('#cash[open]');
    }
    if (!classic) assert.match(await page.$eval('#cash dl',el=>el.textContent),/Parcel.*Delivery/);
    await capture('payment');
    if (touch) await page.tap(save);
    else await page.click(save);
    if (lost) {
        await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
        assert.equal(await db.collection('sales').countDocuments(),1);
        await db.collection('grouptax').updateOne({name:'VAT'},{$set:{rate:20}});
        await capture('interrupted');
        await page.click(save);
    }
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),lost?2:1);
    const sales=await db.collection('sales').find().toArray();
    const logs=await db.collection('stocklogs').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(logs.length,1);
    const [sale]=sales;
    const due=net?55:stale?57:56;
    console.log('Sale',sale.sales_total,sale.tax,sale.charges);
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),due);
    assert.equal(Number(sale.tax),net?0:stale?2:1);
    assert.deepEqual(sale.charges.map(c=>[c.name,c.amount,c.taxed,c.tax_amount,c.tax_name]),[
        ['Parcel',5,false,0,''],['Delivery',10,!net,net?0:stale?2:1,net?'':'VAT']
    ]);
    if (!classic) assert.deepEqual(sale.multi_payment,{Cash:due});
    assert.equal(Number(logs[0].closing_balance),9);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',chargeCase,'one paid sale '+due+', two charges, stock 10 to 9');
};
