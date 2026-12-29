'use strict';
const assert = require('node:assert/strict');

exports.exercise=async(page,{db,capture,productName='Croissant'},session)=>{
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const scope={branch_id:branch._id,license:branch.license};
    const items=db.collection('items'),quotes=db.collection('quotes'),sales=db.collection('sales');
    const product=await items.findOne({...scope,item_name:productName});
    assert.equal(product.selling_price,40);
    await page.waitForSelector('#product-query:focus',{timeout:15000});
    const issued=await page.evaluate(data=>new Promise((resolve,reject)=>window.PosnicPro.post({
        url:'quotes',data:JSON.stringify(data)
    },body=>resolve(body.data),xhr=>reject(Error('create quote '+xhr.status)))),{
        valid_until:'2099-06-30',customer_name:'',
        items:[{item_name:product.item_name,item_id:String(product._id),qty:2,unit_price:40,
            discount:{type:'percent',value:10}}],total:72
    });
    const number=issued.quote_id;
    const ref={...scope,quote_id:number};
    const doc=await quotes.findOne(ref);
    const id=doc._id;
    assert.equal(String(id),issued.id);
    assert.equal(doc.total,72);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:7000});
    const press=key=>page.keyboard.press(key);
    const snap=capture || (name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
    page.on('response',r=>{if(r.status()>=400)console.log('STATE request',new URL(r.url()).pathname,r.status());});
    await wait('#product-query:focus');
    const preview=fromQuotation=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-preview',data:JSON.stringify(data),quietStatuses:[403,409,422]
    },body=>resolve({status:200,body}),xhr=>resolve({status:xhr.status}))),{fromQuotation,register_id:session.registerId});
    const detail=()=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.get({
        url:'sales/keyboard-preview',data
    },resolve)),{kind:'quotes',register_id:session.registerId,id:String(id),expectedUser:session.user,expectedBranch:session.branch});
    const source=async()=>({id:String(id),revision:(await detail()).saleRevision});
    if(!session.quoteAccess.buyers){
        assert.equal((await source()).revision,undefined);
        assert.equal((await preview({id:String(id),revision:'unavailable'})).status,403);
        console.log('STATE customer-restricted quote conversion unavailable');
        return;
    }
    const reason='Damaged box · 箱';
    await quotes.updateOne(ref,{$set:{counter_discount_note:reason}});
    const original=await source();
    assert.ok(original.revision);
    const priced=await preview(original);
    assert.equal(priced.status,200);
    const attempt=async draft=>page.evaluate(payload=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales',data:JSON.stringify(payload),quietStatuses:[400,403,409,422]
    },()=>resolve(200),xhr=>resolve(xhr.status))),{...draft,register_id:session.registerId,
        idempotencyKey:require('node:crypto').randomUUID(),payment_mode:'Cash',
        sales_total:72,cash_received:72,multi_payment:{Cash:72}});
    assert.equal(priced.body.saleDraft.discount_description,reason);
    assert.equal(await attempt({...priced.body.saleDraft,discount_description:'Changed'}),400);
    assert.equal(await attempt({...priced.body.saleDraft,discount_description:undefined}),400);
    assert.equal(await attempt({...priced.body.saleDraft,quote_decision:'changed'}),400);
    // A counted quote must not silently become two kilograms at checkout.
    const itemKey={...scope,_id:product._id};
    await items.updateOne(itemKey,{$set:{unit:'kg',item_weight_machine_based:true}});
    const changed=await preview(original);
    console.log('STATE changed measure preview',changed.status);
    const rejected=await attempt(priced.body.saleDraft);
    console.log('STATE changed measure settlement',rejected);
    assert.equal(changed.status,409);
    assert.equal(rejected,400);
    assert.equal(await sales.countDocuments({...scope,source_quote_id:id}),0);
    assert.equal((await items.findOne(itemKey)).available_quantity,product.available_quantity);
    assert.equal((await quotes.findOne(ref)).sale_pending,undefined);
    await items.updateOne(itemKey,{$set:{unit:'Tray',item_weight_machine_based:false}});
    assert.equal(await attempt(priced.body.saleDraft),400);
    assert.equal((await items.findOne(itemKey)).available_quantity,product.available_quantity);
    assert.equal(await sales.countDocuments({...scope,source_quote_id:id}),0);
    assert.equal((await quotes.findOne(ref)).sale_pending,undefined);
    console.log('STATE changed counted unit refused after review');
    const restore={};
    for(const field of ['unit','item_weight_machine_based']){
        const op=Object.hasOwn(product,field)?'$set':'$unset';
        (restore[op]??={})[field]=product[field]??(op==='$unset'?1:null);
    }
    await items.updateOne(itemKey,restore);
    await quotes.updateOne(ref,{$set:{valid_until:new Date('2020-06-30T00:00:00Z')}});
    assert.equal((await preview(original)).status,409);
    assert.equal(await attempt(priced.body.saleDraft),400);
    const expired=await preview(await source());
    assert.equal(expired.status,200);
    assert.equal(expired.body.saleDraft.quote_price_honoured,false);
    assert.equal(expired.body.header.salesTotalForDoc,80);
    assert.equal(expired.body.saleDraft.discount_description,undefined);
    await quotes.updateOne(ref,{$set:{valid_until:doc.valid_until,total:73}});
    assert.equal((await preview(await source())).status,409);
    await quotes.updateOne(ref,{$set:{total:72,updated_date:new Date()}});
    assert.equal(await sales.countDocuments({...scope,source_quote_id:id}),0);
    console.log('STATE stale review and mismatched total refused, expired quote repriced to 80');
    if(branch.sales_team_enable){
        await page.click('.seller-trigger');
        await wait('.seller-options [role=option]');
        await press('Enter');await wait('.seller-trigger.assigned');
    }
    await page.focus('#product-query');
    await page.keyboard.down('Alt');await press('a');await page.keyboard.up('Alt');
    await wait('#saved-quotes');await page.click('#saved-quotes');
    await wait('#quote-browser .qb-rows button');
    await page.focus('#quote-query');await page.keyboard.sendCharacter(number);
    await page.waitForFunction(n=>document.querySelector('#quote-browser .qb-rows')?.innerText.includes(n)
        && document.querySelectorAll('#quote-browser .qb-rows button').length===1,{timeout:8000},number);
    await press('ArrowDown');await wait('#quote-browser .qb-rows button:focus');await press('Enter');
    try{
        await wait('#quote-to-sale');
        await snap('quote-ready');
        await page.focus('#quote-to-sale');await press('Enter');
        for(const [unit,back] of [['kg','Enter'],['Tray','Escape']]){
            if(unit==='Tray')await press('Enter');
            await wait('#cash-given:focus');
            assert.ok(await page.$eval('#cash', (el,unit)=>el.innerText.includes('Croissant · '+unit),product.unit));
            await items.updateOne(itemKey,{$set:{unit,item_weight_machine_based:unit==='kg'}});
            await press('Enter');await wait('#confirm:focus:enabled');await press('Enter');
            await wait('#cash [role=alert]:not(:empty)');
            assert.match(await page.$eval('#cash [role=alert]',el=>el.innerText),/No payment or stock change/);
            await wait('#cancel:focus');
            await snap('quote-measure-'+unit);
            assert.equal((await items.findOne(itemKey)).available_quantity,product.available_quantity);
            assert.equal((await quotes.findOne(ref)).sale_pending,undefined);
            assert.equal(await sales.countDocuments({...scope,source_quote_id:id}),0);
            await items.updateOne(itemKey,restore);
            await press(back);await wait('#quote-to-sale:focus');
            assert.equal(await sales.countDocuments({...scope,source_quote_id:id}),0);
        }
        await press('Enter');await wait('#cash-given:focus');await snap('quote-tender');
        assert.equal(await page.$eval('#quote-browser',el=>getComputedStyle(el).opacity),'0');
        await press('Enter');await wait('#confirm:focus:enabled');await press('Enter');
        await wait('#product-query:focus');
    }catch(error){
        await snap('quote-problem');
        console.log('STATE visible',await page.evaluate(()=>document.body.innerText.slice(-600)));
        throw error;
    }
    const bills=await sales.find({...scope,source_quote_id:id}).toArray();
    assert.equal(bills.length,1);
    assert.equal(bills[0].sales_total,72);
    assert.equal(bills[0].quote_price_honoured,true);
    assert.equal(bills[0].discount_description,reason);
    assert.deepEqual((await quotes.findOne(ref)).converted_sale_id,bills[0]._id);
    assert.equal((await items.findOne({_id:product._id})).available_quantity,product.available_quantity-2);
    console.log('STATE reviewed quotation sold at 72, 10% discount, one sale, two units deducted');
};
