'use strict';
const assert=require('node:assert/strict');

exports.seed=async db=>{
    const team=require('../../../api/src/services/sales-team');
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const scope=team.scope(license,branch_id);
    await db.collection('users').updateOne({username:'bakery'},{$set:{'access.pos.reprint_receipt':true}});
    await db.collection('branches').updateOne({_id:branch_id},{$set:{sales_team_enable:true,enable_multi_payment:true}});
    await team.change(db,scope,{action:'person',revision:0,name:'Meena',code:'S014'},branch_id);
    await team.change(db,scope,{action:'rules',revision:1,mode:'required'},branch_id);
    await db.collection('payment_method').insertOne({license,branch_id,payment_field:'Card',payment_value:'Card',enabled:true});
    const item=await db.collection('items').findOne({name:'Croissant'});
    await db.collection('items').updateOne({_id:item._id},{$set:{
        selling_units:[{unit:'Box',factor:6,price:210,whole_units:true}]
    }});
    const buyer=await db.collection('customers').findOne({name:'Test customer'});
    await db.collection('quotes').insertOne({
        branch_id,license,status:'accepted',quote_id:'QUO-000062',created_date:new Date(),updated_date:new Date(),
        customer_id:buyer._id,customer_name:buyer.name,valid_until:new Date('2032-03-31'),
        subtotal:80,discount:{type:'percent',value:10,computed:8},total:72,
        items:[{kind:'item',item_id:item._id,item_name:item.name,qty:2,unit_price:40,line_total:80}]
    });
};

