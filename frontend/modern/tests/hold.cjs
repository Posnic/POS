const assert=require('node:assert/strict');

exports.exercise=async options=>{
    const {page,db,capture,key,errors}=options;
    async function state(step){
        const docs=await db.collection('sales').find().toArray();
        const stock=(await db.collection('items').findOne({name:'Croissant'})).available_quantity;
        const logs=await db.collection('stocklogs').countDocuments();
        const ledger=await db.collection('transaction').countDocuments();
        console.log(step,JSON.stringify({sales:docs.map(d=>[d.sale_process,d.payment_status,d.sales_total,d.payment_pending,d.partial_balance]),stock,logs,ledger}));
        return {docs,stock,logs,ledger};
    }
    async function park(){
        const next=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/hold');
        await key('F4');
        const response=await next;
        const payload=JSON.parse(response.request().postData());
        console.log('Hold',response.request().method(),response.status(),JSON.stringify({
            targeted:!!payload.sales_id,identified:!!payload.idempotencyKey,partial:payload.partial_check
        }));
        if(!response.ok())console.log((await response.json()).message);
        assert.equal(response.status(),200);
        await page.waitForFunction(()=>!window.jQuery.active);
    }
    try{
        if(options.holdCase==='--hold-credit-classic')
            await db.collection('customers').updateOne({name:'Test customer'},{$set:{partial_balance:true}});
        await require('./loyalty.cjs').selectBuyer(options);
        await key('Escape');
        await page.focus('#sales_new_item_name');
        await park();
        const first=await state('First');
        assert.equal(first.docs.length,1);
        const sale=first.docs[0];
        await page.click('#parked-tab-justified');
        const link='#parked_sales_table a[href="#/sales/'+sale._id+'/hold"]';
        await page.waitForSelector(link,{visible:true});
        await capture('parked');
        await page.click(link);
        await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1 && !window.jQuery.active);
        await capture('resumed');
        await page.focus('#sales_new_item_name');
        console.log('Hold visible on resume',await page.$eval('#holdSaleButton',el=>!!el.offsetWidth));
        await key('F9');
        await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth &&
            !window.jQuery(':animated').length && !document.body.innerText.includes('Loading print preview'));
        await capture('payment');
        assert.equal(await page.$eval('#tendered_amount',el=>Number(el.value)),40);
        const paid=page.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/sales') &&
            ['PUT','POST'].includes(r.request().method()));
        await page.click('#save_btn');
        const payment=await paid;
        console.log('Payment',payment.request().method(),payment.status());
        if(!payment.ok())console.log((await payment.json()).message);
        assert.equal(payment.status(),200);
        const second=await state('Second');
        await capture('paid');
        assert.equal(second.docs.length,1);
        assert.equal(String(second.docs[0]._id),String(sale._id));
        assert.equal(second.stock,first.stock);
        assert.equal(first.ledger,0);
        assert.equal(sale.partial_balance,0);
        assert.equal(first.stock,9);
        assert.equal(second.ledger,0);
        assert.equal(second.docs[0].payment_status,'Paid');
        assert.notEqual(second.docs[0].sale_process,'Hold');
        assert.equal(second.docs[0].payment_pending,0);
        assert.equal(second.docs[0].sales_total,40);
        assert.deepEqual(errors,[]);
        console.log('PASS hold and resume without duplicated reservations');
    }catch(error){
        await state('Failed');
        await capture('failure');
        throw error;
    }
};
