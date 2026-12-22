'use strict';
const assert=require('node:assert/strict');

module.exports=async function({page,db,capture,key,errors,modern,touch}){
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const product=await db.collection('items').findOne({name:'Croissant'});
    const quote={quote_id:'QUO-000028',license,branch_id,status:'accepted',created_date:new Date(),
        updated_date:new Date(),valid_until:new Date('2032-03-31'),subtotal:80,total:80,
        items:[{kind:'item',item_id:product._id,item_name:'Croissant',qty:2,unit_price:40,line_total:80}]};
    if(modern){
        const buyer=await db.collection('customers').findOne({name:'Test customer'});
        Object.assign(quote,{customer_id:buyer._id,customer_name:buyer.name});
    }
    await db.collection('quotes').insertOne(quote);
    try{
        const visible=s=>page.waitForSelector(s,{visible:true,timeout:10000});
        if(modern){
            const panel='#quote-browser',row=panel+' .qb-rows button';
            const {press,themes,rows,evaluateBounds}=require('./document-browser.cjs')({page,key,touch,capture,panel,row});
            const open=async()=>{
                await press('#saved-quotes');
                await rows(1);
                await press(row);
                await visible('#quote-to-sale');
            };
            await page.click('[aria-label^="Croissant "]');
            await visible('#review:enabled');
            if(touch){
                await page.setViewport({width:320,height:768,hasTouch:true});
                await press('#open-cart');
            }
            await open();
            const alert=panel+' [role=alert]:not(:empty)';
            await press('#quote-to-sale');
            await visible(alert);
            assert.match(await page.$eval(alert,el=>el.innerText),/finish or hold/i);
            await capture('busy');
            await press(panel+' .qb-head button:last-child');
            await press('[aria-label="Decrease Croissant"]');
            await open();
            await evaluateBounds();
            if(touch)await themes('accepted',['#quote-to-sale']);
            await capture('accepted');
            await press('#quote-to-sale');
            await visible('#cash[open]');
            await press('#cancel');
            await page.waitForFunction(()=>document.activeElement.id==='quote-to-sale');
            assert.equal(await db.collection('sales').countDocuments(),0);
            const update=()=>db.collection('quotes').updateOne({_id:quote._id},{$set:{updated_date:new Date(),terms:String(Date.now())}});
            await update();
            await press('#quote-to-sale');
            await visible(alert);
            await visible('#quote-retry');
            await capture('stale');
            await press('#quote-retry');
            await visible('#quote-to-sale');
            await press('#quote-to-sale');
            await visible('#cash[open]');
            await update();
            await press('#confirm');
            await visible('#cash [role=alert]:not(:empty)');
            await capture('interrupted');
            await press('#cancel');
            await page.waitForFunction(()=>document.activeElement.id==='quote-to-sale');
            await press(panel+' .qb-head button:last-child');
            assert.equal(await db.collection('stocklogs').countDocuments(),0);
            const set=fields=>db.collection('quotes').updateOne({_id:quote._id},{$set:{...fields,updated_date:new Date()}});
            const closeDetail=()=>press(panel+' .qb-head button:last-child');
            const back=async()=>{
                await press('#cancel');
                await page.waitForFunction(()=>document.activeElement.id==='quote-to-sale');
                await closeDetail();
            };
            await set({valid_until:new Date('2001-01-01'),total:60,'items.0.unit_price':30,'items.0.line_total':60});
            await open();
            await press('#quote-to-sale');
            await visible('#cash[open]');
            const expired=await page.$eval('#cash',el=>el.innerText);
            assert.match(expired,/Expired/);
            assert.match(expired,/60.00/);
            assert.match(expired,/80.00/);
            await capture('expired');
            await back();
            await set({valid_until:quote.valid_until,items:quote.items,total:75,discount:{type:'amount',value:5,computed:5}});
            await open();
            await press('#quote-to-sale');
            await visible('#cash[open]');
            assert.match(await page.$eval('#cash',el=>el.innerText),/75.00/);
            await capture('discount');
            await back();
            await set({discount:null,total:79});
            await open();
            await press('#quote-to-sale');
            await visible(alert);
            assert.equal(await page.$('#cash[open]'),null);
            await closeDetail();
            assert.equal(await db.collection('sales').countDocuments(),0);
            await set({total:80});
            await open();
            if(touch)await press('#quote-to-sale');
            else {await page.focus('#quote-to-sale');await key('Enter');}
            await visible('#cash[open]');
            assert.match(await page.$eval('#cash',el=>el.innerText),/QUO-000028/);
            assert.match(await page.$eval('#cash',el=>el.innerText),/Test customer/);
            await capture('pay');
            const attempts=[];
            page.on('request',request=>{
                if(request.method()==='POST' && new URL(request.url()).pathname==='/sales')
                    attempts.push(JSON.parse(request.postData()));
            });
            await press('#confirm');
            if(touch){
                await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale',{timeout:8000});
                await key('Escape');
                assert.ok(await page.$eval('#cancel',el=>el.disabled));
                await capture('lost');
                await press('#confirm');
            }
            await page.waitForFunction(()=>document.querySelector('#receipt-status').textContent.includes('80'),{timeout:9000});
            assert.equal(attempts.length,touch?2:1);
            if(touch)assert.deepEqual(attempts[0],attempts[1]);
            console.log('PASS reviewed expired 60 at 80, discounted 75, wrong total refused, payment attempts',attempts.length);
        }else{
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
        }
        await capture('saved');
        const sales=await db.collection('sales').find({}).toArray();
        assert.equal(sales.length,1);
        const [sale]=sales;
        if(modern)assert.deepEqual(sale.customer_id,quote.customer_id);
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
        if(modern){
            assert.deepEqual(errors,[]);
            console.log('PASS Modern active cart blocked, cancel, stale load, changed before payment, cash 80, stock 98, one sale and reciprocal links');
            return;
        }
        const convert='#quotes_view_card [onclick*="quotes.convert"]';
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