exports.exercise=async({page,db,capture,key,errors,fixture,touch})=>{
    const panel='#quote-browser',row=panel+' .qb-rows button',start='#quote-to-sale';
    const {press,visible,rows}=require('./document-browser.cjs')({page,key,touch,capture,panel,row});
    const quote=await db.collection('quotes').findOne({});
    const cashier=await db.collection('users').findOne({username:'bakery'});
    const sales=db.collection('sales');
    const attempts=[];
    page.on('request',request=>{
        if(request.method()!=='POST'||new URL(request.url()).pathname!=='/sales')return;
        const {approval_token,idempotencyKey,salesperson_code,multi_payment}=JSON.parse(request.postData());
        attempts.push({approved:!!approval_token,idempotencyKey,seller:!!salesperson_code,multi_payment});
    });
    const themes=(panel,step,selectors)=>require('./document-browser.cjs')({page,key,touch,capture,panel}).themes(step,selectors);
    const wait=fn=>page.waitForFunction(fn,{timeout:8000});
    try{
        await wait(()=>document.querySelector('#seller-selection select')?.options.length===2);
        if(touch){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        await press('#saved-quotes');
        await rows(1);
        await press(row);
        await visible(start);
        await press(start);
        await visible('.seller-picker[open] input');
        await capture('seller');
        if(touch)await page.select('.seller-picker select','S014');
        else{
            const directory=await db.collection('settings').findOne({kind:'sales_team'});
            await page.keyboard.sendCharacter('PNSELL1-'+directory.people[0].badge);
            await key('Enter');
        }
        await wait(()=>document.querySelector('#seller-selection select').value==='S014');
        await wait(()=>document.activeElement.id==='quote-to-sale');
        assert.equal(await page.$eval('#quote-browser [role=alert]',el=>el.innerText),'');
        const closeDetail=()=>press(panel+' .qb-head button:last-child');
        const reopen=async()=>{
            await closeDetail();
            await press('#saved-quotes');
            await rows(1);
            await press(row);
            await visible(start);
        };
        // A legacy document with explicit incompatible units must never
        // be booked as the currently selected product's base quantity.
        const quotes=db.collection('quotes');
        await quotes.updateOne({_id:quote._id},{$set:{'items.0.item_unit':'Box'}});
        await reopen();
        await press(start);
        await visible(panel+' [role=alert]:not(:empty)');
        assert.match(await page.$eval(panel+' [role=alert]',el=>el.innerText),/selling unit/);
        await capture('unit');
        assert.equal(attempts.length,0);
        await quotes.updateOne({_id:quote._id},{$unset:{'items.0.item_unit':''}});
        await reopen();
        await press(start);
        const approval='#discount-approval[open]';
        await visible(approval);
        assert.match(await page.$eval(approval+' p',el=>el.innerText),/Meena/);
        assert.match(await page.$eval(approval+' p',el=>el.innerText),/2 Pc/);
        await capture('approval');
        await key('Escape');
        await wait(()=>document.activeElement.id==='quote-to-sale');
        assert.equal(attempts.length,0);
        await press(start);
        await visible(approval);
        await page.type(approval+' input',fixture.managerPin);
        await key('Enter');
        await visible(approval+' [role=alert]:not(:empty)');
        await wait(()=>document.querySelector('#discount-approval [role=alert]').textContent.includes('declined'));
        assert.equal(await page.$eval(approval+' input',el=>el.value),'');
        if(touch)await themes('#discount-approval','denied',['h2','p','[role=alert]','button.primary']);
        await capture('denied');
        assert.equal(attempts.length,0);
        if(touch)await page.select(approval+' select','card');
        await page.type(approval+' input',touch?fixture.managerCard:fixture.managerPin);
        await press(approval+' .primary');
        await visible('#cash[open]');
        const summary=await page.$eval('#cash',el=>el.innerText);
        for(const text of ['Meena','Test customer','QUO-000062','72.00','Pc'])assert.ok(summary.includes(text),text);
        await press('#split-toggle');
        await visible('#split-panel input');
        await page.focus('#split-panel input');
        await page.keyboard.type('73');
        assert.ok(await page.$eval('#confirm',el=>el.disabled));
        await capture('over');
        await page.keyboard.down('Control');
        await key('a');
        await page.keyboard.up('Control');
        await page.keyboard.type('50');
        assert.equal(await page.$eval('#cash-given',el=>el.value),'22.00');
        if(touch)await themes('#cash','split',['h2','p','#split-panel label','#cash-given','#confirm']);
        await capture('split');
        await press('#confirm');
        if(touch){
            await wait(()=>document.querySelector('#confirm').textContent==='Retry same sale');
            await capture('lost');
            await press('#confirm');
        }
        await wait(()=>document.querySelector('#receipt-status').textContent.includes('72'));
        await capture('saved');
        assert.equal(attempts.length,touch?2:1);
        assert.ok(attempts.every(a=>a.seller && a.approved && a.idempotencyKey===attempts[0].idempotencyKey));
        const records=await sales.find().toArray();
        assert.equal(records.length,1);
        const sale=records[0];
        assert.equal(sale.items[0].item_unit,'Pc');
        assert.equal(sale.items[0].unit_conversion.factor,1);
        assert.equal(sale.sales_total,72);
        assert.deepEqual(sale.multi_payment,{Cash:22,Card:50});
        assert.equal(sale.salesperson_credit.name,'Meena');
        if(!touch)assert.equal(sale.salesperson_credit.via,'badge');
        assert.ok(!sale.approval_token);
        assert.equal(String(sale.user_id),String(cashier._id));
        assert.deepEqual(sale.source_quote_id,quote._id);
        assert.deepEqual((await db.collection('quotes').findOne()).converted_sale_id,sale._id);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,98);
        assert.equal(await page.$eval('#seller-selection select',el=>el.value),'');
        const events=await db.collection('audit_log').find({event:'manager_approval'}).toArray();
        assert.equal(events.length,1);
        assert.equal(events[0].details.action,'discount_apply');
        assert.equal(String(events[0].actor_user_id),String(cashier._id));
        assert.equal(String(events[0].branch_id),String(quote.branch_id));
        assert.notEqual(String(events[0].actor_user_id),String(events[0].approved_by_user_id));
        await press(touch?'#receipt-status button':'#sale-cart > [role=status] button');
        await visible('#saved-receipt iframe');
        await page.select('#saved-receipt label select','58');
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="58"]');
        const receipt=await frame.evaluate(()=>document.body.innerText);
        console.log('Receipt',receipt.replace(/\s+/g,' '));
        await frame.evaluate(()=>document.querySelector('.rd-totals').scrollIntoView({block:'end'}));
        await capture('receipt');
        for(const text of [sale.sales_id,'Croissant','80.00','-8.00','72.00','50.00','22.00'])assert.ok(receipt.includes(text),text);
        await key('Escape');
        assert.equal(await sales.countDocuments(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        assert.deepEqual(errors,[]);
        console.log('PASS distinct seller and cashier, refusal then approval, 22 cash 50 card, one sale and stock move, retries',attempts.length-1);
    }catch(error){
        console.log('Review',await page.evaluate(()=>[...document.querySelectorAll('dialog[open]')].map(d=>[d.id,d.innerText.slice(-210)])));
        await capture('failure');
        throw error;
    }
};
