const assert = require('node:assert/strict');
const {ObjectId} = require('../../../api/node_modules/mongodb');

const language=process.env.POSNIC_TEST_VARIANT_LANG;
const pack=language?require('../../../languages/'+language+'.json'):{};
const extra=language?20:0;
exports.seed = async db=>{
    const items=db.collection('items');
    const { _id, ...base }=await items.findOne({name:'Croissant'});
    const family=new ObjectId();
    await items.updateMany({},{$set:{itemid:'Z99'}});
    const products=Array.from({length:48},(_,i)=>({...base,name:'Sample '+i,item_name:'Sample '+i,itemid:String(i+1)}));
    for (const [i,value] of ['Blue / Small','Blue / Large','Green / Large','Green / Small','Red / Small'].entries()) {
        const name='T-shirt / '+value;
        products.push({...base,image:'/static/images/demo/textile-casual-t-shirt.webp',name,item_name:name,itemid:String(49+i),variant_group_id:family,
            variant_parent_name:'T-shirt',variant_axis:'Colour / Size',variant_value:value,
            barcode_id:'555000000000'+i,price:60+i*10,selling_price:60+i*10,
            quantity:i===3?0:3,available_quantity:i===3?0:3,
            ...(i===4?{branch_access:[{branch_id:new ObjectId()}]}:{})});
    }
    for(let i=0;i<extra;i++){
        const label=(language==='ar'?'أزرق داكن':'அடர் நீலம்')+' '+(i+1);
        const value=label+' / '+'Large'.repeat(12);
        const name='T-shirt / '+value;
        products.push({...base,name,item_name:name,itemid:String(60+i),variant_group_id:family,
            variant_parent_name:'T-shirt',variant_axis:'Colour / Size',variant_value:value,
            barcode_id:'55500000001'+String(i).padStart(2,'0'),price:70,selling_price:70,
            quantity:6,available_quantity:6});
    }
    await items.insertMany(products);
};
exports.exercise = async ({page,db,classicScan:classic,mobileScan:touch,capture,key,errors,writes})=>{
    const next=classic?'#items_view_hide .sale-tile-pages button:last-child':'#next-products';
    const tile=classic?'#items_view_hide [data-variant-group]':'.shelf [data-family]';
    const pop=classic?'#variant_pop':'#variants[open]';
    const axis=pop+(classic?' .vp-axis':' .variant-axis button');
    const leaves=pop+(classic?' .vp-row':' .variant-choices button');
    const activate=async target=>{
        const el=typeof target==='string'?await page.$(target):target;
        if(touch) return el.tap();
        for(let n=0;n<80;n++){
            if(await el.evaluate(b=>document.activeElement===b))return key('Enter');
            await key('Tab');
        }
        assert.fail('Could not reach '+await el.evaluate(b=>b.textContent));
    };
    if (touch) await page.setViewport({width:language?320:390,height:768,hasTouch:true});
    await page.waitForSelector(next,{visible:true});
    assert.equal(await page.$(tile),null);
    await capture('first');
    if (touch) await page.tap(next);
    else if (classic) await page.click(next);
    else {
        await activate(next);
        await page.waitForFunction(message=>document.querySelector('#scan-notice').textContent.includes(message),{},
            pack.lang_could_not_load_try_again||'Could not load - try again.');
        assert.equal(await page.$(tile),null);
        assert.equal((await page.$$('.shelf button')).length,48);
        assert.ok(await page.$eval(next,b=>document.activeElement===b));
        await capture('retry');
        await key('Enter');
    }
    await page.waitForSelector(tile,{visible:true});
    assert.equal((await page.$$(tile)).length,1);
    if (!classic) {
        const badge=await page.$eval(tile,b=>b.querySelector('span').textContent);
        assert.ok(badge.includes(pack.lang_options||'Options'),badge);
        assert.equal(Number(badge.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).match(/\d+/)?.[0]),4+extra);
        assert.ok(await page.$eval(tile,b=>b.scrollHeight<=b.clientHeight+1));
        await activate('#previous-products');
        await page.waitForSelector(tile,{hidden:true});
        await activate(next);
        await page.waitForSelector(tile,{visible:true});
        assert.ok(await page.evaluate(()=>document.activeElement.matches('[data-family]')));
    }
    await capture('family');
    if (touch) await page.tap(tile);
    else {
        await page.focus(tile);
        await key('Enter');
    }
    await page.waitForSelector(pop,{visible:true});
    await capture('options');
    assert.equal((await page.$$(axis)).length,2+extra);
    if(language){
        assert.equal(await page.$eval('#close-family',e=>e.textContent),pack.lang_close);
        assert.equal(await page.$eval('#previous-products',e=>e.textContent),pack.lang_previous);
        const last=(await page.$$(axis)).at(-1);
        await activate(last);
        assert.ok(await page.$eval(pop,e=>e.scrollWidth<=e.clientWidth+1 &&
            e.getBoundingClientRect().right<=innerWidth-7 && e.getBoundingClientRect().left>=7));
        assert.ok(await page.$eval(leaves,e=>e.textContent.includes('Large'.repeat(12))));
        await capture('sparse');
    }
    assert.doesNotMatch(await page.$eval(pop,e=>e.innerText),/Red/);
    if(touch)await page.tap('#close-family');
    else await key('Escape');
    await page.waitForSelector(pop,{hidden:true});
    assert.equal(writes(),0);
    if(language)assert.ok(await page.$eval(tile,b=>document.activeElement===b));
    if (touch) await page.tap(tile);
    else if(language) await activate(tile);
    else await page.hover(tile);
    await page.waitForSelector(pop,{visible:true});
    const find=async (selector,name)=>{
        for (const b of await page.$$(selector)) if (await b.evaluate((e,n)=>e.textContent.includes(n),name)) return b;
        assert.fail(name+' not found');
    };
    const green=await find(axis,'Green');
    if (language || touch) await activate(green);
    else await green.click();
    await capture('green');
    if (!classic) assert.ok(await (await find(leaves,'Small')).evaluate(e=>e.disabled));
    if(language){
        assert.ok(await (await find(leaves,'Large')).evaluate(b=>b.querySelector('bdi')?.textContent==='51'));
        assert.ok(await (await find(leaves,'Small')).evaluate((b,text)=>b.textContent.includes(text),pack.lang_about_unavailable));
        assert.ok(await (await find(leaves,'Large')).evaluate((b,text)=>b.textContent.includes(text),pack.lang_available));
    }
    const large=await find(leaves,'Large');
    if (language && !touch) assert.ok(await large.evaluate(b=>document.activeElement===b));
    if (language || touch) await activate(large);
    else await large.click();
    await page.waitForSelector(pop,{hidden:true});
    if (classic) await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    else {
        await page.waitForFunction(()=>document.querySelector('output').textContent.replace(/[^0-9.]/g,'')==='80.00');
        if (touch) await page.tap('#open-cart');
        assert.equal(await page.$eval('.lines b',e=>e.innerText),'T-shirt / Green / Large');
    }
    assert.equal(writes(),0);
    await capture('cart');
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
    if(process.env.CHECK_VARIANT_STOCK){
        const item=await db.collection('items').findOne({name:'T-shirt / Green / Large'});
        const competitor=await page.evaluate(({id,name})=>new Promise(resolve=>{
            const key=crypto.randomUUID();
            PosnicPro.post({url:'sales',idempotencyKey:key,data:JSON.stringify({
                idempotencyKey:key,dine_type:'',customer_id:'',customer_name:'Walk-In-Customer',
                items:[{item_id:id,item_name:name,item_quantity:3}],extra_discount:0,
                extra_discount_type:'price',sales_total:240,payment_mode:'Cash',multi_payment:{Cash:240}
            })},answer=>resolve(answer.type),xhr=>resolve(xhr.responseJSON?.message));
        }),{id:String(item._id),name:item.name});
        assert.equal(competitor,'success');
        const blocked=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
        await activate(save);
        const response=await blocked;
        assert.equal(response.status(),400);
        const refusal=await response.json();
        await page.waitForFunction(()=>!document.querySelector('#cash').open ||
            document.querySelector('#cash [role=alert]').textContent);
        await capture('shortage');
        console.log('Stock refusal',JSON.stringify(refusal.data),'cart locked',await page.$eval('#cash',d=>d.hasAttribute('data-retrying')));
        assert.equal(refusal.data.code,'stock_shortage');
        assert.equal(refusal.data.submission_outcome,'attempt_refused');
        assert.deepEqual(refusal.data.shortages,[{item_id:String(item._id),available:0}]);
        const savedState=await page.evaluate(id=>Object.keys(localStorage)
            .filter(k=>k.startsWith('posnic.order-journal.v1:') && k.endsWith(':'+id))
            .map(k=>JSON.parse(localStorage.getItem(k)).state),refusal.data.request_id);
        assert.deepEqual(savedState,['rejected']);
        assert.equal(refusal.data.request_id,JSON.parse(response.request().postData()).idempotencyKey);
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({_id:item._id})).available_quantity,0);
        assert.equal(await page.$eval('.lines b',b=>b.textContent),item.name);
        assert.ok(await page.$eval('#review',b=>b.disabled));
        assert.ok(await page.$eval('#stock-notice',el=>el.innerText.includes('Green / Large')));
        const reduce='.lines > div > button:first-of-type';
        assert.ok(await page.$eval(reduce,b=>document.activeElement===b));
        await activate(reduce);
        if(touch)await page.tap('#back-products');
        await activate(tile);
        await page.waitForSelector(pop,{visible:true});
        await activate(await find(axis,'Green'));
        assert.ok(await (await find(leaves,'Large')).evaluate(e=>e.disabled));
        await capture('sold-out');
        await activate(await find(axis,'Blue'));
        await activate(await find(leaves,'Large'));
        if(touch)await page.tap('#open-cart');
        await page.waitForSelector('#review:enabled');
        if(touch)await page.tap('#review');else await key('F9');
        await page.waitForSelector('#cash[open] #confirm:enabled');
        await activate(save);
        await page.waitForSelector('#classic:enabled',{visible:true});
        assert.equal(writes(),3);
        const sales=await db.collection('sales').find().toArray();
        assert.deepEqual(sales.map(s=>Number(s.sales_total)).sort((a,b)=>a-b),[70,240]);
        assert.ok(sales.every(s=>s.payment_status==='Paid' && !('modern_stock_review' in s)));
        assert.equal((await db.collection('items').findOne({_id:item._id})).available_quantity,0);
        assert.equal(await db.collection('stocklogs').countDocuments(),2);
        assert.equal((await db.collection('items').findOne({name:'T-shirt / Blue / Large'})).available_quantity,2);
        assert.deepEqual(errors,[]);
        await capture('recovered');
        console.log('PASS competing 240, rejected 80, replacement 70. Two sales and two stock changes.');
        return;
    }
    if (language || touch) await activate(save);
    else await page.click(save);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    assert.equal(writes(),1);
    const sales=await db.collection('sales').find().toArray();
    const logs=await db.collection('stocklogs').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(logs.length,1);
    const [sale]=sales;
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),80);
    if (Object.keys(sale.multi_payment||{}).length) assert.deepEqual(sale.multi_payment,{Cash:80});
    else assert.equal(sale.payment_mode,'Cash');
    const item=await db.collection('items').findOne({name:'T-shirt / Green / Large'});
    assert.equal(sale.items.length,1);
    assert.equal(String(sale.items[0].item_id),String(item._id));
    assert.equal(String(logs[0].view_item_id),String(item._id));
    assert.equal(item.available_quantity,2);
    assert.equal(Number(logs[0].opening_balance),3);
    assert.equal(Number(logs[0].closing_balance),2);
    assert.equal(await db.collection('items').countDocuments({variant_group_id:item.variant_group_id,available_quantity:3}),3);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',classic?'Classic':'Modern','page two, Green / Large, one paid 80 cash sale, one movement 3 to 2');
};
