'use strict';

const assert = require('node:assert/strict');

// Only the disposable Test Bakery fixture. Two independent checkout keys
// exercise the Classic endpoint, without relying on its follow-up transition.
exports.exercise = async (page, {db}, session) => {
    const branch = await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const scope = {branch_id:branch._id,license:branch.license};
    const product = await db.collection('items').findOne({...scope,item_name:'Croissant'});
    const quotes = db.collection('quotes');
    const {insertedId:id} = await quotes.insertOne({
        ...scope,quote_id:'QUO-RACE-'+require('node:crypto').randomUUID().slice(0,8),status:'accepted',updated_date:new Date(),
        items:[{item_id:product._id,item_name:product.item_name,qty:1,unit_price:product.price}],
        total:product.price,subtotal:product.price
    });
    const team = branch.sales_team_enable && await db.collection('settings').findOne({...scope,kind:'sales_team'});
    const seller = team?.people?.find(person=>person.active)?.code;
    if (team?.mode==='required') assert.ok(seller);
    const payload = {
        ...(seller && {salesperson_code:seller}),
        register_id:session.registerId,source_quote_id:String(id),quote_price_honoured:'true',
        items:[{item_id:String(product._id),item_quantity:1,sale_inline_item_price:product.price}],
        payment_mode:'Cash',sales_total:product.price,sales_sub_total:product.price,
        cash_received:product.price,unpaid:'false',partial_check:'false',wallet_check:'false',
        extra_discount:0,extra_discount_type:'price',customer_id:'',multi_payment:[],dine_type:''
    };
    const post = key => page.evaluate(data => new Promise(resolve => window.PosnicPro.post({
        url:'sales',data:JSON.stringify(data),quietStatuses:[400,403,409,422]
    },body=>resolve({ok:!!body.data,message:body.message}),
    xhr=>resolve({error:xhr.status,message:xhr.responseJSON?.message}))),{...payload,idempotencyKey:key});
    if(process.argv.includes('--quote-classic-units')){
        const key={...scope,_id:product._id};
        await quotes.updateOne({...scope,_id:id},{
            $set:{counter_units:[{item_id:String(product._id),unit:product.unit}]}
        });
        await db.collection('items').updateOne(key,{$set:{unit:'Tray'}});
        const refused=await post(require('node:crypto').randomUUID());
        assert.equal(refused.error,400,JSON.stringify(refused));
        assert.equal(await db.collection('sales').countDocuments({...scope,source_quote_id:id}),0);
        assert.equal((await quotes.findOne({...scope,_id:id})).sale_pending,undefined);
        assert.equal((await db.collection('items').findOne(key)).available_quantity,product.available_quantity);
        await db.collection('items').updateOne(key,{$set:{unit:product.unit}});
        console.log('STATE Classic refused changed unit before sale');
    }
    const keys = [require('node:crypto').randomUUID(),require('node:crypto').randomUUID()];
    const results = await Promise.all(keys.map(post));
    console.log('STATE competing checkouts',JSON.stringify(results));
    const saved = await db.collection('sales').find({...scope,source_quote_id:id}).toArray();
    assert.equal(saved.length,1);
    assert.equal(saved[0].quote_price_honoured,true);
    if (seller) assert.equal(saved[0].salesperson_credit.code,seller);
    const quote = await quotes.findOne({_id:id});
    assert.equal(quote.status,'converted');
    assert.deepEqual(quote.converted_sale_id,saved[0]._id);
    assert.equal(quote.sale_pending,undefined);
    const winner = results.findIndex(r=>r.ok===true);
    assert.ok(winner>=0);
    assert.equal(results[1-winner].error,400);
    assert.equal(results[1-winner].message,'The quotation changed. Review it before continuing.');
    // Simulate a crash after the sale insert but before the quotation stamp.
    assert.equal((await quotes.updateOne({_id:id,converted_sale_id:saved[0]._id},{
        $set:{status:'accepted',sale_pending:saved[0]._id},
        $unset:{converted_sale_id:'',converted_date:''}
    })).matchedCount,1);
    assert.equal((await post(keys[winner])).ok,true);
    const recovered = await quotes.findOne({_id:id});
    assert.deepEqual(recovered.converted_sale_id,saved[0]._id);
    assert.equal(recovered.sale_pending,undefined);
    assert.equal(await db.collection('sales').countDocuments({...scope,source_quote_id:id}),1);
    const after = await db.collection('items').findOne({_id:product._id});
    assert.equal(after.available_quantity,product.available_quantity-1);
    console.log('STATE one durable sale, converted quotation, retry and one stock deduction');
};
