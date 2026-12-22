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
        const closeShift=['--hold-register-disconnect-classic','--hold-register-interrupt-classic','--hold-register-lost-classic','--hold-register-close-classic','--hold-register-zero-classic'].includes(options.holdCase);
        if(closeShift)await page.evaluateOnNewDocument(()=>{
            window.print=()=>window.parent.registerJobs.push(document.body.innerText);
        });
        if(!options.classicScan)return await modern(options,state);
        const split=options.holdCase==='--hold-register-split-classic';
        if(split)await page.evaluate(()=>PosnicPro.local.set('enable_multi_payment','enable'));
        if(options.holdCase==='--hold-credit-classic')
            await db.collection('customers').updateOne({name:'Test customer'},{$set:{partial_balance:true}});
        await require('./loyalty.cjs').selectBuyer(options);
        await key('Escape');
        await page.focus('#sales_new_item_name');
        const short=options.holdCase==='--hold-short-classic';
        const shift=options.holdCase.startsWith('--hold-register');
        const increase=shift||short||options.holdCase==='--hold-increase-classic';
        const decrease=options.holdCase==='--hold-decrease-classic';
        const initial=decrease?3:1;
        let target=increase?3:1;
        async function quantity(value){
            const selector='#sales_new_items_table .cart-qty';
            await page.click(selector,{clickCount:3});
            await page.keyboard.type(String(value));
            await key('Tab');
            await page.waitForFunction(n=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===n &&
                !window.jQuery.active,{},value);
            await page.focus('#sales_new_item_name');
        }
        if(options.holdCase.startsWith('--hold-paid-')){
            const tracking=options.holdCase==='--hold-paid-tracking-classic';
            target=tracking?3:1;
            if(tracking)await quantity(target);
            assert.equal((await pay('initial-payment')).status(),200);
            await page.waitForFunction(()=>!window.jQuery.active && !window.jQuery(':animated').length);
            const original=await state('Original bill');
            assert.equal(original.docs.length,1);
            const bill=original.docs[0];
            assert.equal(bill.payment_status,'Paid');
            assert.equal(original.stock,10-target);
            const drawer=async expected=>{
                const session=await db.collection('cashregister').findOne({});
                assert.equal(session.register_sales.length,1);
                assert.equal(String(session.register_sales[0].sales_id),String(bill._id));
                assert.equal(session.register_sales[0].register_amount,expected);
                await verifyFloat(db,session,25+expected);
            };
            await drawer(bill.sales_total);
            await page.waitForSelector('.sale-done-primary',{visible:true});
            await page.click('.sale-done-primary');
            await page.waitForFunction(()=>!window.jQuery.active && !document.querySelector('#sales_new_items_table .cart-qty') &&
                !document.querySelector('#infobar-settings-sidebar-tender-details')?.classList.contains('sidebarview'));
            await page.evaluate(id=>hasher.setHash('sales/'+id+'/edit'),String(bill._id));
            await page.waitForFunction(n=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===n &&
                !window.jQuery.active && location.hash.endsWith('/edit'),{},target);
            await capture('paid-edit');
            target=tracking?1:3;
            await quantity(target);
            const response=await pay('paid-review',!tracking,tracking);
            const after=await state('After competing change');
            assert.equal(response.status(),400);
            assert.deepEqual(after.docs,original.docs);
            assert.equal(after.logs,original.logs);
            assert.equal(after.ledger,original.ledger);
            assert.equal(after.stock,tracking?7:1);
            await drawer(bill.sales_total);
            await page.waitForFunction(()=>!window.jQuery.active &&
                document.querySelector('#infobar-settings-sidebar-tender-details').getBoundingClientRect().left>=innerWidth-1);
            const sent=JSON.parse(response.request().postData());
            assert.equal(sent.retail_revision,bill.updated_date.toISOString());
            assert.equal(sent.retail_original_total,bill.sales_total);
            assert.equal((await response.json()).data.code,tracking?'retail_tracking_changed':'retail_stock_shortage');
            await capture('paid-blocked');
            if(tracking)await db.collection('items').updateOne({name:'Croissant'},{$set:{track_inventory:true}});
            else target=2;
            await quantity(target);
            const recovered=await pay('paid-corrected');
            assert.equal(recovered.status(),200);
            const final=await state('Corrected bill');
            assert.equal(final.docs.length,1);
            assert.equal(String(final.docs[0]._id),String(bill._id));
            assert.equal(final.docs[0].sales_id,bill.sales_id);
            assert.deepEqual(final.docs[0].created_date,bill.created_date);
            assert.equal(final.docs[0].sales_total,target*40);
            const {rows}=require('../../../api/src/helpers/sale-payment-summary');
            assert.deepEqual(rows(final.docs[0]),[{method:'Cash',amount:target*40}]);
            assert.equal(final.docs[0].changes.length,bill.changes.length+1);
            assert.equal(final.stock,tracking?9:0);
            assert.equal(final.logs,2);
            assert.equal(final.ledger,0);
            await drawer(target*40);
            const history='#sales_list_rows tr[data-id="'+bill._id+'"]';
            await page.waitForSelector(history,{visible:true});
            assert.match(await page.$eval(history,el=>el.innerText),new RegExp((target*40)+'[.]00'));
            assert.ok(!await page.$('.jq-toast-single.jq-icon-error'));
            await capture('paid-complete');
            const stale=await page.evaluate(({id,body})=>new Promise(resolve=>PosnicPro.request({
                method:'PUT',url:'sales/'+id,data:body,quietStatuses:[400]
            },()=>resolve('saved'),xhr=>resolve(xhr.responseJSON?.data?.code||xhr.data?.code||xhr.status))),
            {id:String(bill._id),body:recovered.request().postData()});
            assert.equal(stale,'retail_bill_changed');
            assert.deepEqual(await state('Stale resubmission'),final);
            await drawer(target*40);
            console.log('PASS paid edit preserves bill identity and applies only the stock difference');
            return;
        }
        if(decrease)await quantity(initial);
        await park();
        const first=await state('First');
        assert.equal(first.docs.length,1);
        const sale=first.docs[0];
        if(shift){
            const register=await db.collection('cashregister').findOne({});
            assert.equal(sale.cashregister_id,String(register._id));
            assert.equal(register.register_sales.length,1);
            assert.equal(String(register.register_sales[0].sales_id),String(sale._id));
            assert.equal(register.register_sales[0].register_amount,0);
            await verifyFloat(db,register,25);
            console.log('Parked register row',register.register_sales[0].register_amount,register.register_sales[0].register_paymentmode);
        }
        await page.click('#parked-tab-justified');
        const link='#parked_sales_table a[href="#/sales/'+sale._id+'/hold"]';
        await page.waitForSelector(link,{visible:true});
        await capture('parked');
        await page.click(link);
        await page.waitForFunction(n=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===n && !window.jQuery.active,{},initial);
        await capture('resumed');
        await page.focus('#sales_new_item_name');
        console.log('Hold visible on resume',await page.$eval('#holdSaleButton',el=>!!el.offsetWidth));
        if(increase||decrease){
            assert.equal(sale.sales_total,initial*40);
            assert.equal(first.stock,10-initial);
            await quantity(target);
            await capture('edited');
            const holds=[];
            page.on('request',r=>{if(new URL(r.url()).pathname==='/sales/hold')holds.push(r.method());});
            await key('F4');
            await page.waitForFunction(()=>!window.jQuery.active);
            assert.deepEqual(holds,[],'F4 must not create a second reservation when Hold is hidden');
            const pending=await state('Before payment');
            assert.equal(pending.stock,first.stock);
            assert.deepEqual(pending.docs,first.docs);
        }
        async function pay(step,competingSale=false,disableTracking=false){
            await key('F9');
            await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth &&
                !window.jQuery(':animated').length && !document.body.innerText.includes('Loading print preview'));
            if(step.startsWith('paid-')){
                const original=options.holdCase==='--hold-paid-tracking-classic'?120:40;
                const delta=target*40-original;
                assert.deepEqual(await page.$$eval('#retail-paid-review bdi',els=>els.map(el=>el.textContent)),
                    [original.toFixed(2),(delta>0?'+':'')+delta.toFixed(2)]);
                assert.ok(await page.$eval('#retail-paid-review',el=>el.offsetHeight>0 && el.scrollWidth<=el.clientWidth+1));
            }else assert.ok(await page.$eval('#retail-paid-review',el=>el.hidden));
            await capture(step);
            assert.equal(await page.$eval('#tendered_amount',el=>Number(el.value)),target*40);
            if(split){
                const enter=async(selector,value)=>{
                    await page.focus(selector);
                    await page.keyboard.down('Control');
                    await key('a');
                    await page.keyboard.up('Control');
                    await page.keyboard.type(value);
                };
                console.log('Configured methods',await page.$$eval('.payment-amount-input',els=>els.map(el=>el.id)));
                await enter('#cash_input','50');
                await page.click('#payment_id .payment-method-card:has(#card_input) button');
                await enter('#tendered_amount','100');
                const review=()=>page.evaluate(()=>({
                    allocation:PosnicPro.sales.getPaymentObject(),
                    due:document.querySelector('#tendered_payment').textContent,
                    change:document.querySelector('#tendered_balance').textContent,
                    status:document.querySelector('#tender_status').textContent,
                    disabled:document.querySelector('#save_btn').disabled
                }));
                const firstSplit=await review();
                console.log('First allocation',firstSplit);
                await capture('split');
                await enter('#card_input','7');
                const edited=await review();
                console.log('First manual edit',edited);
                assert.equal(firstSplit.change,'50.00');
                assert.equal(firstSplit.due,'50.00');
                assert.equal(edited.disabled,true);
                assert.ok(await page.$$eval('#payment_id .payment-method-card',cards=>cards.length===2 && cards.every(card=>{
                    const button=card.querySelector('button'), field=card.querySelector('.payment-amount-input');
                    return button.offsetHeight>=44 && button.offsetHeight<60 && field.offsetHeight>=44 &&
                        field.getAttribute('aria-labelledby')===button.id && field.clientWidth>=94;
                })));
                await page.keyboard.type('0');
                assert.deepEqual((await review()).allocation,{Cash:50,Card:70});
                assert.equal((await review()).disabled,false);
                await capture('corrected');
            }
            if(options.holdCase==='--hold-register-change-classic'){
                for(const [amount,change,status] of [
                    ['200','80.00',/80.00 change/],['100','0.00',/20.00 still to pay/],
                    ['120','0.00',/Exact amount/],['200','80.00',/80.00 change/]
                ]){
                    await page.focus('#tendered_amount');
                    await page.keyboard.down('Control');
                    await page.keyboard.press('a');
                    await page.keyboard.up('Control');
                    await page.keyboard.type(amount,{delay:65});
                    assert.equal(await page.$eval('#tendered_amount',el=>el.value),amount);
                    assert.equal(await page.$eval('#tendered_balance',el=>el.textContent.trim()),change);
                    const label=await page.$eval('#tender_status',el=>el.textContent);
                    console.log('Tender',amount,change,label);
                    assert.match(label,status);
                    await page.$eval('#tendered_balance',el=>el.scrollIntoView({block:'center'}));
                    await capture('change-'+amount);
                    if(amount==='100'){
                        const requests=[];
                        const record=r=>{
                            if(['POST','PUT'].includes(r.method()) && new URL(r.url()).pathname.startsWith('/sales'))requests.push(r.method());
                        };
                        page.on('request',record);
                        for(const action of [()=>key('Enter'),()=>page.click('#save_btn')]){
                            await action();
                            await page.waitForFunction(()=>document.activeElement.id==='tendered_amount' &&
                                document.activeElement.getAttribute('aria-invalid')==='true' && !window.jQuery.active);
                            assert.deepEqual(requests,[]);
                            const unchanged=await state('Short cash refused');
                            assert.deepEqual(unchanged.docs,first.docs);
                            assert.equal(unchanged.stock,first.stock);
                            assert.equal(unchanged.logs,first.logs);
                        }
                        page.off('request',record);
                        await capture('short-refused');
                    }
                }
            }
            // Another till takes eight units after this cashier reviewed payment.
            if(disableTracking)await db.collection('items').updateOne({name:'Croissant'},{$set:{track_inventory:false}});
            if(competingSale)await db.collection('items').updateOne({name:'Croissant'},{$inc:{available_quantity:-8}});
            const paid=page.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/sales') &&
                ['PUT','POST'].includes(r.request().method()));
            await page.click('#save_btn');
            const payment=await paid;
            console.log('Payment',payment.request().method(),payment.status());
            if(!payment.ok())console.log((await payment.json()).message);
            return payment;
        }
        let payment=await pay('payment',short);
        if(short){
            const rejected=await state('Stock changed');
            assert.equal(rejected.stock,1);
            assert.deepEqual(rejected.docs,first.docs);
            assert.equal(rejected.logs,first.logs);
            assert.equal(rejected.ledger,0);
            assert.equal(payment.status(),400);
            assert.match((await payment.json()).message,/stock changed/i);
            await page.waitForFunction(()=>!window.jQuery.active &&
                document.body.innerText.includes('Stock changed') &&
                document.querySelector('#infobar-settings-sidebar-tender-details').getBoundingClientRect().left>=innerWidth-1);
            assert.equal((await payment.json()).data.code,'held_stock_shortage');
            await page.waitForFunction(()=>[...document.querySelectorAll('#item-lists .wsk-cp-stock')]
                .some(el=>el.textContent.trim()==='1 in stock'));
            await capture('short');
            assert.equal(await page.$eval('#sales_new_items_table .cart-qty',el=>Number(el.value)),target);
            target=2;
            await quantity(target);
            await capture('corrected');
            payment=await pay('recovery');
        }
        assert.equal(payment.status(),200);
        const second=await state('Second');
        await capture('paid');
        assert.equal(second.docs.length,1);
        assert.equal(String(second.docs[0]._id),String(sale._id));
        assert.equal(second.stock,(short?2:10)-target);
        if(increase||decrease){
            assert.equal(second.logs,first.logs+1);
            assert.equal(second.docs[0].items[0].item_quantity,target);
            const {rows}=require('../../../api/src/helpers/sale-payment-summary');
            assert.deepEqual(rows(sale),[]);
            assert.deepEqual(rows(second.docs[0]),split?[{method:'Cash',amount:50},{method:'Card',amount:70}]:[{method:'Cash',amount:target*40}]);
            const delta=await db.collection('stocklogs').findOne({process:'Edit Sale'});
            assert.equal(delta.item_quantity,Math.abs(initial-target));
            assert.equal(delta.opening_balance,short?1:first.stock);
            assert.equal(delta.closing_balance,second.stock);
        }
        assert.equal(first.ledger,0);
        assert.equal(sale.partial_balance,0);
        assert.equal(first.stock,10-initial);
        assert.equal(second.ledger,0);
        assert.equal(second.docs[0].payment_status,'Paid');
        assert.notEqual(second.docs[0].sale_process,'Hold');
        assert.equal(second.docs[0].payment_pending,0);
        assert.equal(second.docs[0].sales_total,target*40);
        if(shift){
            const register=await db.collection('cashregister').findOne({});
            assert.equal(register.register_sales.length,1);
            const [entry]=register.register_sales;
            console.log('Register payment',entry.register_amount,entry.register_paymentmode,entry.multi_payment);
            assert.equal(String(entry.sales_id),String(sale._id));
            assert.equal(entry.register_amount,120);
            if(split)assert.deepEqual(entry.multi_payment,{Cash:50,Card:70});
            else assert.equal(entry.register_paymentmode,'Cash');
            await verifyFloat(db,register,split?75:145);
            if(closeShift)await closeRegister(options);
        }
        assert.deepEqual(errors,[]);
        console.log('PASS hold and resume without duplicated reservations');
    }catch(error){
        await state('Failed');
        await capture('failure');
        throw error;
    }
};

