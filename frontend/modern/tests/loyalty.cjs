const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    await db.collection('customers').updateOne({name:'Test customer'},{$set:{'loyalty.points':20}});
    if (!mode.startsWith('--loyalty-off')) await db.collection('loyalty_config').insertOne({
        branch_id,license,enabled:true,earn_points:1,earn_amount:10,redeem_points:1,redeem_value:1
    });
};

exports.selectBuyer = async ({page,key,capture})=>{
    await page.focus('#sales_new_item_name');
    await page.keyboard.type('5011397027414',{delay:65});
    await key('Enter');
    await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1);
    await page.keyboard.down('Alt');
    await key('c');
    await page.keyboard.up('Alt');
    await page.waitForSelector('#sales_new_customer_name',{visible:true});
    await page.click('#sales_new_customer_name',{clickCount:3});
    await page.keyboard.type('Test',{delay:70});
    // Autocomplete can replace its suggestions while a previous search settles.
    await page.locator(()=>Array.from(document.querySelectorAll('#sales_customer_results .autocomplete-suggestion'))
        .find(el=>el.offsetWidth && el.innerText.includes('Test customer'))).click();
    await page.waitForFunction(()=>document.querySelector('#sales_new_customer_name').value==='Test customer' && !window.jQuery.active);
    await capture('customer');
    if(process.env.CHECK_RAIL==='1' && process.env.CHECK_COMPLETION==='1')
        await require('./completion.cjs').checkoutBounds(page,'populated');
};

exports.review = async ({page,db,loyaltyCase,key,capture,writes,points=5})=>{
    const redeem=loyaltyCase==='--loyalty-redeem-classic', off=loyaltyCase==='--loyalty-off-classic';
    await exports.selectBuyer({page,key,capture});
    if (off) {
        await page.waitForSelector('#sales_loyalty_panel',{hidden:true});
    } else {
        await page.waitForSelector('#sales_loyalty_redeem_points',{visible:true});
        assert.match(await page.$eval('#sales_loyalty_badge',el=>el.innerText),/20/);
    }
    if (redeem) {
        await page.type('#sales_loyalty_redeem_points',String(points));
        await page.click('#sales_loyalty_redeem_apply');
        await page.waitForSelector('#sales_loyalty_redeem_status .text-success',{visible:true});
        await capture('applied');
    }
    const due=redeem?40-points:40;
    assert.equal(await page.$eval('#sales_new_grand_total',el=>Number(el.innerText)),due);
    await key('F9');
    await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth && !window.jQuery(':animated').length && !document.body.innerText.includes('Loading print preview'));
    await capture('payment');
    assert.equal(await page.$eval('#tendered_amount',el=>Number(el.value)),due);
    assert.equal(writes(),0);
    assert.equal(await db.collection('loyalty_ledger').countDocuments(),0);
    return {due,redeem,off};
};

exports.exercise = async options=>{
    if (!options.classicScan) return modern(options);
    const {page,db,loyaltyCase,capture,writes,errors}=options;
    const {due,redeem,off}=await exports.review(options);
    const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' && r.request().method()==='POST');
    await page.click('#save_btn');
    const response=await reply;
    console.log('Sale status',response.status());
    assert.equal(response.status(),200);
    await page.waitForSelector('.sale-done-primary',{visible:true});
    await capture('ready');
    const outcome=await page.$eval('#sale-loyalty-result',el=>({
        hidden:el.hidden,
        counts:Array.from(el.querySelectorAll('dd'),dd=>dd.textContent)
    }));
    assert.deepEqual(outcome,{hidden:off,counts:off?[]:redeem?['5','3','18']:['4','24']});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    const customer=await db.collection('customers').findOne({name:'Test customer'});
    const ledger=await db.collection('loyalty_ledger').find().toArray();
    const entries=ledger.map(r=>[r.type,r.points]);
    console.log('Loyalty result',JSON.stringify({total:sale.sales_total,paid:sale.partial_balance,method:sale.payment_mode,cash:sale.multi_payment,points:sale.loyalty_redeem_points,value:sale.loyalty_redeem_value,balance:customer.loyalty.points,entries}));
    assert.equal(writes(),1);
    assert.equal(sale.sales_total,due);
    assert.equal(sale.partial_balance,due);
    assert.equal(sale.payment_mode,'Cash');
    assert.equal(String(sale.customer_id),String(customer._id));
    assert.equal(sale.payment_status,'Paid');
    assert.equal(sale.payment_pending,0);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,9);
    assert.equal(sale.loyalty_redeem_points||0,redeem?5:0);
    assert.equal(sale.loyalty_redeem_value||0,redeem?5:0);
    assert.deepEqual(entries,off?[]:redeem?[['redeem',-5],['earn',3]]:[['earn',4]]);
    for (const row of ledger) {
        assert.equal(String(row.sale_id),String(sale._id));
        assert.equal(String(row.customer_id),String(customer._id));
        assert.equal(String(row.branch_id),String(customer.branch_id));
        assert.equal(String(row.license),String(customer.license));
    }
    assert.equal(customer.loyalty.points,off?20:redeem?18:24);
    assert.deepEqual(errors,[]);
    console.log('PASS',loyaltyCase);
};

