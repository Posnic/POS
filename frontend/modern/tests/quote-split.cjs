'use strict';
const assert = require('node:assert/strict');

// Isolated Test Bakery only. No card or provider charge.
exports.exercise=async(page,{db,capture,productName='Croissant'},session)=>{
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.equal(String(branch._id),session.branch);
    const scope={branch_id:branch._id,license:branch.license};
    const items=db.collection('items'),quotes=db.collection('quotes'),sales=db.collection('sales');
    const product=await items.findOne({...scope,item_name:productName});
    assert.equal(product.selling_price,40);
    const customers=db.collection('customers');
    const historical='Orchid · Original';
    const buyer='Orchid · மலர்';
    const member={...scope,name:historical,status:'active',balance:0};
    const {insertedId:customer}=await customers.insertOne(member);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:10000});
    const press=key=>page.keyboard.press(key);
    const snap=capture || (name=>page.screenshot({path:process.env.BOARD+'/'+name+'.png'}));
    const change=async value=>{
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter(value);
    };
    await wait('#product-query:focus');
    for(const layout of ['modern','grid']){
        const touch=layout==='grid';
        const click=selector=>touch && !capture ? page.tap(selector):page.click(selector);
        await customers.updateOne({_id:customer},{$set:{name:historical}});
        const issued=await page.evaluate(data=>new Promise((resolve,reject)=>window.PosnicPro.post({
            url:'quotes',data:JSON.stringify(data)
        },body=>resolve(body.data),xhr=>reject(Error('create quote '+xhr.status)))),{
            customer_id:String(customer),customer_name:historical,
            items:[{item_name:product.item_name,item_id:String(product._id),qty:2,unit_price:40}],total:80
        });
        const doc=await quotes.findOne({...scope,quote_id:issued.quote_id});
        assert.equal(String(doc.customer_id),String(customer));
        const original=await page.evaluate(data=>new Promise(resolve=>window.PosnicPro.get({
            url:'sales/keyboard-preview',data
        },resolve)),{kind:'quotes',id:String(doc._id),expectedUser:session.user,expectedBranch:session.branch});
        const preview=()=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-preview',data:JSON.stringify(data),quietStatuses:[409]
        },body=>resolve(body.saleDraft),xhr=>resolve(xhr.status))),{
            fromQuotation:{id:String(doc._id),revision:original.saleRevision},register_id:session.registerId
        });
        const stale=await preview();
        assert.equal(stale.customer_name,historical);
        await customers.updateOne({_id:customer},{$set:{is_deleted:true}});
        assert.equal(await preview(),409);
        await customers.updateOne({_id:customer},{$set:{name:buyer},$unset:{is_deleted:''}});
        assert.equal((await preview()).customer_name,buyer);
        const blocked=await page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales',data:JSON.stringify(data),quietStatuses:[400]
        },()=>resolve(null),xhr=>resolve(xhr.responseJSON?.data))),{
            ...stale,register_id:session.registerId,idempotencyKey:require('node:crypto').randomUUID(),
            payment_mode:'Cash',sales_total:80,cash_received:80,multi_payment:{Cash:80}
        });
        assert.equal(blocked?.submission_outcome,'not_saved');
        assert.equal(await sales.countDocuments({...scope,source_quote_id:doc._id}),0);
        const before=await items.findOne({_id:product._id});
        await page.select('.layout-choice',layout);
        if(!capture)await page.setViewport({width:touch?360:1024,height:768});
        if(touch)await page.evaluate(()=>document.documentElement.dir='rtl');
        try{
            if(branch.sales_team_enable && !await page.$('.seller-trigger.assigned')){
                await click('.seller-trigger');await wait('.seller-options [role=option]');
                await press('Enter');await wait('.seller-trigger.assigned');
            }
            if(await page.$eval('#open-cart',el=>el.offsetWidth>0))await click('#open-cart');
            await click(touch?'.coupon-more summary':'.kb-extra summary');
            await wait('#saved-quotes');await click('#saved-quotes');
            await wait('#quote-browser .qb-rows button');
            await page.focus('#quote-query');await change(issued.quote_id);
            await page.waitForFunction(n=>document.querySelector('#quote-browser .qb-rows')?.innerText.includes(n)
                && document.querySelectorAll('#quote-browser .qb-rows button').length===1,{timeout:8000},issued.quote_id);
            await click('#quote-browser .qb-rows button');
            await wait('#quote-to-sale');await click('#quote-to-sale');
            await wait('#split-toggle');await click('#split-toggle');
            await wait('#split-panel input');
            const fields=await page.$$('#split-panel input');
            const target=fields.at(-1);
            await target.focus();await change('81');
            assert.ok(await page.$eval('#confirm',el=>el.disabled));
            const arabic=process.argv.includes('--quote-split-ar');
            await change(arabic?'٣٠٫٠٠':'30');
            await page.focus('#cash-given');await change(arabic?'٦٠٫٠٠':'60');
            await snap('split-'+layout);
            if(process.argv.includes('--quote-split-ar')){
                assert.equal(await page.evaluate(()=>document.documentElement.lang),'ar');
                assert.match(await page.$eval('#split-note',el=>el.innerText),/البطاقة/);
            }
            const groups=await page.$$eval('#cash p > bdi',els=>els.map(el=>el.textContent));
            assert.ok(groups[0].includes('\u2068'+buyer+'\u2069'));
            assert.ok(groups[0].includes('\u2068'+issued.quote_id+'\u2069'));
            if(branch.sales_team_enable)assert.ok(groups.length>=2);
            assert.ok(await page.$eval('#cash',el=>el.scrollWidth<=el.clientWidth+1));
            await wait('#confirm:enabled');await click('#confirm');
            await page.waitForSelector('#cash:not([open])',{timeout:10000});
            const bills=await sales.find({...scope,source_quote_id:doc._id}).toArray();
            assert.equal(bills.length,1);
            const bill=bills[0];
            assert.deepEqual(bill.customer_id,customer);
            assert.equal(bill.customer_name,buyer);
            assert.deepEqual([bill.sales_total,bill.multi_payment.Cash,bill.cash_received,bill.change_due],[80,50,60,10]);
            assert.equal(bill.multi_payment.Upi || bill.multi_payment.Card,30);
            const linked=await quotes.findOne({_id:doc._id});
            assert.equal(linked.customer_name,historical);
            assert.deepEqual(linked.converted_sale_id,bill._id);
            assert.equal((await items.findOne({_id:product._id})).available_quantity,before.available_quantity-2);
            console.log('STATE quote split',layout,JSON.stringify(bill.multi_payment),'cash received 60 change 10');
        }catch(error){
            await snap('failure-'+layout);
            console.log('STATE visible',await page.evaluate(()=>document.body.innerText.slice(-470)));
            throw error;
        }
    }
};