async function checkRecoveryButton(page,selector){
    const contrast=await page.$eval(selector,button=>{
        const style=getComputedStyle(button);
        const luminance=rgb=>rgb.match(/[0-9]+/g).slice(0,3).reduce((sum,n,i)=>{
            const c=Number(n)/255;
            return sum+[0.2126,0.7152,0.0722][i]*(c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4);
        },0);
        const a=luminance(style.color), b=luminance(style.backgroundColor);
        if(button.getBoundingClientRect().height<44 || style.backgroundColor.startsWith('rgba('))return 0;
        return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
    });
    console.log('Recovery contrast',selector,contrast.toFixed(2));
    assert.ok(contrast>=4.5);
}

async function modern({page,db,key,holdCase:mode,mobileScan:touch,writes,capture,errors,fixture},state){
    if(mode==='--hold-paid-history-peer')return require('./history-sync.cjs').peer({page,db,key,capture});
    const shift=mode.startsWith('--hold-settle-edit-shift');
    if(shift)assert.match(await page.$eval('header strong',el=>el.textContent),/Bakery till/);
    const editing=mode.startsWith('--hold-settle-edit');
    const shortage=mode==='--hold-settle-edit-short';
    const tracking=mode==='--hold-settle-edit-tracking';
    const down=tracking || mode==='--hold-settle-edit-down';
    const initial=down?3:1;
    let target=editing?(down?1:3):1;
    const requests=[];
    page.on('request',r=>{
        if(new URL(r.url()).pathname==='/sales/hold' && r.method()==='POST')requests.push(JSON.parse(r.postData()));
    });
    await page.focus('#product-query');
    await page.keyboard.type('5011397027414');
    await key('Enter');
    await page.waitForSelector('#hold-sale:enabled');
    if(mode==='--hold-paid-discount-sync')
        return require('./history-sync.cjs').source({page,db,touch,key,capture,fixture,state,verifyFloat,mode});
    if(mode.startsWith('--hold-paid-discount'))
        return require('./discount-correction.cjs')({page,db,touch,key,capture,fixture,state,verifyFloat,mode});
    if(mode.startsWith('--hold-paid-edit'))
        return require('./retail-correction.cjs')({page,db,touch,lost:mode.endsWith('-lost'),key,capture,errors,state,verifyFloat});
    const split=mode.startsWith('--hold-shift-split');
    const cardOnly=split && mode.endsWith('-card');
    const retrySplit=split && mode.endsWith('-retry');
    const change=split || mode.startsWith('--hold-shift-change');
    if(mode.endsWith('-wide'))await page.setViewport({width:1366,height:768});
    if(change && touch){
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.waitForSelector('#open-cart',{visible:true});
        await page.tap('#open-cart');
    }
    const redeemExchange=process.env.POSNIC_TEST_EXCHANGE_POINTS==='redeem';
    if(process.env.POSNIC_TEST_LOYALTY_RETURN){
        const buyer=await db.collection('customers').findOne({name:'Test customer'});
        await db.collection('customers').updateOne({_id:buyer._id},{$set:{'loyalty.points':20}});
        await db.collection('loyalty_config').insertOne({license:buyer.license,branch_id:buyer.branch_id,
            enabled:true,earn_points:1,earn_amount:10,min_spend:50,redeem_points:1,redeem_value:1});
    }
    if(process.env.POSNIC_TEST_EXCHANGE_CUSTOMER || process.env.POSNIC_TEST_LOYALTY_RETURN){
        const pick=async selector=>{
            await page.waitForSelector(selector,{visible:true,timeout:6000});
            if(touch)await page.tap(selector);
            else{await page.focus(selector);await key('Enter');}
        };
        await pick('#choose-customer');
        await page.type('#customer-picker input','Test');
        await pick('#customer-picker [aria-label="Test customer"]');
        await page.waitForSelector('#review:enabled');
    }
    if(down || change){
        for(let i=2;i<=3;i++){
            if(touch)await page.tap('[aria-label="Increase Croissant"]');
            else await page.click('[aria-label="Increase Croissant"]');
            await page.waitForFunction(n=>document.querySelector('output').textContent.endsWith(n+'.00'),{},i*40);
        }
    }
    if(redeemExchange){
        const choose=async selector=>{
            await page.waitForSelector(selector,{visible:true,timeout:5000});
            if(touch)await page.tap(selector);
            else{await page.focus(selector);await key('Enter');}
        };
        await choose('#points');
        await page.type('#sale-points input','10');
        await choose('#sale-points [type=submit]');
        await page.waitForFunction(()=>document.querySelector('#points-result').textContent.includes('110.00'));
        await choose('#sale-points [type=submit]');
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('110.00'));
    }
    if(touch && !change){
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.tap('#open-cart');
    }
    assert.ok(await page.$eval('#parked',b=>b.disabled));
    await capture('cart');
    async function resumeHere(selector){
        const shifts=db.collection('cashregister');
        const trigger=selector+' [role=alert] button';
        await page.waitForSelector(trigger,{visible:true});
        await page.focus(trigger);
        await key('Enter');
        await page.waitForSelector('#resume-register[open]');
        assert.ok(await page.$eval('#resume-register button',el=>el===document.activeElement));
        await capture('resume-choice');
        await key('Escape');
        await page.waitForSelector('#resume-register:not([open])');
        assert.equal((await shifts.findOne({})).lock_device_id,'other-device');
        await page.focus(trigger);
        await key('Enter');
        await key('Tab');
        assert.ok(await page.$eval('#resume-register .primary',el=>el===document.activeElement));
        const resumed=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/register-resume');
        await key('Enter');
        const result=await resumed;
        console.log('Explicit resume',result.status());
        assert.equal(result.status(),200);
        await page.waitForFunction(s=>document.querySelector(s+' [role=alert]').textContent.includes('Shift resumed'),{},selector);
        const session=await shifts.findOne({});
        assert.notEqual(session.lock_device_id,'other-device');
        assert.equal(session.opening_float,25);
        assert.equal(await shifts.countDocuments(),1);
        await capture('resumed-here');
    }
    if(mode.startsWith('--hold-shift-')){
        const shifts=db.collection('cashregister');
        const original=await shifts.findOne({});
        const posted=[];
        page.on('request',r=>{
            if(new URL(r.url()).pathname==='/sales' && r.method()==='POST')posted.push(JSON.parse(r.postData()));
        });
        if(touch)await page.tap('#review');
        else await key('F9');
        await page.waitForSelector('#cash[open]');
        assert.match(await page.$eval('#cash p',el=>el.textContent),/Bakery till/);
        await capture('tender');
        if(change){
            assert.equal(await page.$eval('#cash-given',el=>el.value),redeemExchange?'110.00':'120.00');
            if(split){
                if(touch)await page.tap('#split-toggle');
                else await key('Enter');
                await page.waitForSelector('#split-panel input',{visible:true});
                assert.equal(await page.$eval('#split-panel label',el=>el.textContent),'Card');
                await page.keyboard.type('120.01');
                assert.ok(await page.$eval('#confirm',el=>el.disabled));
                await capture('over');
                await page.keyboard.down('Control');
                await key('a');
                await page.keyboard.up('Control');
                await page.keyboard.type(cardOnly?'120':'70');
                if(cardOnly)assert.ok(await page.$eval('#change-panel',el=>el.hidden));
                else assert.equal(await page.$eval('#cash-given',el=>el.value),'50.00');
                await key('Tab');
            }else assert.ok(await page.$eval('#split-toggle',el=>el.hidden));
            for(const [value,msg,invalid] of redeemExchange?[['200','90.00',false]]:cardOnly?[]:split?[['40','Balance due · ₹10.00',true],['100','50.00',false]]:
                [['200','80.00',false],['100','Balance due · ₹20.00',true],
                ['120','Exact amount',false],['200','80.00',false]]){
                if(touch)await page.tap('#cash-given');
                await page.keyboard.down('Control');
                await key('a');
                await page.keyboard.up('Control');
                await page.keyboard.type(value);
                const result=await page.$eval('#change-result',el=>el.textContent);
                console.log('Tender',value,result);
                assert.ok(result.includes(msg));
                assert.equal(await page.$eval('#confirm',el=>el.disabled),invalid);
                if(invalid){
                    await key('Enter');
                    await page.click('#confirm');
                    assert.equal(posted.length,0);
                    assert.deepEqual(await state('Short'),{docs:[],stock:10,logs:0,ledger:0});
                    await capture('short');
                }
                if(!touch)await page.focus('#cash-given');
            }
            await capture('change');
            if(!touch){
                if(!cardOnly)await key('Tab');
                await key('Tab');
                assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
            }
        }
        if(mode.endsWith('-transfer')){
            await shifts.updateOne({},{$set:{lock_device_id:'other-device'}});
            await page.click('#confirm');
            await page.waitForFunction(()=>document.querySelector('#cash [role=alert]').textContent.includes('Resume'));
            await capture('transferred');
            assert.equal((await shifts.findOne({})).lock_device_id,'other-device');
            assert.deepEqual(await state('Rejected'),{docs:[],stock:10,logs:0,ledger:0});
            assert.equal(await page.$eval('#cancel',el=>el.disabled),false);
            await resumeHere('#cash');
            assert.equal((await shifts.findOne({})).lock_device_id,original.lock_device_id);
            assert.equal(posted.length,1);
        }
        if(split && mode.endsWith('-stale'))
            await db.collection('payment_method').updateOne({payment_field:'Card'},{$set:{enabled:false}});
        const submitted=performance.now();
        if(change && !touch)await key('Enter');
        else if(touch)await page.tap('#confirm');
        else await page.click('#confirm');
        if(split && (mode.endsWith('-stale') || mode.endsWith('-race'))){
            await page.waitForFunction(()=>document.querySelector('[role=status]').textContent.includes('Payment methods changed'));
            assert.equal(posted.length,mode.endsWith('-race')?1:0);
            assert.deepEqual(await state('Disabled'),{docs:[],stock:10,logs:0,ledger:0});
            await capture('disabled');
            console.log('PASS',mode);
            return;
        }
        if(retrySplit){
            await page.waitForFunction(()=>document.querySelector('#confirm').textContent==='Retry same sale');
            for(const id of ['#cash-given','#split-panel input','#split-toggle','#cancel'])
                assert.ok(await page.$eval(id,el=>el.disabled));
            await capture('retry');
            await db.collection('payment_method').updateOne({payment_field:'Card'},{$set:{enabled:false}});
            await page.click('#confirm');
        }
        await page.waitForFunction(split=>document.querySelector('#receipt-status').textContent.includes(split?'Sale recorded':'Sale recorded · Cash'),{},split);
        if(change){
            assert.match(await page.$eval('#receipt-status',e=>e.textContent),cardOnly?/Card .*120[.]00/:split?/Card .*70[.]00 · Change to return .*50[.]00 · Sale total .*120[.]00/:redeemExchange?/Change to return .*90[.]00 · 10 points used · 11 earned · 21 points left/:process.env.POSNIC_TEST_LOYALTY_RETURN?/Change to return .*80[.]00 · 12 earned · 32 points left · Sale total .*120[.]00/:/Change to return .*80[.]00 · Sale total .*120[.]00/);
            assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
            console.log('Confirm to next scan ms',Math.round(performance.now()-submitted),'sale POSTs',posted.length);
        }
        const result=await state('Cash');
        if(cardOnly && await page.evaluate(()=>!!window.electronAPI)){
            const events=await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events'));
            assert.deepEqual(events,[String(result.docs[0]._id),'pulse']);
            console.log('PASS opted-in after-sale drawer policy applies once to card-only sale');
        }
        assert.equal(result.docs.length,1);
        assert.equal(result.stock,change?7:9);
        assert.equal(result.logs,1);
        assert.equal(result.docs[0].cashregister_id,String(original._id));
        assert.equal(posted.length,mode.endsWith('-transfer')||retrySplit?2:1);
        assert.equal(new Set(posted.map(p=>p.idempotencyKey)).size,retrySplit?1:posted.length);
        const paid=await shifts.findOne({});
        assert.equal(paid.register_sales.length,1);
        if(split){
            const expected=cardOnly?{Card:120}:{Cash:50,Card:70};
            assert.deepEqual(result.docs[0].multi_payment,expected);
            assert.deepEqual(paid.register_sales[0].multi_payment,expected);
            const receipt=require('../../../api/src/helpers/sale-payment-summary').rows(result.docs[0]);
            assert.deepEqual(receipt,Object.entries(expected).map(([method,amount])=>({method,amount})));
            console.log('Split recorded',result.docs[0].multi_payment);
        }
        await verifyFloat(db,paid,redeemExchange?135:cardOnly?25:split?75:change?145:65);
        await capture('paid');
        if(process.env.POSNIC_TEST_EXCHANGE_POINTS)
            return require('./exchange-points.cjs')({page,db,key,capture,verifyFloat,fixture,touch,sale:result.docs[0]});
        if(process.env.POSNIC_TEST_LOYALTY_RETURN)
            return require('./loyalty-return.cjs')({page,db,key,capture,verifyFloat,touch,sale:result.docs[0]});
        if(process.env.POSNIC_TEST_EXCHANGE_CUSTOMER)
            return require('./exchange-customer.cjs')({page,db,key,capture,verifyFloat,fixture,touch,sale:result.docs[0],errors,cardOnly});
        if(['--hold-shift-split','--hold-shift-split-touch'].includes(mode)){
            if(process.env.POSNIC_TEST_SPLIT_EXCHANGE)
                return require('./card-exchange.cjs')({page,db,key,capture,verifyFloat,fixture,touch,sale:result.docs[0],errors});
            await require('./split-return.cjs')({page,db,key,capture,verifyFloat,touch,fixture,sale:result.docs[0]});
        }
        if(cardOnly&&process.env.POSNIC_TEST_CARD_EXCHANGE)
            return require('./card-exchange.cjs')({page,db,key,capture,verifyFloat,fixture,touch,sale:result.docs[0],errors});
        if(cardOnly)await require('./manual-card.cjs')({page,db,key,capture,verifyFloat,fixture,sale:result.docs[0]});
        console.log('PASS',mode);
        return;
    }
    const release=process.env.POSNIC_TEST_HOLD_ACK==='release';
    if(release){
        await page.evaluate(()=>[...document.querySelectorAll('.shelf button')].find(b=>b.textContent.includes('Danish Pastry')).click());
        await page.waitForFunction(()=>document.querySelector('.lines').textContent.includes('Danish Pastry') &&
            !document.querySelector('#hold-sale').disabled);
    }
    const language=process.env.POSNIC_TEST_HOLD_LANG;
    const labels=language?require('../../../languages/'+language+'.json'):require('../../../languages/_english.json');
    async function checkNarrow(step,selector='#park-cart'){
        if(!language)return;
        const viewport=page.viewport();
        try{
            await page.setViewport({...viewport,width:320,height:640});
            await capture(step+'-320');
            const overflow=await page.$eval(selector,dialog=>
                [dialog,...dialog.querySelectorAll('button:not([hidden]), h2, p:not([hidden]), dl, input, li, dd')]
                    .filter(el=>el.getClientRects().length && (el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().right>320 ||
                        el.getBoundingClientRect().left<0)).map(el=>el.id || el.tagName));
            assert.deepEqual(overflow,[],step);
            if(step==='restored'){
                assert.ok(await page.$eval('#desktop-order-recovery section button',button=>{
                    const rect=button.getBoundingClientRect(),dialog=button.closest('dialog').getBoundingClientRect();
                    return rect.height>=44 && rect.top>=dialog.top && rect.bottom<=dialog.bottom;
                }),'Retry visible at 320');
            }
            if(step==='review' || step==='revised' || step==='retry'){
                assert.ok(await page.$eval('#collect-held',button=>{
                    const rect=button.getBoundingClientRect(),dialog=button.closest('dialog').getBoundingClientRect();
                    return rect.height>=44 && rect.top>=dialog.top && rect.bottom<=dialog.bottom;
                }),step+' payment action visible');
            }
            if(selector!=='#park-cart')return;
            assert.ok(await page.evaluate(()=>{
                const amount=['#open-cart b','#sale-cart .total output'].map(id=>document.querySelector(id))
                    .find(el=>el?.getClientRects().length);
                if(!amount)return false;
                const range=document.createRange();
                range.selectNodeContents(amount);
                return new Set([...range.getClientRects()].map(rect=>rect.top)).size===1 &&
                    amount.scrollWidth<=amount.clientWidth+1;
            }),'cart total must stay together at 320px');
        }finally{await page.setViewport(viewport);}
    }
    const seller=mode==='--hold-settle-edit-seller';
    if(seller){
        const directory=await db.collection('settings').findOne({kind:'sales_team'});
        await page.focus('#product-query');
        await page.keyboard.sendCharacter('PNSELL1-'+directory.people[0].badge);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#seller-selection select').value==='S014');
    }
    const note=process.env.CHECK_CART_NOTES && 'Collect from desk B';
    if(note){
        await page.click('#sale-note');
        await page.waitForSelector('#note-editor[open]');
        await page.keyboard.sendCharacter(note);
        await page.click('#apply-note');
    }
    const park=()=>touch?page.tap('#hold-sale'):key('F4');
    await park();
    await page.waitForSelector('#park-cart[open]');
    await key('Escape');
    assert.equal(requests.length,0);
    await park();
    await page.waitForSelector('#park-confirm:enabled',{visible:true});
    if(seller)assert.match(await page.$eval('#hold-buyer',el=>el.textContent),/Meena/);
    assert.equal(await page.$eval('#hold-help',el=>el.textContent),labels.lang_hold_reserve);
    await capture('hold');
    await checkNarrow('hold');
    if(process.env.POSNIC_TEST_HOLD_SHORT || release){
        await db.collection('items').updateOne({name:release?'Danish Pastry':'Croissant'},{$set:{available_quantity:0}});
    }
    if(touch)await page.tap('#park-confirm');
    else await key('Enter');
    async function recoverPending(){
        await page.reload();
        await page.waitForSelector('#desktop-pending-orders',{visible:true,timeout:60000});
        await page.click('#desktop-pending-orders');
        await page.waitForSelector('#desktop-order-recovery section button',{visible:true});
        await capture('recover');
        await page.click('#desktop-order-recovery section button');
        await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden);
    }
    if(release){
        await page.waitForFunction(label=>document.querySelector('#park-confirm').textContent===label,{},labels.lang_hold_retry);
        await capture('release-retry');
        const pending=await state('Release interrupted');
        assert.equal(pending.stock,10);
        assert.equal(pending.docs.length,0);
        assert.equal(await db.collection('sale_hold_commands').countDocuments({state:'releasing'}),1);
        // Receiving stock must not turn retry of an aborted hold into a new sale.
        await db.collection('items').updateOne({name:'Danish Pastry'},{$set:{available_quantity:5}});
        if(mode==='--hold-reload')await recoverPending();
        else await key('Enter');
    }
    if(process.env.POSNIC_TEST_HOLD_SHORT || release){
        if(release && mode==='--hold-reload'){
            await capture('released');
        }else{
            await page.waitForFunction(()=>document.querySelector('#park-confirm').hidden &&
                document.activeElement.id==='stay' && !document.activeElement.disabled);
            assert.equal(await page.$eval('#park-cart [role=alert]',el=>el.textContent),labels.lang_hold_stock_short);
            assert.ok(await page.$eval('#hold-help',el=>el.hidden));
            await capture('short');
            await checkNarrow('short');
            await key('Enter');
            await page.waitForSelector('#park-cart',{hidden:true});
        }
        const short=await state('Short');
        assert.equal(short.docs.length,0);
        assert.equal(short.stock,release?10:0);
        assert.equal(short.logs,0);
        if(release){
            assert.equal(requests.length,2);
            assert.deepEqual(requests[0],requests[1]);
            assert.equal((await db.collection('items').findOne({name:'Danish Pastry'})).available_quantity,5);
            assert.deepEqual((await db.collection('items').findOne({name:'Croissant'})).extension_stock_effects,{});
        }
        assert.equal(await db.collection('sale_hold_commands').countDocuments({state:{$ne:'released'}}),0);
        const journal=await page.evaluate(()=>Object.keys(localStorage)
            .filter(k=>k.startsWith('posnic.order-journal.v1:'))
            .map(k=>JSON.parse(localStorage.getItem(k)))
            .filter(entry=>entry.payload.hold_request).map(entry=>entry.state));
        assert.deepEqual(journal,['rejected']);
        console.log('PASS unavailable hold released the request',mode);
        return;
    }
    if(['--hold-retry','--hold-reload'].includes(mode)){
        await page.waitForFunction(label=>document.querySelector('#park-confirm').textContent===label,{},labels.lang_hold_retry);
        assert.equal(await page.$eval('#park-cart [role=alert]',el=>el.textContent),labels.lang_hold_unknown);
        assert.ok(await page.$eval('#hold-help',el=>el.hidden));
        await key('Escape');
        assert.ok(await page.$eval('#park-cart',el=>el.open));
        await capture('retry');
        await checkNarrow('retry');
        if(process.env.POSNIC_TEST_HOLD_ACK==='stock'){
            const interrupted=await state('Interrupted');
            assert.equal(interrupted.stock,10-initial);
            assert.equal(interrupted.docs.length,0);
            assert.equal(interrupted.logs,0);
            assert.equal(await db.collection('sale_hold_commands').countDocuments(),1);
        }
        if(mode==='--hold-reload')await recoverPending();
        else await key('Enter');
    }
    if(mode!=='--hold-reload'){
        await page.waitForFunction(label=>document.querySelector('#receipt-status').textContent.includes(label),{},labels.lang_hold_saved);
        if(touch)await page.tap('#open-cart');
        await capture('held');
        await page.click('#parked');
        await page.waitForSelector('#parked-list div button',{visible:true});
        await capture('list');
        await checkNarrow('list','#parked-list');
    }
    const first=await state('Held');
    assert.equal(first.docs.length,1);
    const sale=first.docs[0];
    if(note)assert.equal(sale.sales_description,note);
    if(seller){
        assert.equal(sale.salesperson_credit.name,'Meena');
        assert.equal(sale.salesperson_credit.via,'badge');
        assert.equal(await page.$eval('#seller-selection select',el=>el.value),'');
    }
    assert.equal(sale.sale_process,'Hold');
    assert.deepEqual(sale.hold_initial_reservations,[
        {item_id:String(sale.items[0].item_id),quantity:initial}
    ]);
    assert.equal(sale.payment_status,'Unpaid');
    assert.equal(sale.partial_balance,0);
    assert.equal(sale.payment_pending,initial*40);
    assert.equal(first.stock,10-initial);
    if(shift){
        const session=await db.collection('cashregister').findOne({});
        assert.equal(sale.cashregister_id,String(session._id));
        assert.equal(requests[0].register_id,String(session._id));
        assert.equal(session.register_sales.length,1);
        assert.equal(session.register_sales[0].register_amount,0);
        await verifyFloat(db,session,25);
    }
    assert.equal(first.logs,1);
    if(process.env.POSNIC_TEST_HOLD_ACK==='stock'){
        assert.equal(await db.collection('sale_hold_commands').countDocuments({state:'saved'}),1);
        const item=await db.collection('items').findOne({name:'Croissant'});
        assert.deepEqual(item.extension_stock_effects,{});
    }
    assert.equal(first.ledger,0);
    assert.equal(writes(),0);
    assert.equal(requests.length,['--hold-retry','--hold-reload'].includes(mode)?2:1);
    assert.ok(requests[0].idempotencyKey);
    assert.equal(requests[0].hold_request,true);
    assert.deepEqual(requests[0],requests.at(-1));
    if(process.env.POSNIC_TEST_CANCEL_HOLD){
        return require('./cancel-hold.cjs')({page,db,capture,key,sale,labels,state,mode});
    }
    if(mode==='--hold-delete-guard'){
        const snapshot=()=>Promise.all(['sales','items','stocklogs','transaction','recycle_bin','data_change_log']
            .map(name=>db.collection(name).find().sort({_id:1}).toArray()));
        const before=await snapshot();
        for(let i=0;i<2;i++){
            const result=await page.evaluate(id=>new Promise(resolve=>window.PosnicPro.post({
                url:'sales/cancel/'+id,data:'{}',quietStatuses:[409],timeout:12000
            },()=>resolve({status:200}),xhr=>resolve({
                status:xhr.status,message:xhr.responseJSON?.message
            }))),String(sale._id));
            assert.equal(result.status,409);
            assert.match(result.message,/reserved stock/);
            assert.deepEqual(await snapshot(),before);
        }
        console.log('PASS',mode,'two rejected cancellations, original sale and stock reservation preserved');
        return;
    }
    if(mode.startsWith('--hold-change')||mode.startsWith('--hold-settle')){
        const posted=[];
        page.on('request',r=>{
            if(new URL(r.url()).pathname==='/sales/modern/hold-settle')posted.push(JSON.parse(r.postData()));
        });
        const press=async selector=>{
            if(touch)return page.tap(selector);
            for(let i=0;i<16;i++){
                if(await page.evaluate(s=>document.activeElement.matches(s),selector))return key('Enter');
                await key('Tab');
            }
            assert.fail('Unreachable '+selector);
        };
        const amount=async value=>{
            const actual=await page.$eval('#resume-hold dd',el=>el.textContent);
            const digits=actual.replace(/[٠-٩۰-۹]/g,c=>String(c.charCodeAt(0)&15)).replace(/٫/g,'.');
            assert.ok(digits.includes('₹') && digits.replace(/[^0-9.]/g,'')===value+'.00',actual);
        };
        const review=async()=>{
            await press('#parked-list div button');
            await page.waitForSelector('#resume-hold[open]');
            console.log('Review',await page.$eval('#resume-hold',el=>el.innerText));
            if(seller)assert.match(await page.$eval('#held-customer',el=>el.textContent),/Meena/);
            await capture('review');
            await checkNarrow('review','#resume-hold');
            await amount(initial*40);
            assert.equal(await page.$eval('#resume-help',el=>el.textContent),labels.lang_hold_cash_reserved);
            assert.equal(await page.$eval('#collect-held',el=>el.textContent),labels.lang_modern_confirm_cash);
            assert.ok(await page.$eval('#collect-held',el=>!el.hidden));
        };
        await review();
        await key('Escape');
        assert.equal(posted.length,0);
        await press('#parked');
        await page.waitForSelector('#parked-list div button',{visible:true});
        await review();
        async function revise(number){
            const input='#held-quantities input';
            await page.waitForSelector(input,{visible:true});
            assert.equal(await page.evaluate(()=>document.activeElement.matches('#held-quantities input')),true);
            if(language==='ar')await page.keyboard.sendCharacter(String(number).replace(/[0-9]/g,n=>String.fromCharCode(1632+Number(n))));
            else await page.keyboard.type(String(number));
            const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/hold-review');
            if(touch)await page.tap('#held-quantities [type=submit]');
            else await key('Enter');
            const result=await reply;
            if(!result.ok())console.log('Review failed',(await result.json()).message);
            assert.equal(result.status(),200);
            await page.waitForFunction(text=>document.querySelector('#resume-title').textContent===text,{},labels.lang_review_changes);
            await capture('revised-'+number);
            await amount(number*40);
            await checkNarrow('revised','#resume-hold');
            assert.ok((await page.$eval('#resume-help',el=>el.textContent)).includes(labels.lang_hold_after_cash));
            assert.deepEqual((await state('Preview')).docs,first.docs);
        }
        if(editing){
            await press('#adjust-held');
            await page.keyboard.type('0');
            await key('Enter');
            await page.waitForSelector('#held-quantities [aria-invalid=true]');
            await capture('invalid');
            const error=await page.$eval('#held-alert',el=>el.innerText);
            assert.ok([labels.lang_retail_quantity,labels.lang_retail_whole].includes(error),error);
            await checkNarrow('invalid','#resume-hold');
            await key('Escape');
            await page.waitForSelector('#adjust-held',{visible:true});
            await press('#adjust-held');
            await capture('quantities');
            if(mode==='--hold-settle-edit'){
                await page.keyboard.type('11');
                const blocked=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/hold-review');
                await key('Enter');
                assert.equal((await blocked).status(),409);
                await page.waitForFunction(()=>document.querySelector('#held-alert').textContent.includes('Stock changed'));
                await capture('unavailable');
                await revise(2);
                await press('#leave-hold');
                assert.equal(await page.$eval('#resume-hold dd',el=>el.textContent),'₹40.00');
                await press('#adjust-held');
            }
            await revise(target);
            assert.equal(posted.length,0);
            const untouched=await state('Reviewed');
            assert.equal(untouched.logs,1);
            assert.equal(untouched.stock,first.stock);
            if(shortage)await db.collection('items').updateOne({name:'Croissant'},{$inc:{available_quantity:-8}});
        }
        if(mode==='--hold-change')
            await db.collection('sales').updateOne({_id:sale._id},{$set:{sales_description:'Changed on another till'}});
        if(mode==='--hold-change-write'){
            // The isolated API lives in this fixture process. Change the sale
            // after pricing, immediately before the real conditional save.
            const repo=require('../../../api/src/repositories/sale.repository');
            const save=repo.save;
            repo.save=async function(doc){
                repo.save=save;
                await db.collection('sales').updateOne({_id:sale._id},{$set:{sales_description:'Changed on another till'}});
                return save.call(this,doc);
            };
        }
        const staleHold=shift && process.env.CHECK_SALE_CONFIRMATION==='stale-hold';
        let settlement;
        const confirm=async()=>{
            const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/hold-settle');
            await press('#collect-held');
            const response=await reply;
            const body=await response.json();
            settlement=body.data;
            console.log('Settlement HTTP',response.status(),body.message,'review',!!settlement?.register_review_required);
            return response.status();
        };
        if(tracking){
            const items=db.collection('items');
            const where={name:'Croissant'};
            await items.updateOne(where,{$set:{track_inventory:false}});
            const http=await confirm();
            const after=await state('Tracking changed');
            assert.equal(http,409);
            assert.deepEqual(after,first);
            await page.waitForFunction(()=>document.querySelector('#collect-held').hidden);
            assert.match(await page.$eval('#resume-hold [role=alert]',el=>el.textContent),/tracking/i);
            assert.equal(await page.$eval('#resume-hold dt',el=>el.textContent),'Parked total');
            await capture('tracking');
            console.log('PASS no payment or inventory change after tracking changed during review');
            await press('#leave-hold');
            await press('#parked');
            await page.waitForSelector('#parked-list div button',{visible:true});
            await press('#parked-list div button');
            await page.waitForSelector('#resume-hold[open]');
            for(const action of ['#collect-held','#adjust-held','#edit-held'])
                assert.ok(await page.$eval(action,b=>b.hidden));
            assert.match(await page.$eval('#resume-help',el=>el.textContent),/tracking/i);
            await capture('tracking-blocked');
            await key('Escape');
            await items.updateOne(where,{$set:{track_inventory:true}});
            await press('#parked');
            await page.waitForSelector('#parked-list div button',{visible:true});
            await review();
            assert.equal(await page.$eval('#resume-hold dt',el=>el.textContent),'Cash due');
            await press('#adjust-held');
            await revise(target);
        }
        if(mode.endsWith('-shift-stale')){
            const shifts=db.collection('cashregister');
            await shifts.updateOne({},{$set:{lock_device_id:'other-device'}});
            const before=await shifts.findOne({});
            assert.equal(await confirm(),409);
            await page.waitForFunction(()=>document.querySelector('#collect-held').hidden);
            assert.match(await page.$eval('#resume-hold [role=alert]',el=>el.textContent),/Register changed/);
            assert.deepEqual(await shifts.findOne({}),before);
            assert.deepEqual(await state('Rejected'),first);
            await capture('stale');
            await resumeHere('#resume-hold');
            assert.deepEqual(await state('Resumed'),first);
            assert.equal(posted.length,1);
        }
        const lostEdit=process.env.POSNIC_TEST_EDIT_ACK;
        async function restorePayment(){
            const index=posted.length;
            const {pendingRequests}=require('../../../api/src/services/held-payment-completion');
            const {ObjectId}=require('node:module').createRequire(require.resolve('../../../api/package.json'))('mongodb');
            const bill=await db.collection('sales').findOne({_id:sale._id});
            const job=bill.hold_edit_pending||await db.collection('sale_hold_commands').findOne({state:'unlocking'});
            const scope={userId:job.recovery.actor,deviceId:job.recovery.device,licenseId:bill.license,branchId:bill.branch_id};
            assert.equal((await pendingRequests(db,scope)).length,1);
            for(const field of ['branchId','licenseId','userId','deviceId'])
                assert.deepEqual(await pendingRequests(db,{...scope,[field]:String(new ObjectId())}),[]);
            console.log('PASS missing journal scope excludes other branch, license, cashier and device');
            await page.evaluate(id=>{
                const saved=Object.keys(localStorage).filter(k=>k.startsWith('posnic.order-journal.v1:')&&k.endsWith(':'+encodeURIComponent(id)));
                if(saved.length!==1)throw Error('Expected one journal entry');
                localStorage.removeItem(saved[0]);
            },posted[0].idempotencyKey);
            await page.reload();
            await page.waitForSelector('#desktop-pending-orders:not([hidden]), #receipt-status',{timeout:60000});
            assert.equal(await page.evaluate(()=>!!document.querySelector('#desktop-pending-orders:not([hidden])')),true,'Lost payment recovery must be visible');
            if(language){
                const viewport=page.viewport();
                try{
                    const menu='.topbar-mobile .menu-hamburger';
                    await page.evaluate(()=>PosnicPro.i18n.ready);
                    for(const width of [767,390,320]){
                        await page.setViewport({...viewport,width,height:640});
                        await page.waitForFunction(()=>!document.body.classList.contains('toggle-menu'));
                        await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished.catch(()=>{}))));
                        await capture('navigation-'+width);
                        const errors=await page.evaluate(()=>{
                            const bad=[];
                            const get=q=>document.querySelector(q);
                            if(get('.rightbar').clientWidth!==innerWidth)bad.push('page width');
                            if(getComputedStyle(get('.leftbar')).visibility!=='hidden')bad.push('open drawer');
                            for(const q of ['.mobile-logo','#desktop-pending-orders','#posnic-mobile-search','.topbar-mobile .menu-hamburger','.topbar-mobile .topbar-toggle-hamburger']){
                                const el=get(q),r=el.getBoundingClientRect();
                                if(r.left<0||r.right>innerWidth||r.bottom>innerHeight||!el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))bad.push(q);
                                if(q!=='.mobile-logo'&&(r.height<44||r.width<44))bad.push(q+' size');
                            }
                            return bad;
                        });
                        assert.deepEqual(errors,[],'Classic mobile navigation '+width);
                    }
                    assert.ok((await page.$eval('#desktop-pending-orders',el=>el.textContent)).includes(labels.lang_pending_submissions));
                    assert.equal(await page.$eval('#sales-text-change',el=>el.textContent),labels.lang_new_sale);
                    await checkRecoveryButton(page,'#desktop-pending-orders');
                    await page.focus(menu);
                    await key('Enter');
                    await page.waitForSelector(menu+'[aria-expanded=true]',{timeout:3000});
                    await capture('drawer-320');
                    assert.ok(await page.evaluate(()=>document.querySelector('.leftbar').getBoundingClientRect().top>=
                        document.querySelector('.topbar-mobile').getBoundingClientRect().bottom));
                    await key('Escape');
                    await page.waitForSelector(menu+'[aria-expanded=false]',{timeout:3000});
                    await page.click('.topbar-mobile .topbar-toggle-hamburger');
                    await page.waitForSelector('.topbar-mobile .topbar-toggle-hamburger[aria-expanded=true]',{timeout:3000});
                    await capture('options-320');
                    assert.ok(await page.$eval('#profilelink',el=>{
                        const r=el.getBoundingClientRect();
                        return r.height>=44 && r.x>=0 && r.right<=innerWidth &&
                            el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                    }),'Profile reachable in mobile options');
                    await key('Escape');
                    await page.click('#posnic-mobile-search');
                    await page.waitForSelector('#cmdk-overlay[open]',{timeout:3000});
                    await capture('search-320');
                    await key('Escape');
                    await page.waitForFunction(()=>!document.querySelector('#cmdk-overlay[open]'),{timeout:3000});
                    await page.click('#desktop-pending-orders');
                    await page.waitForSelector('#desktop-order-recovery[open]',{timeout:3000});
                    console.log('PASS localized recovery at 767, 390 and 320, drawer, options and search');
                }finally{await page.setViewport(viewport);}
            }else await page.click('#desktop-pending-orders');
            await page.waitForSelector('#desktop-order-recovery section button',{visible:true});
            assert.equal(posted.length,index);
            const notice=await page.$eval('#desktop-order-recovery section',el=>el.innerText);
            assert.ok(notice.includes(sale.sales_id));
            assert.ok(notice.includes(labels.lang_modern_sale_unknown));
            await checkRecoveryButton(page,'#desktop-order-recovery section button');
            await capture('restored');
            await checkNarrow('restored','#desktop-order-recovery');
            const recovered=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/hold-settle');
            await page.click('#desktop-order-recovery section button');
            const reply=await recovered;
            settlement=(await reply.json()).data;
            const status=reply.status();
            await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden);
            console.log('Recovered missing journal',lostEdit,status);
            const {items,...original}=posted[0];
            assert.ok(Number.isFinite(posted[index].attemptedAt));
            assert.deepEqual(posted[index],{...original,sale_number:sale.sales_id,attemptedAt:job.recovery.request.attemptedAt,items:items.map(({item_name,item_quantity})=>({item_name,item_quantity}))});
            assert.deepEqual(await pendingRequests(db,scope),[]);
            return status;
        }
        const lostJournal=process.env.POSNIC_TEST_LOST_HOLD==='1';
        const committed=['afterSale','afterLog','afterDrawer','afterUnlock'].includes(lostEdit);
        const syncEdit=(lostEdit==='crash'||committed) && process.env.POSNIC_GATEWAY_ROOT && require('./held-edit-sync.cjs');
        if(syncEdit)await syncEdit('held',sale);
        if(committed)require('./held-payment-crash.cjs')(lostEdit);
        else if(lostEdit==='crash')require('./held-edit-crash.cjs')();
        else if(lostEdit==='release'){
            const collection=require('../../../api/node_modules/mongodb').Collection.prototype;
            const update=collection.findOneAndUpdate;
            collection.findOneAndUpdate=async function(filter,change,...rest){
                const result=await update.call(this,filter,change,...rest);
                if(this.collectionName==='items' && change[0]?.$set?.available_quantity?.$add?.[1]===2){
                    collection.findOneAndUpdate=update;
                    console.log('Fixture interrupted after returning two units');
                    throw new Error('Release acknowledgement interrupted');
                }
                return result;
            };
        }
        else if(lostEdit){
            const items=require('../../../api/src/repositories/item.repository').prototype;
            const repo=require('../../../api/src/repositories/sale.repository');
            const receiver=lostEdit==='reserve'?items:repo;
            const method=lostEdit==='reserve'?'deductStockIfAvailable':'save';
            const original=receiver[method];
            receiver[method]=async function(...args){
                receiver[method]=original;
                const result=await original.apply(this,args);
                console.log('Fixture interrupted after',method);
                throw new Error('Acknowledgement interrupted');
            };
        }
        let http=await confirm();
        if(lostEdit){
            const interrupted=await state('Interrupted edit');
            await capture('interruption');
            assert.equal(interrupted.stock,lostEdit==='release'?9:7);
            if(lostEdit==='release'){
                const log=await db.collection('stocklogs').findOne({process:'Edit Sale'});
                assert.equal(log?.opening_balance,7);
                assert.equal(log?.closing_balance,9);
            }
            if(committed){
                assert.equal(http,500);
                assert.equal(interrupted.docs[0].payment_status,'Paid');
                assert.equal(interrupted.logs,lostEdit==='afterSale'?1:2);
                if(shift){
                    const drawer=await db.collection('cashregister').findOne({});
                    assert.equal(drawer.register_sales[0].register_amount,['afterDrawer','afterUnlock'].includes(lostEdit)?120:0);
                }
                await page.waitForFunction(text=>document.querySelector('#collect-held').textContent===text,{},labels.lang_modern_retry_sale);
                await capture('retry-edit');
                if(syncEdit)await syncEdit(lostEdit==='afterUnlock'?'publishing':'pending',sale);
                if(lostJournal)http=await restorePayment();
                else {
                    http=await confirm();
                    assert.deepEqual(posted[1],posted[0]);
                }
                assert.equal(settlement?.duplicate,true);
            }
            if(lostEdit==='reserve'||lostEdit==='crash'){
                assert.equal(interrupted.docs[0].payment_status,'Unpaid');
                assert.equal(interrupted.logs,1);
                assert.equal(http,503);
                await page.waitForFunction(text=>document.querySelector('#collect-held').textContent===text,{},labels.lang_modern_retry_sale);
                assert.equal(await page.$eval('#resume-help',el=>el.textContent),'');
                await capture('retry-edit');
                if(syncEdit)await syncEdit('pending',sale);
                const pending=interrupted.docs[0].hold_edit_pending;
                assert.ok(pending?.receipt);
                const other=await page.evaluate(body=>new Promise(resolve=>window.PosnicPro.post({
                    url:'sales/modern/hold-settle',data:JSON.stringify({...body,idempotencyKey:'competing-edit'}),
                    quietStatuses:[503],timeout:12000
                },()=>resolve(200),xhr=>resolve(xhr.status))),posted[0]);
                assert.equal(other,503);
                assert.deepEqual(await state('Competing edit refused'),interrupted);
                if(lostEdit==='crash'){
                    assert.ok(pending.until>new Date());
                    // Advance only the two test leases instead of waiting five minutes.
                    const expired={'hold_edit_pending.until':new Date(0)};
                    if(interrupted.docs[0].captain_edit_until)expired.captain_edit_until=new Date(0);
                    await db.collection('sales').updateOne({_id:sale._id},{$set:expired});
                }
                if(lostJournal)http=await restorePayment();
                else {
                    http=await confirm();
                    assert.deepEqual(posted[2],posted[0]);
                }
            }
        }
        if(tracking){
            assert.equal(posted.length,2);
            assert.notEqual(posted[0].idempotencyKey,posted[1].idempotencyKey);
        }
        if(shortage){
            assert.equal(http,409);
            await page.waitForSelector('#held-quantities input',{visible:true});
            await capture('short');
            const unchanged=await state('Short');
            assert.deepEqual(unchanged.docs,first.docs);
            assert.equal(unchanged.stock,1);
            target=2;
            await revise(target);
            http=await confirm();
            assert.notEqual(posted[0].idempotencyKey,posted[1].idempotencyKey);
        }
        if(mode.startsWith('--hold-change')){
            assert.equal(http,409);
            await page.waitForFunction(()=>document.querySelector('#collect-held').hidden);
            const changed=await state('Changed');
            assert.equal(changed.docs[0].payment_status,'Unpaid');
            assert.equal(changed.docs[0].sales_description,'Changed on another till');
            assert.equal(changed.stock,9);
            await capture('conflict');
        }else{
            if(mode.endsWith('-retry')||mode.endsWith('-reload')){
                assert.equal(http,503);
                await page.waitForFunction(text=>document.querySelector('#collect-held').textContent===text,{},labels.lang_modern_retry_sale);
                assert.equal(await page.$eval('#held-alert',el=>el.textContent),labels.lang_modern_sale_unknown);
                assert.equal(await page.$eval('#resume-hold dt',el=>el.textContent),labels.lang_sale_total);
                assert.equal(await page.$eval('#resume-help',el=>el.textContent),'');
                assert.ok(await page.evaluate(()=>document.activeElement.id==='collect-held' &&
                    [...document.querySelectorAll('#resume-hold button')].filter(b=>b.offsetWidth).length===1));
                await checkNarrow('retry','#resume-hold');
                await key('Escape');
                await capture('retry-payment');
                if(shift)await db.collection('cashregister').updateOne({},{$set:{lock_device_id:'other-device'}});
                if(mode.endsWith('-reload')){
                    await page.reload();
                    await page.waitForSelector('#desktop-pending-orders',{visible:true,timeout:60000});
                    if(shift){
                        await page.waitForSelector('#salesRegisterModal.show #register-pending-orders',{visible:true});
                        await capture('picker');
                        await checkRecoveryButton(page,'#register-pending-orders');
                        await page.focus('#register-pending-orders');
                        await key('Enter');
                    }else await page.click('#desktop-pending-orders');
                    await page.waitForSelector('#desktop-order-recovery section button',{visible:true});
                    await capture('recover-payment');
                    await checkRecoveryButton(page,'#desktop-order-recovery section button');
                    const recovered=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/hold-settle');
                    await page.click('#desktop-order-recovery section button');
                    settlement=(await (await recovered).json()).data;
                    console.log('Recovery duplicate',settlement?.duplicate,'drawer review',!!settlement?.register_review_required);
                    await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden);
                    await capture('recovered');
                    const result=await page.$eval('#desktop-order-recovery',el=>el.innerText);
                    console.log('Recovery dialog',result);
                    assert.equal(settlement.duplicate,true);
                    const pack=require('../../../languages/_english.json');
                    assert.equal(result.includes(pack.lang_register_sale_review),staleHold);
                    if(staleHold) {
                        assert.ok(result.includes(sale.sales_id));
                        assert.ok(await page.evaluate(()=>document.activeElement.matches('#desktop-order-recovery [role=alert]')));
                    }
                    if(shift) {
                        assert.equal(await db.collection('cashregister').countDocuments(),1);
                        assert.equal(await page.$eval('#register-pending-orders',el=>el.hidden),true);
                        if(staleHold){
                            assert.equal(await page.$eval('#desktop-recovery-title',el=>el.innerText),pack.lang_submission_saved);
                            const viewport=page.viewport();
                            try{
                                await page.setViewport({...viewport,width:320,height:640});
                                await capture('recovered-320');
                                await checkRecoveryButton(page,'#desktop-order-recovery > button');
                                assert.ok(await page.$eval('#desktop-order-recovery',el=>{
                                    const rect=el.getBoundingClientRect();
                                    return rect.left>=0 && rect.right<=innerWidth && el.scrollWidth<=el.clientWidth+1;
                                }));
                            }finally{await page.setViewport(viewport);}
                        }
                        await key('Escape');
                        await page.waitForFunction(()=>document.activeElement.id==='sales_choose_register_model');
                        await capture('back-to-register');
                    }
                }else assert.equal(await confirm(),200);
                assert.deepEqual(posted[1],posted[0]);
            }else assert.equal(http,200);
            if(!lostJournal&&!mode.endsWith('-reload'))await page.waitForFunction((number,paid)=>{
                const text=document.querySelector('#receipt-status').textContent;
                return text.includes(paid) && text.includes(number);
            },{},sale.sales_id,labels.lang_paid);
            const final=await state('Paid');
            if(seller){
                assert.deepEqual(final.docs[0].salesperson_credit,sale.salesperson_credit);
                console.log('PASS badge seller retained on hold, review, quantity edit and payment');
            }
            assert.equal(final.docs.length,1);
            assert.equal(String(final.docs[0]._id),String(sale._id));
            assert.equal(final.docs[0].payment_status,'Paid');
            if(note)assert.equal(final.docs[0].sales_description,note);
            assert.equal(final.docs[0].payment_pending,0);
            assert.equal(final.docs[0].partial_balance,target*40);
            assert.equal(final.docs[0].multi_payment.Cash,target*40);
            assert.ok(final.docs[0].hold_settlement_id);
            assert.equal(final.docs[0].hold_edit_pending,undefined);
            if(committed){
                assert.equal(await db.collection('sale_hold_commands').countDocuments({state:'unlocking'}),0);
                for(const lane of ['cashregister','stocklogs'])
                    assert.equal(await db.collection(lane).countDocuments({'hold_projection_locks.0':{$exists:true}}),0);
            }
            if(syncEdit)await syncEdit('paid',sale);
            assert.deepEqual(final.docs[0].hold_initial_reservations,sale.hold_initial_reservations);
            assert.equal(final.docs[0].idempotency_key,sale.idempotency_key);
            if(!editing)assert.deepEqual(final.docs[0].items,sale.items);
            assert.equal(final.docs[0].items[0].item_quantity,target);
            assert.equal(final.docs[0].sales_total,target*40);
            assert.equal(final.docs[0].items[0].total_amount,target*40);
            assert.equal(final.logs,editing?2:1);
            assert.equal(final.stock,(shortage?2:10)-target);
            if(shift){
                const session=await db.collection('cashregister').findOne({});
                if(mode.endsWith('-retry'))assert.equal(session.lock_device_id,'other-device');
                assert.equal(final.docs[0].cashregister_id,String(session._id));
                assert.equal(session.register_sales.length,1);
                assert.equal(String(session.register_sales[0].sales_id),String(sale._id));
                const row=session.register_sales[0];
                console.log('Held drawer',session.register_status,row.register_amount,row.register_paymentmode,row.multi_payment);
                assert.equal(row.register_amount,staleHold?0:120);
                if(mode.endsWith('-retry'))assert.equal(settlement.duplicate,true);
                await capture('paid-register');
                assert.equal(!!settlement.register_review_required,staleHold);
                if(staleHold) {
                    assert.equal(session.register_status,'Closed');
                    const pack=labels;
                    if(!mode.endsWith('-reload'))
                        assert.ok((await page.$eval('#receipt-status',el=>el.textContent)).includes(pack.lang_register_sale_review));
                } else await verifyFloat(db,session,145);
            }
            assert.equal(final.ledger,0);
            if(mode==='--hold-settle-touch' && await page.evaluate(()=>!!window.electronAPI)){
                const events=await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events'));
                assert.deepEqual(events,[String(final.docs[0]._id),'pulse']);
                await page.waitForSelector('#receipt-status button:enabled');
                const jobs=await page.evaluate(()=>electronAPI.preferences.get('test-print-jobs'));
                assert.deepEqual(jobs.map(job=>job.options.printerName),['Counter','Office']);
                assert.deepEqual(jobs.map(job=>job.options.copies),[1,2]);
                console.log('PASS no pulse while parked, one after settlement and configured copies on both queues');
            }
            await capture('paid');
        }
    }
    if(mode==='--hold-modern'){
        await page.click('#parked-list div button');
        await page.waitForSelector('#edit-held',{visible:true});
        await page.click('#edit-held');
        await page.waitForFunction(()=>Number(document.querySelector('#sales_new_items_table .cart-qty')?.value)===1 && !window.jQuery.active,{timeout:60000});
        await capture('resumed');
        await key('F9');
        await page.waitForFunction(()=>document.querySelector('#save_btn:enabled')?.offsetWidth && !window.jQuery(':animated').length);
        await capture('payment');
        const done=page.waitForResponse(r=>new URL(r.url()).pathname.startsWith('/sales') && r.request().method()==='PUT');
        await page.click('#save_btn');
        assert.equal((await done).status(),200);
        const second=await state('Settled');
        assert.equal(second.docs.length,1);
        assert.equal(String(second.docs[0]._id),String(sale._id));
        assert.equal(second.docs[0].payment_status,'Paid');
        assert.equal(second.stock,9);
        assert.equal(second.logs,1);
        await capture('paid');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',mode);
}

