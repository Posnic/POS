const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    await require('./barcode.cjs').seed(db,10);
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    await db.collection('customers').updateOne({name:'Test customer'},{$set:{'loyalty.points':20}});
    if (mode!=='--loyalty-off-classic') await db.collection('loyalty_config').insertOne({
        branch_id,license,enabled:true,earn_points:1,earn_amount:10,redeem_points:1,redeem_value:1
    });
};

exports.review = async ({page,db,loyaltyCase,key,capture,writes,points=5})=>{
    const redeem=loyaltyCase==='--loyalty-redeem-classic', off=loyaltyCase==='--loyalty-off-classic';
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
