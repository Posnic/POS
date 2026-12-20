'use strict';
const assert=require('node:assert/strict');

module.exports=async function({page,db,capture,key,errors}){
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const product=await db.collection('items').findOne({name:'Croissant'});
    const quote={quote_id:'QUO-000028',license,branch_id,status:'accepted',created_date:new Date(),
        updated_date:new Date(),valid_until:new Date('2032-03-31'),subtotal:80,total:80,
        items:[{kind:'item',item_id:product._id,item_name:'Croissant',qty:2,unit_price:40,line_total:80}]};
    await db.collection('quotes').insertOne(quote);
    try{
        const visible=s=>page.waitForSelector(s,{visible:true,timeout:10000});
        await page.evaluate(id=>{location.hash='/quotes/'+id;},String(quote._id));
        const convert='#quotes_view_card [onclick*="quotes.convert"]';
        await visible(convert);
        await capture('accepted');
        await page.click(convert);
        await visible('#sales_new_item_name');
        await page.waitForFunction(id=>PosnicPro.sales._sourceQuoteId===id && !!PosnicPro.sales._sourceQuoteRevision,
            {timeout:15000},String(quote._id));
        await page.waitForFunction(()=>Number(document.querySelector('#grand_total').value)===80,{timeout:6000});
        await capture('cart');
        await key('F9');
        await page.waitForFunction(()=>{
            const b=document.querySelector('#save_btn');
            if (!b || b.disabled)return false;
            const r=b.getBoundingClientRect();
            return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        },{timeout:8000});
        await capture('pay');
        await page.click('#save_btn');
        await visible('.sale-done-primary');
        await capture('saved');
        const sales=await db.collection('sales').find({}).toArray();
        assert.equal(sales.length,1);
        const [sale]=sales;
        assert.equal(sale.sales_total,80);
        assert.equal(sale.payment_status,'Paid');
        assert.deepEqual(sale.source_quote_id,quote._id);
        assert.equal(sale.quote_price_honoured,true);
        const linked=await db.collection('quotes').findOne({_id:quote._id});
        assert.deepEqual(linked.converted_sale_id,sale._id);
        assert.equal(linked.status,'converted');
        assert.equal(linked.sale_pending,undefined);
        assert.equal((await db.collection('items').findOne({_id:product._id})).available_quantity,98);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        await db.collection('quotes').updateOne({_id:quote._id},{
            $set:{status:'accepted',sale_pending:sale._id},$unset:{converted_sale_id:''}
        });
        await page.evaluate(id=>{location.hash='/quotes/'+id;},String(quote._id));
        await visible('#quote-check-sale');
        assert.equal(await page.$(convert),null);
        await capture('pending');
        await page.click('#quote-check-sale');
        await visible('#quotes_view_body [data-status="converted"]');
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        await capture('recovered');
        assert.deepEqual(errors,[]);
        console.log('PASS accepted quotation, cash 80, one sale and stock movement, both links');
    }catch(e){
        console.log(await page.evaluate(()=>[location.hash,document.body.innerText.slice(-400)]));
        await capture('failure');
        throw e;
    }
};