exports.verifyFloat=verifyFloat;
async function verifyFloat(db,session,expected){
    const Repository=require('../../../api/src/repositories/register.repository');
    const Register=require('../../../api/src/models/register.model');
    const model=new Register();
    model.branchId=session.branch_id;
    model.licenseId=session.license;
    model.getCollection=async()=>db.collection('cashregister');
    const repository=new Repository(model);
    const report=await repository.cashRegisterOpenManualModel(String(session.register_id));
    assert.equal(report.data.paymentTally.Cash,expected);
    assert.equal(repository._expectedCashAtClose(session),expected);
    console.log('Live tally and expected cash at close',expected);
    return report.data.paymentTally;
}

async function closeRegister({page,db,capture,holdCase,fixture}) {
    const delayed=holdCase==='--hold-register-interrupt-classic';
    const lost=holdCase==='--hold-register-lost-classic';
    const disconnected=holdCase==='--hold-register-disconnect-classic';
    const zero=disconnected || delayed || lost || holdCase==='--hold-register-zero-classic';
    const counts=[];
    page.on('request',r=>{
        if(new URL(r.url()).pathname==='/registers/registerCountedAmount')counts.push(r.method());
    });
    const text=selector=>page.$eval(selector,el=>el.textContent.trim());
    const response=path=>page.waitForResponse(r=>new URL(r.url()).pathname==='/registers/'+path);
    await page.waitForFunction(()=>!window.jQuery.active && location.hash.includes('sales'));
    if(disconnected)await page.evaluate(()=>db.currentregister.delete('1'));
    await page.evaluate(()=>{
        window.registerJobs=[];
        location.hash='/registers';
    });
    await page.waitForSelector('#register_overview_body tr',{visible:true});
    await page.waitForSelector('#register_cloeButton:enabled',{visible:true});
    await capture('overview');
    assert.equal(await text('#expected_cash_amount'),'145.00');
    assert.equal(await text('#counted_cash_amount'),'—');
    assert.equal(await text('#diffrent_cash_amount'),'—');
    if(disconnected){
        await page.tap('#counted_cash_amount');
        const editor='.editable-container input:enabled';
        await page.waitForSelector(editor,{visible:true});
        await page.type(editor,'0');
        await page.keyboard.press('Enter');
        await page.waitForSelector('.register-count-error button',{visible:true});
        assert.equal(await page.$eval('#register_cloeButton',el=>el.disabled),true);
        await capture('disconnected');
        await page.tap('.register-count-error button');
        await page.waitForSelector('#register_cloeButton:enabled',{visible:true});
        assert.equal(await text('#counted_cash_amount'),'—');
        assert.equal(await text('#diffrent_cash_amount'),'—');
        assert.deepEqual((await db.collection('cashregister').findOne({})).countedAmount,[]);
        await capture('no-count');
        assert.deepEqual(counts,['POST']);
    }
    if(zero){
        await page.click('#counted_cash_amount');
        const editor='.editable-container input:enabled';
        await page.waitForSelector(editor,{visible:true});
        await page.click(editor,{clickCount:3});
        await page.keyboard.type('0');
        const saved=response('registerCountedAmount');
        await page.keyboard.press('Enter');
        if(delayed){
            try{
                await page.waitForFunction(()=>!document.querySelector('.editable-container input:enabled'));
                assert.ok(fixture.pendingCount);
                const disabled=await page.$eval('#register_cloeButton',el=>el.disabled);
                console.log('Close blocked during save',disabled);
                await capture('saving');
                assert.equal(disabled,true);
                await page.click('#register_cloeButton');
                assert.equal((await db.collection('cashregister').findOne({})).register_status,'Opened');
            }finally{
                await fixture.pendingCount?.continue();
            }
        }
        assert.equal((await saved).status(),lost?503:200);
        if(lost){
            await page.waitForSelector('.register-count-error button',{visible:true});
            assert.equal(await page.$eval('#register_cloeButton',el=>el.disabled),true);
            await page.waitForFunction(()=>document.activeElement.matches('.register-count-error button'));
            await capture('uncertain');
            await countThemes(page,capture);
            await page.focus('.register-count-error button');
            await page.keyboard.press('Enter');
            await page.waitForSelector('#register_cloeButton:enabled',{visible:true});
            assert.equal(await page.evaluate(()=>document.activeElement.id),'counted_cash_amount');
            await capture('recovered');
        }
        assert.deepEqual(counts,disconnected?['POST','POST']:['POST']);
        await page.waitForFunction(()=>document.querySelector('#diffrent_cash_amount').textContent==='-145.00');
    }
    for(const width of [1366,1024]){
        await page.setViewport({width,height:768,hasTouch:disconnected});
        await page.$eval('#payment_tally_tbody',el=>el.scrollIntoView({block:'center'}));
        await capture('tally-'+width);
        const overflow=await page.$eval('#payment_tally_tbody',el=>{
            const box=el.closest('.table-responsive');
            return box.scrollWidth-box.clientWidth;
        });
        assert.ok(overflow<=1,'Tally overflows by '+overflow+' at '+width);
    }
    await page.$eval('#register_cloeButton',el=>el.scrollIntoView({block:'center'}));
    await capture('close-review');
    const closed=response('registerClose');
    await page.click('#register_cloeButton');
    assert.equal((await closed).status(),200);
    const session=await db.collection('cashregister').findOne({});
    assert.equal(session.register_status,'Closed');
    assert.equal(session.closing_expected,145);
    assert.equal(session.closing_counted,zero?0:null);
    assert.equal(session.over_short,zero?-145:null);
    await page.waitForFunction(()=>window.registerJobs.length>0 && !window.jQuery.active);
    const jobs=await page.evaluate(()=>window.registerJobs);
    assert.equal(jobs.length,1);
    const line=jobs[0].split('\n').find(row=>row.includes('145.00'));
    console.log('Register summary print request',line);
    assert.match(line,zero?/145\.00\s+0(?:\.00)?\s+-145\.00/:/145\.00\s+—\s+—/);
    await capture('closed');
}

