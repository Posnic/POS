const assert = require('node:assert/strict');
const shared = '0000000000042', single = '5011397027414', soldOut = '5011397027415';
exports.seed = async (db, stock=2) => {
    for (const [name,barcode_id,barcodes,qty] of [
        ['Croissant',single,[shared,'A&B+1'],stock],
        ['Cinnamon Roll',soldOut,[shared],0],
        ['Danish Pastry',shared,[],10],
        ['Sourdough','1'+single,[],20]
    ]) await db.collection('items').updateOne({name},{$set:{barcode_id,barcodes,itemid:'B-'+name[0]+name[1],quantity:qty,available_quantity:qty}});
};
exports.exercise = async ({page,db,classicScan:classic,mobileScan,capture,key,errors,writes}) => {
    const search = classic ? '#sales_new_item_name' : '#product-query';
    const dialog = classic ? '#sharedBarcodePicker' : '#barcode-picker[open]';
    const options = classic ? '#sharedBarcodePicker .list-group button' : '#barcode-options button';
    const requests = [];
    page.on('request',r=>{
        const url = new URL(r.url());
        if (url.pathname.endsWith('/getOnlineItemsAjaxList') && url.searchParams.get('type')==='barcode')
            requests.push(url.searchParams.get('query'));
        if (url.pathname.endsWith('/getOnlineItemsAjaxList')) console.log('Lookup',url.searchParams.get('type'),url.searchParams.get('query'));
    });
    const enter = async (value,delay=0) => {
        assert.equal(await page.evaluate(s=>document.activeElement.matches(s),search),true,'Search must be ready for the next scan');
        await page.keyboard.type(value,{delay});
        if (!classic) assert.equal(await page.$eval(search,e=>e.value),value);
        await key('Enter');
    };
    const idle = () => page.waitForFunction(s=>document.activeElement.matches(s) &&
        !document.querySelector('[data-scanning]') && !document.querySelector('#sharedBarcodePicker'),{},search);
    const quantity = n => page.waitForFunction((classic,n) => classic ?
        Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===n :
        document.querySelector('output').textContent.endsWith((n*40)+'.00') &&
        !document.querySelector('[data-scanning]'),{},classic,n);
    const choice = async () => {
        await page.waitForSelector(options,{visible:true});
        const names = await page.$$eval(options,els=>els.map(e=>e.textContent));
        assert.equal(names.length,3);
        for (const name of ['Croissant','Cinnamon Roll','Danish Pastry']) assert.ok(names.some(n=>n.includes(name)),name);
    };
    await page.focus(search);
    await enter(shared,65);
    await choice();
    await capture('shared');
    if (!classic) {
        assert.match(await page.$eval('#barcode-options button:disabled',b=>b.innerText),/Cinnamon Roll/);
        await page.setViewport({width:390,height:768,hasTouch:false});
        assert.ok(await page.$eval(dialog,d=>d.scrollWidth<=d.clientWidth+1));
        await capture('narrow');
        await key('F1');
        assert.equal(await page.$eval('.sale-keytip',e=>e.innerText),'Esc');
        await key('Escape');
        assert.ok(await page.$(dialog));
    }
    await key('Escape');
    await idle();
    assert.equal(await page.$(classic?'#sales_new_items_table .cart-qty':'.lines > div'),null);
    if (!classic) {
        await page.setViewport({width:1024,height:768,hasTouch:false});
        for (const [value,message] of [['9999999999999','No matching barcode'],[soldOut,'Not enough stock']]) {
            await enter(value);
            await idle();
            assert.ok((await page.$eval('#scan-notice',e=>e.innerText)).includes(message));
            assert.equal(await page.$('.lines > div'),null);
            await capture(value===soldOut?'sold-out':'unknown');
        }
        await page.click('#barcode-mode');
        await page.type(search,'A&B+1');
        await page.click('#lookup-code');
        await idle();
        await quantity(1);
        await page.click('#barcode-mode');
        await page.click('[aria-label="Decrease Croissant"]');
        assert.equal(await page.$('.lines > div'),null);
    }
    await enter(shared);
    await choice();
    const buttons = await page.$$(options);
    for (const b of buttons) {
        if (await b.evaluate(el=>el.textContent.includes('Croissant'))) {
            await b.click();
            break;
        }
    }
    await quantity(1);
    if (classic) console.log('Classic after choice',await page.evaluate(async()=>({
        active:document.activeElement.id,tag:document.activeElement.tagName,
        picker:document.querySelector('#sharedBarcodePicker')?.className,
        auto:(await db.saleAutoFocus.get('1'))?.addSale, mobile:!!window.__mobileSafeMode
    })));
    if (mobileScan) {
        assert.ok(await page.evaluate(()=>window.__mobileSafeMode));
        console.log('Mobile safe mode - use F2 to resume scanning');
        await key('F2');
    }
    await idle();
    if (classic && !mobileScan) {
        // Let the slow prefix settle into autocomplete, then finish before the next idle timeout.
        const prefix = single.slice(0,-2);
        await page.keyboard.type(prefix,{delay:65});
        await page.waitForFunction((s,p)=>document.querySelector(s).value===p,{},search,prefix);
        await capture('paused');
        await enter(single.slice(-2));
        assert.equal(await page.$eval(search,e=>e.value),'');
    } else await enter(single);
    await quantity(2);
    if (!classic) {
        await idle();
        await enter(single);
        await idle();
        assert.match(await page.$eval('#scan-notice',e=>e.innerText),/Not enough stock/);
        await page.click('[aria-label="Increase Croissant"]');
        assert.match(await page.$eval('#stock-notice',e=>e.innerText),/Not enough stock/);
        await quantity(2);
        await capture('limit');
        await page.click('[aria-label="Decrease Croissant"]');
        await page.click('[aria-label="Decrease Croissant"]');
        await enter(single);
        await enter(single);
        await quantity(2);
    }
    assert.equal(writes(),0);
    assert.deepEqual(requests, classic ? [shared,shared,single] :
        [shared,'9999999999999',soldOut,'A&B+1',shared,single,single,single,single]);
    await capture('cart');
    await key('F9');
    const save = classic?'#save_btn':'#confirm';
    await page.waitForFunction(s=>{
        const b=document.querySelector(s);
        if (!b || b.disabled) return false;
        const r=b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    },{},save);
    await capture('payment');
    await page.click(save);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),1);
    const sales = await db.collection('sales').find().toArray();
    const logs = await db.collection('stocklogs').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(logs.length,1);
    const [sale] = sales;
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),80);
    if (Object.keys(sale.multi_payment||{}).length) assert.deepEqual(sale.multi_payment,{Cash:80});
    else assert.equal(sale.payment_mode,'Cash');
    assert.equal(sale.items.length,1);
    const item = await db.collection('items').findOne({name:'Croissant'});
    assert.equal(String(sale.items[0].item_id),String(item._id));
    assert.equal(String(logs[0].view_item_id),String(item._id));
    assert.equal(Number(logs[0].opening_balance),2);
    assert.equal(Number(logs[0].closing_balance),0);
    assert.equal(item.available_quantity,0);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',classic?'Classic':'Modern',requests.length,'barcode requests, one paid cash sale of 80, one movement 2 to 0');
};