async function modern({page,db,loyaltyCase:mode,mobileScan:touch,key,capture,errors,writes}) {
    const changed=mode==='--loyalty-changed', lost=mode==='--loyalty-retry', off=mode==='--loyalty-off';
    const redeem=!off && mode!=='--loyalty-earn';
    const multiple=process.env.POSNIC_TEST_REDEEM_RETURN==='partial';
    const gross=multiple?120:40;
    const activate=async selector=>{
        if (touch) return page.tap(selector);
        for(let i=0;i<60;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector)) return key('Enter');
            await key('Tab');
        }
        assert.fail('Unreachable '+selector);
    };
    const total=n=>page.waitForFunction(value=>document.querySelector('output').textContent==='₹'+value,{},n+'.00');
    const pick=async name=>{
        await activate('#choose-customer');
        await page.waitForSelector('#customer-picker[open]');
        if(name!=='Walk-in')await page.type('#customer-picker input',name);
        const selector='#customer-picker [aria-label="'+name+'"]';
        await page.waitForSelector(selector,{visible:true});
        await activate(selector);
        await page.waitForSelector('#review:enabled');
    };
    try {
        for(let amount=40;amount<=gross;amount+=40){
            await page.focus('#product-query');
            await page.keyboard.type('5011397027414');
            await key('Enter');
            await total(amount);
        }
        if(touch){
            await page.setViewport({width:390,height:768,hasTouch:true});
            await page.tap('#open-cart');
        }
        assert.equal(await page.$eval('#points',el=>el.hidden),true);
        await pick('Test customer');
        await capture('customer');
        assert.equal(await page.$eval('#points',el=>el.hidden),off);
        if(redeem){
            const apply=async mistake=>{
                await activate('#points');
                await page.waitForSelector('#sale-points[open]');
                const submit='#sale-points [type=submit]';
                if(mistake){
                    await page.type('#sale-points input','21');
                    await activate(submit);
                    await page.waitForSelector('#sale-points [aria-invalid=true]');
                    await capture('invalid');
                    await key('Escape');
                    await activate('#points');
                }
                await page.type('#sale-points input','5');
                await activate(submit);
                await page.waitForFunction(n=>document.querySelector('#points-result').textContent.includes(n+'.00'),{},gross-5);
                await capture('quote');
                assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
                await activate(submit);
                await total(gross-5);
            };
            await apply(!touch);
            if(mode==='--loyalty-modern'){
                await pick('Walk-in');
                await total(gross);
                assert.equal(await page.$eval('#points',el=>el.hidden),true);
                await pick('Test customer');
                await apply(false);
            }
            await capture('applied');
        }
        const review=async()=>{
            await activate('#review');
            await page.waitForSelector('#cash[open]');
            await capture('review'+(changed && await page.$eval('#points',el=>el.textContent.includes('available'))?'-corrected':''));
        };
        await review();
        if(changed){
            await db.collection('loyalty_config').updateOne({},{$set:{redeem_value:0.5}});
            await activate('#confirm');
            await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Points changed'));
            assert.equal(writes(),0);
            await page.waitForFunction(()=>document.activeElement.id==='points');
            await capture('changed');
            await activate('#points');
            await activate('#clear-points');
            await total(gross);
            await review();
        }
        await activate('#confirm');
        if(lost){
            await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
            await capture('uncertain');
            await activate('#confirm');
        }
        await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Sale recorded · Cash'));
        await capture('ready');
        const message=await page.$eval('[role=status]',el=>el.textContent);
        console.log('Confirmation',message);
        const due=redeem && !changed?gross-5:gross;
        const balance=off?20:20-(gross-due)+Math.floor(due/10);
        if(!off) assert.ok(message.includes(balance+' points left'));
        assert.equal(writes(),lost?2:1);
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,due);
        assert.equal(sales[0].partial_balance,due);
        assert.equal(sales[0].payment_status,'Paid');
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,10-gross/40);
        assert.equal((await db.collection('customers').findOne({name:'Test customer'})).loyalty.points,balance);
        const ledger=await db.collection('loyalty_ledger').find().toArray();
        assert.deepEqual(ledger.map(e=>e.points),off?[]:due<gross?[-5,Math.floor(due/10)]:[4]);
        for(const row of ledger)assert.equal(String(row.sale_id),String(sales[0]._id));
        assert.equal(await db.collection('loyalty_checkouts').countDocuments(),0);
        assert.deepEqual(errors,[]);
        if(process.env.POSNIC_TEST_REDEEM_RETURN && due<gross){
            await require('./redeem-return.cjs')({page,db,touch,key,capture,sale:sales[0],multiple});
        }
        console.log('PASS',mode,due,balance);
    } catch(error){
        await capture('failure');
        throw error;
    }
}