async function countThemes(page,capture){
    const empty='#print_tills_body td[colspan] bdi';
    await page.waitForSelector(empty,{visible:true});
    async function direction(expected){
        const result=await page.$eval(empty,node=>{
            const text=document.createTreeWalker(node,NodeFilter.SHOW_TEXT).nextNode();
            const glyph=i=>{
                const range=document.createRange();
                range.setStart(text,i);
                range.setEnd(text,i+1);
                return range.getBoundingClientRect().left;
            };
            const last=text.length-1;
            if(text.data[last]!=='.')throw Error('Expected terminal period');
            return [getComputedStyle(node).direction,glyph(last)>glyph(last-1)?'ltr':'rtl'];
        });
        assert.deepEqual(result,[expected,expected]);
    }
    const themes=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    for(const preset of [...themes,'custom']){
        const ratio=await page.evaluate(async preset=>{
            document.documentElement.dir=preset==='custom'?'rtl':'ltr';
            PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            const box=document.querySelector('.register-count-error');
            await document.fonts.ready;
            await Promise.all(document.getAnimations().filter(a=>a instanceof CSSTransition)
                .map(a=>a.finished.catch(()=>{})));
            box.scrollIntoView({block:'center'});
            const table=document.querySelector('#payment_tally_tbody').closest('.table-responsive');
            if(table.scrollWidth>table.clientWidth+1)throw Error(preset+' clipped tally');
            if(getComputedStyle(box.querySelector('bdi')).direction!=='ltr')throw Error(preset+' English fallback direction');
            const luminance=value=>value.match(/[\d.]+/g).slice(0,3).reduce((sum,channel,i)=>{
                const n=Number(channel)/255;
                return sum+[.2126,.7152,.0722][i]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
            },0);
            const button=box.querySelector('button');
            if(document.activeElement!==button)throw Error(preset+' lost recovery focus');
            if(button.offsetHeight<44)throw Error(preset+' small target '+button.offsetHeight);
            if(getComputedStyle(button).outlineStyle==='none')throw Error(preset+' no focus outline');
            return Math.min(...[box,button].map(el=>{
                const css=getComputedStyle(el);
                if(el.scrollWidth>el.clientWidth+1)throw Error(preset+' overflow on '+el.tagName);
                if(css.backgroundColor==='rgba(0, 0, 0, 0)')throw Error(preset+' transparent '+el.tagName);
                const fg=luminance(css.color),bg=luminance(css.backgroundColor);
                return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
            }));
        },preset);
        await direction('ltr');
        console.log('Count recovery',preset,ratio.toFixed(2));
        assert.ok(ratio>=4.5,preset+' focus, fit, contrast and target');
        if(['github','dark','custom'].includes(preset))await capture('count-'+preset);
        if(preset==='custom'){
            const english=await page.$eval(empty,node=>node.textContent);
            const setLabel=value=>page.$eval(empty,(node,label)=>{
                document.createTreeWalker(node,NodeFilter.SHOW_TEXT).nextNode().data=label;
            },value);
            await setLabel(require('../../../languages/ar.json').lang_print_tills_none);
            await direction('rtl');
            await capture('count-arabic');
            await setLabel(english);
            await direction('ltr');
            console.log('PASS print till punctuation in RTL with Arabic and English labels');
        }
    }
    await page.evaluate(()=>{
        document.documentElement.dir='ltr';
        PosnicPro.themeManager.applyTheme({preset:'github',overrides:{}});
    });
}
