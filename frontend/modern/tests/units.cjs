const assert = require('node:assert/strict');

const decimal=process.env.CHECK_DECIMAL_PACK;
exports.seed = async db => {
    if(decimal){
        await require('./barcode.cjs').seed(db,.3);
        await db.collection('items').updateOne({name:'Croissant'},{$set:{unit:'kg',
            selling_units:[{unit:'100 g',factor:.1,price:4,whole_units:true},{unit:'200 g',factor:.2,price:8,whole_units:true}]
        }});
        return;
    }
    await require('./barcode.cjs').seed(db,13);
    await db.collection('items').updateOne({name:'Croissant'},{$set:{unit:'piece',
        selling_units:[{unit:'Box',factor:6,price:215,whole_units:true},{unit:'Case',factor:24,price:null}]
    }});
};

exports.exercise = async ({page,db,classicScan:classic,mobileScan:touch,capture,key,errors,writes}) => {
    const shortage=Number(process.env.CHECK_PACK_STOCK);
    const language=process.env.POSNIC_TEST_UNIT_LANG;
    const pack=language?require('../../../languages/'+language+'.json'):{};
    const search = classic ? '#sales_new_item_name' : '#product-query';
    const options = classic ? '#selling-unit-buttons button' : '#unit-options button';
    const rows = classic ? '#sales_new_items_table .cart-qty' : '.lines [role=spinbutton]';
    async function activate(target){
        const el=typeof target==='string'?await page.$(target):target;
        if(touch)return el.tap();
        for(let i=0;i<50;i++){
            if(await el.evaluate(b=>b===document.activeElement))return key('Enter');
            await key('Tab');
        }
        assert.fail('Cannot reach '+target);
    }
    async function checkPicker(){
        if(!language)return;
        assert.equal(await page.$eval('#unit-title',e=>e.textContent),pack.lang_unit_title);
        assert.equal(await page.$eval('#cancel-unit',e=>e.textContent),pack.lang_cancel);
        assert.ok(await page.$eval('#unit-options button:disabled', (el,text)=>el.innerText.includes(text),pack.lang_about_unavailable));
        assert.ok(await page.$eval('#unit-picker',e=>e.scrollWidth<=e.clientWidth+1));
    }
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
                if(shortage)await activate(b);else await b.click();
                break;
            }
        }
        await page.waitForSelector(options,{visible:true});
        const buttons = await page.$$(options);
        assert.equal(buttons.length,3);
        if (!classic) assert.ok(await buttons[2].evaluate(b=>b.disabled));
        await checkPicker();
        await capture(expected?'choice-'+expected.join('-'):'cancel');
        if (index===null) await key('Escape');
        else if(shortage)await activate(buttons[index]);
        else await buttons[index].click();
        await page.waitForSelector(options,{hidden:true});
        await page.waitForFunction((rows,expected)=>JSON.stringify([...document.querySelectorAll(rows)].map(e=>Number(e.value||e.innerText)).sort())===JSON.stringify(expected||[]),{},rows,expected);
        console.log('Chosen',index,expected);
    }
    if(decimal){
        if(touch)await page.setViewport({width:320,height:768,hasTouch:true});
        const separate=decimal==='separate';
        const item=()=>db.collection('items').findOne({name:'Croissant'});
        for(const index of [1,2]){
            if(touch)await page.tap('.shelf [aria-label^="Croissant "]');
            else{
                await page.focus(search);
                await page.keyboard.type('5011397027414');
                await key('Enter');
            }
            await page.waitForSelector('#unit-picker[open]');
            await checkPicker();
            const option='#unit-options button:nth-child('+(index+1)+')';
            await capture('pack-'+index);
            assert.ok(await page.$eval(option,e=>!e.disabled));
            await activate(option);
            await page.waitForSelector('#unit-picker:not([open])');
            const due=separate?4*index:index===1?4:12;
            await page.waitForFunction(value=>document.querySelector('output').textContent.replace(/[^0-9.]/g,'')===value,{},due.toFixed(2));
            if(!separate && index===1)continue;
            if(touch)await page.tap('#open-cart');
            await capture('cart-'+index);
            if(touch)await page.tap('#review');else await key('F9');
            await page.waitForSelector('#cash[open] #confirm:enabled');
            const sent=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
            await activate('#confirm');
            const response=await sent;
            console.log('Decimal sale',index,response.status(),'balance',(await item()).available_quantity);
            if(response.status()!==200)console.log('Rejection',(await response.json()).data);
            assert.equal(response.status(),200);
            await page.waitForSelector('#classic:enabled',{visible:true});
        }
        const sales=await db.collection('sales').find().toArray();
        assert.equal(writes(),separate?2:1);
        assert.equal(sales.length,writes());
        assert.deepEqual(sales.map(s=>Number(s.sales_total)).sort((a,b)=>a-b),separate?[4,8]:[12]);
        assert.ok(sales.every(s=>s.payment_status==='Paid'));
        assert.deepEqual(sales.flatMap(s=>s.items.map(i=>i.unit_conversion.factor)).sort(),[.1,.2]);
        const logs=await db.collection('stocklogs').find().toArray();
        console.log('Stock history',logs.map(l=>[l.opening_balance,l.closing_balance]));
        assert.deepEqual(logs.map(l=>[l.opening_balance,l.closing_balance]),[[.3,.2],[.2,0]]);
        assert.equal((await item()).available_quantity,0);
        assert.deepEqual(errors,[]);
        await capture('ready');
        if(decimal==='return')await require('./pack-return.cjs')({
            page,db,sale:sales[0],activate,capture,touch,key,pack,errors
        });
        console.log('PASS 300 g exhausted exactly',decimal);
        return;
    }
    if (touch) {
        await page.setViewport({width:shortage?320:390,height:768,hasTouch:true});
        for (const [step,index] of [1,1,0].entries()) {
            await page.tap('.shelf [aria-label^="Croissant "]');
            await page.waitForSelector('#unit-picker[open]');
            await checkPicker();
            await capture('touch-'+step);
            await page.tap('#unit-options button:nth-child('+(index+1)+')');
            await page.waitForSelector('#unit-picker:not([open])');
            await page.waitForFunction(amount=>document.querySelector('#open-cart b').textContent.replace(/[^0-9.]/g,'')===amount,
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
        await page.waitForFunction(()=>document.querySelector('output').innerText.replace(/[^0-9.]/g,'')==='470.00');
    }
    if (!classic && !shortage) {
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
    if (shortage){
        const item=await db.collection('items').findOne({name:'Croissant'});
        const other=await page.evaluate(({id,count})=>new Promise(resolve=>{
            const key=crypto.randomUUID(),total=40*count;
            PosnicPro.post({url:'sales',idempotencyKey:key,data:JSON.stringify({
                idempotencyKey:key,dine_type:'',customer_id:'',customer_name:'Walk-In-Customer',
                items:[{item_id:id,item_name:'Croissant',item_quantity:count}],extra_discount:0,
                extra_discount_type:'price',sales_total:total,payment_mode:'Cash',multi_payment:{Cash:total}
            })},answer=>resolve(answer.type),xhr=>resolve(xhr.responseJSON?.message));
        }),{id:String(item._id),count:shortage});
        assert.equal(other,'success');
        const blocked=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        await activate(save);
        const response=await blocked;
        assert.equal(response.status(),400);
        assert.deepEqual((await response.json()).data.shortages,[{item_id:String(item._id),available:13-shortage}]);
        await page.waitForSelector('#cash:not([open])');
        const checkMessage=async count=>{
            const text=await page.$eval('#stock-notice',e=>e.textContent);
            console.log('Stock guidance',text);
            assert.ok(text.includes((pack.lang_modern_cart||'Cart')+' '+count+' piece'),text);
            assert.ok(text.includes((pack.lang_available||'Available')+' '+(13-shortage)+' piece'),text);
            assert.ok(await page.$eval('#stock-notice',e=>e.scrollWidth<=e.clientWidth+1));
        };
        await checkMessage(13);
        await capture('shortage');
        const reduce=async unit=>{
            const selected=await page.evaluate(()=>document.activeElement.getAttribute('aria-label'));
            console.log('Correction focus',selected);
            assert.ok(selected?.endsWith('Croissant · '+unit),selected);
            assert.equal(await page.$eval('#review',b=>b.disabled),true);
            if(touch)await page.tap('[aria-label="'+selected+'"]');else await key('Enter');
        };
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal(await page.$$eval(rows,els=>els.length),2);
        if(shortage===7){
            await reduce('Box');
            await page.waitForFunction(()=>document.querySelector('output').textContent.includes('255.00'));
            await checkMessage(7);
            await capture('remaining');
        }
        await reduce('piece');
        await page.waitForSelector('#review:enabled');
        const due=shortage===7?215:430;
        assert.equal(await page.$eval('output',e=>e.textContent.replace(/[^0-9.]/g,'')),due+'.00');
        assert.equal(await page.$eval('#stock-notice',e=>e.textContent),'');
        await capture('corrected');
        if(touch)await page.tap('#review');else await key('F9');
        await page.waitForSelector('#cash[open] #confirm:enabled');
        await activate(save);
        await page.waitForSelector('#classic:enabled',{visible:true});
        assert.equal(writes(),3);
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,2);
        const sale=sales.find(s=>Number(s.sales_total)===due);
        assert.equal(sale.payment_status,'Paid');
        assert.equal(sale.items.length,1);
        assert.equal(sale.items[0].item_unit,'Box');
        assert.equal(Number(sale.items[0].item_quantity),due/215);
        assert.equal(sale.items[0].unit_conversion.factor,6);
        assert.equal((await db.collection('items').findOne({_id:item._id})).available_quantity,0);
        const logs=await db.collection('stocklogs').find().toArray();
        assert.equal(logs.length,2);
        assert.equal(logs.reduce((sum,l)=>sum+Number(l.item_quantity),0),13);
        assert.deepEqual(errors,[]);
        await capture('ready');
        console.log('PASS mixed pack correction',shortage,'sold elsewhere, corrected total',due,'remaining stock 0');
        return;
    }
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
