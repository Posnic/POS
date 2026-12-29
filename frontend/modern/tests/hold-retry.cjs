const assert=require('node:assert/strict');
module.exports=async(page,{db},reload=false)=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(await db.collection('branches').countDocuments({branch_name:'Test Bakery'}),1);
    const sales=db.collection('sales'), stock=db.collection('items');
    assert.equal(await sales.countDocuments(),0);
    const reduce=process.argv.includes('--held-reduce');
    const starting=reduce?3:1;
    const barcode='8123000001199';
    await stock.updateOne({name:'Croissant'},{$set:{barcodes:[barcode]}});
    const initial=await stock.findOne({name:'Croissant'});
    await page.setViewport({width:1366,height:768});
    await page.goto(origin+'/public/keyboard-sale.html',{waitUntil:'domcontentloaded'});
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:35000});
    const snap=name=>process.env.BOARD&&page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    const scan=async value=>{
        await page.focus('#product-query');
        await page.keyboard.type(value);
        await page.keyboard.press('Enter');
    };
    const channel=await page.createCDPSession(), attempts=[];
    let paid=0;
    page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/sales')paid++;});
    const dropCash=process.argv.includes('--lost-held-cash');
    let dropped=false;
    await channel.send('Fetch.enable',{patterns:[{urlPattern:'*/sales/hold',requestStage:'Response'},
        ...(dropCash?[{urlPattern:'*/sales/keyboard-held-cash/*',requestStage:'Response'}]:[])]});
    channel.on('Fetch.requestPaused',async({requestId,request,responseStatusCode})=>{
        if(dropCash && responseStatusCode===200 && request.method==='POST' &&
            new URL(request.url).pathname.startsWith('/sales/keyboard-held-cash/')){
            dropped=true;
            return channel.send('Fetch.failRequest',{requestId,errorReason:'ConnectionClosed'});
        }
        if(request.method==='POST' && new URL(request.url).pathname==='/sales/hold'){
            attempts.push({payload:JSON.parse(request.postData),status:responseStatusCode});
            console.log('STATE hold status',responseStatusCode);
            if(attempts.length===1 && responseStatusCode===200)
                return channel.send('Fetch.failRequest',{requestId,errorReason:'ConnectionClosed'});
        }
        await channel.send('Fetch.continueRequest',{requestId});
    });
    let restoreRoster;
    try{
        await wait('#product-query');
        await page.select('.layout-choice','keyboard');
        await scan('PNSELL1-00000000-0000-4000-8000-000000000154');
        await wait('.seller-trigger.assigned');
        for(let i=0;i<starting;i++)await scan(barcode);
        await wait('#hold-sale:not(:disabled)');
        await page.keyboard.press('F4');
        await wait('#park-cart[open]');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#park-cart[open]',{hidden:true});
        assert.equal(attempts.length,0);
        const hint=()=>page.$eval('#hold-sale',el=>[el.querySelector('kbd')?.textContent,el.getAttribute('aria-keyshortcuts')]);
        assert.deepEqual(await hint(),['F4','F4']);
        await page.click('#open-guide');
        await page.click('#edit-keys');
        await page.click('#key-action');
        await page.keyboard.type('hold');
        await page.keyboard.press('Enter');
        assert.equal(await page.$eval('#key-action',el=>el.textContent),'Hold sale');
        await page.focus('#key-choice');
        // Basket search owns Alt+J. Reject the conflict before assigning Hold.
        await page.keyboard.down('Alt');
        await page.keyboard.press('j');
        await page.keyboard.up('Alt');
        assert.equal(await page.$eval('#key-save',el=>el.disabled),true);
        const remapped=async()=>{
            await page.keyboard.down('Control');
            await page.keyboard.down('Shift');
            await page.keyboard.press('F6');
            await page.keyboard.up('Shift');
            await page.keyboard.up('Control');
        };
        await remapped();
        await page.click('#key-save');
        await page.keyboard.press('Escape');
        assert.deepEqual(await hint(),['Ctrl+Shift+F6','Control+Shift+F6']);
        await page.focus('#product-query');
        await page.keyboard.press('F4');
        assert.equal(await page.$('#park-cart[open]'),null);
        await snap('remapped');
        await remapped();
        await wait('#park-cart[open]');
        await snap('confirm');
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.querySelector('#park-cart [role=alert]').textContent.length>0,{timeout:30000});
        assert.equal(attempts.length,1);
        assert.equal(attempts[0].status,200);
        const held=await sales.findOne({});
        assert.equal(held.sale_process,'Hold');
        assert.equal(held.payment_status,'Unpaid');
        assert.equal(Number(held.sales_total),starting*Number(initial.selling_price));
        assert.equal(held.salesperson_credit?.code,'S014');
        assert.equal(held.salesperson_credit?.via,'badge');
        const after=await stock.findOne({_id:initial._id});
        console.log('STATE held',held.sale_process,held.payment_status,held.sales_total,initial.available_quantity,after.available_quantity);
        assert.equal(after.available_quantity,initial.available_quantity-starting);
        for(let i=0;i<4;i++){
            await page.keyboard.press('Escape');
            await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,60)));
            assert.ok(await page.$('#park-cart[open] #park-confirm:enabled'));
            assert.equal(await page.evaluate(()=>document.activeElement.id),'park-confirm');
        }
        console.log('Escape before submission and repeated Escape during recovery passed');
        await snap('retry');
        if(reload){
            await page.reload({waitUntil:'domcontentloaded'});
            await wait('.sale-recovery [data-sale-entry]');
            await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:60000}),
                page.click('.sale-recovery [data-sale-entry]')]);
            const retry='#desktop-order-recovery[open] section button';
            await wait(retry);
            assert.match(await page.$eval('#desktop-order-recovery h5',el=>el.innerText),/hold sale/i);
            await snap('recovery');
            await page.focus(retry);
        }
        await page.keyboard.press('Enter');
        await page.waitForSelector(reload?'#desktop-order-recovery section button':'#park-cart[open]',{hidden:true,timeout:30000});
        assert.equal(attempts.length,2);
        assert.deepEqual(attempts[0],attempts[1]);
        assert.equal(paid,0);
        assert.equal(await sales.countDocuments(),1);
        assert.deepEqual(await sales.findOne({}),held);
        assert.deepEqual(await stock.findOne({_id:initial._id}),after);
        if(reload){
            await wait('#recovery-new-sale:focus');
            assert.equal(await page.$eval('#desktop-recovery-title',el=>el.textContent),'Sale held');
            assert.equal(await page.$('#recovered-sale-number'),null);
            await snap('held-confirmed');
            await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.click('#recovery-new-sale')]);
            await wait('#product-query:focus');
            await page.click('#parked');
            await wait('#parked-list div button');
            assert.equal(paid,0);
            assert.equal(attempts.length,2);
            assert.deepEqual(await sales.findOne({}),held);
            await snap('held-after-return');
            console.log('Unpaid hold recovery after reload passed');
            return;
        }
        await page.waitForFunction(()=>document.activeElement.id==='product-query');
        await page.click('#parked');
        await wait('#parked-list div button');
        await snap('held');
        console.log('Held retry passed');
        if(process.argv.includes('--hold-cash')){
            const inspect='#parked-list div button[aria-haspopup]';
            const preview=page.waitForResponse(r=>new URL(r.url()).searchParams.get('holdId')===String(held._id));
            await page.click(inspect);
            const [snapshot]=JSON.parse((await (await preview).json()).data);
            assert.equal(snapshot.seller_name,held.salesperson_credit.name);
            assert.deepEqual(Object.keys(snapshot).filter(k=>/seller|salesperson|badge|commission/.test(k)),['seller_name']);
            await wait('#leave-hold:focus');
            assert.ok(await page.$eval('#held-customer',(el,name)=>el.textContent.includes(name),held.salesperson_credit.name));
            console.log('Parked seller name visible without roster details');
            await snap('review');
            assert.ok(await page.$('#collect-held:not([hidden])'),JSON.stringify([held.currencyCode,held.currencyDigits,held.idempotency_key?.length]));
            const registers=db.collection('cashregister');
            const shift=await registers.findOne({register_status:'Opened'});
            if(process.argv.includes('--shift-roundtrip'))assert.ok(shift);
            if(process.argv.includes('--held-counts')){
                assert.equal(snapshot.cashReview.editCounts,true);
                const input={expectedBranch:String(held.branch_id),expectedUser:String(held.created_by_id),
                    revision:held.updated_date.toISOString(),currency:held.currencyCode,digits:held.currencyDigits,
                    total:held.sales_total,quantities:[2],...(shift?{register_id:String(shift._id)}:{})};
                const send=(action,overrides)=>page.evaluate(({url,data})=>new Promise(resolve=>window.PosnicPro.post({
                    url,data:JSON.stringify(data),quietStatuses:[400,409]
                },()=>resolve(200),xhr=>resolve(xhr.status))),
                {url:'sales/keyboard-held-'+action+'/'+held._id,data:{...input,...overrides}});
                for(const quantities of [[],[0],[1.5],[2,3],['2'],[100001],null])
                    assert.equal(await send('counts',{quantities}),409);
                assert.equal(await send('counts',{revision:'stale'}),409);
                assert.equal(await send('counts',{digits:3}),409);
                assert.equal(await send('counts',{currency:'USD'}),409);
                assert.equal(await send('counts',{expectedBranch:String(initial._id)}),409);
                assert.equal(await send('cash',{received:100}),409);
                assert.equal(await send('cash',{total:80,received:79}),409);
                assert.equal(await send('cash',{total:80}),409);
                if(reduce)await page.setViewport({width:390,height:700});
                assert.deepEqual(await sales.findOne({}),held);
                if(shift)assert.deepEqual(await registers.findOne({_id:shift._id}),shift);
                const press=key=>page.keyboard.press(key);
                await page.click('#adjust-held');
                await wait('#held-qty-0:focus');
                await page.keyboard.type('1.5');
                await press('Enter');
                await wait('#held-qty-0[aria-invalid=true]');
                await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
                await page.keyboard.type('3');
                await press('-');
                assert.equal(await page.$eval('#held-qty-0',el=>el.value),'2');
                await snap('quantities');
                await press('Escape');
                await wait('#adjust-held:focus');
                await press('Enter');
                await wait('#held-qty-0:focus');
                assert.equal(await page.$eval('#held-qty-0',el=>el.value),String(starting));
                await press(reduce?'-':'+');
                await press('Enter');
                await wait('#held-given:focus');
                assert.equal(await page.$eval('#held-given',el=>el.value),'');
                assert.equal(await sales.countDocuments(),1);
                assert.deepEqual(await sales.findOne({}),held);
                assert.deepEqual(await stock.findOne({_id:initial._id}),after);
                await page.click('#leave-hold');
                await wait('#adjust-held:focus');
                assert.equal(await page.$eval('#held-given',el=>el.value),held.sales_total.toFixed(2));
                await press('Enter');
                await wait('#held-qty-0:focus');
                await page.click('#held-quantities .held-count-row button:'+(reduce?'first-of-type':'last-child'));
                await page.click('#held-quantities [type=submit]');
                await wait('#held-given:focus');
                await page.keyboard.type('100');
                await snap('revised');
                await press('Enter');
                await wait('#collect-held:focus');
                const response=page.waitForResponse(r=>r.url().includes('/sales/keyboard-held-cash/'));
                await press('Enter');
                const payment=await response;
                console.log('Count payment',payment.status());
                assert.equal(payment.status(),200);
                await wait('#product-query:focus');
                const result=await sales.findOne({_id:held._id});
                assert.equal(await sales.countDocuments(),1);
                assert.equal(result.sales_total,80);
                assert.equal(result.payment_status,'Paid');
                assert.equal(result.items[0].item_quantity,2);
                assert.equal(result.change_due,20);
                assert.equal(result.salesperson_credit.code,'S014');
                assert.equal((await stock.findOne({_id:initial._id})).available_quantity,initial.available_quantity-2);
                if(shift){
                    const register=await registers.findOne({_id:shift._id});
                    const rows=register.register_sales.filter(row=>String(row.sales_id)===String(held._id));
                    assert.equal(rows.length,1);
                    assert.equal(rows[0].register_amount,80);
                    assert.equal(register.parked_checkout_locks?.length||0,0);
                    console.log('Revised payment posted once to open register');
                }
                assert.equal(await send('cash',{total:80,received:100}),409);
                assert.deepEqual(await sales.findOne({_id:held._id}),result);
                console.log('Held quantity edit passed, correct stock, seller and change');
                return;
            }
            if(process.argv.includes('--held-change')){
                await require('./denominations.cjs').checkEmpty(page,'#held-given','#held-count','#collect-held');
                assert.deepEqual(await sales.findOne({}),held);
                const input={expectedBranch:String(held.branch_id),expectedUser:String(held.created_by_id),
                    revision:held.updated_date.toISOString(),currency:held.currencyCode,digits:held.currencyDigits,
                    total:held.sales_total,...(shift?{register_id:String(shift._id)}:{})};
                for(const received of [39.99,40.001,null,'100']){
                    const status=await page.evaluate(({url,data})=>new Promise(resolve=>window.PosnicPro.post({
                        url,data:JSON.stringify(data),quietStatuses:[400,409]
                    },()=>resolve(200),xhr=>resolve(xhr.status))),
                    {url:'sales/keyboard-held-cash/'+held._id,data:{...input,received}});
                    assert.equal(status,409);
                }
                assert.deepEqual(await sales.findOne({}),held);
                if(shift)assert.deepEqual(await registers.findOne({_id:shift._id}),shift);
                console.log('STATE invalid amount and short cash refused before settlement');
            }
            let attempts=0;
            page.on('request',r=>{if(r.url().includes('/sales/keyboard-held-cash/'))attempts++});
            const submit=async()=>{
                const response=page.waitForResponse(r=>r.url().includes('/sales/keyboard-held-cash/'));
                await page.focus('#collect-held');
                await page.keyboard.press('Enter');
                await page.$eval('#collect-held',button=>button.click());
                const result=await response;
                console.log('STATE cash',result.status(),(await result.json().catch(()=>({}))).message);
                return result.status();
            };
            if(process.argv.includes('--held-seller-rejected')){
                const correct=process.argv.includes('--correct-seller');
                if(correct)restoreRoster=await require('./large-roster.cjs').expand(db);
                const settings=db.collection('settings');
                const team=await settings.findOne({kind:'sales_team',branch_id:held.branch_id});
                if(correct){
                    await module.exports.checkReassignment(page,sales,held,team,snap);
                    assert.equal(attempts,0);
                }
                const index=team.people.findIndex(person=>person.id===held.salesperson_credit.id && person.active);
                assert.ok(index>=0);
                const field='people.'+index+'.active';
                const filter={_id:team._id,revision:team.revision,['people.'+index+'.id']:held.salesperson_credit.id};
                assert.equal((await settings.updateOne({...filter,[field]:true},{$set:{[field]:false}})).modifiedCount,1);
                try{
                    const status=await submit();
                    await wait('#leave-hold:focus');
                    console.log('STATE seller rejection',await page.$eval('#held-alert',el=>el.textContent));
                    await snap('seller-refusal');
                    assert.equal(status,409);
                    assert.match(await page.$eval('#held-alert',el=>el.textContent),/salesperson/i);
                    assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('posnic.parked.cash.v1'))),false);
                    await page.click('#leave-hold');
                    await wait('#parked-list input:focus');
                    await wait(inspect);
                    await page.click(inspect);
                    await wait('#edit-held:not([hidden])');
                    assert.ok(await page.$('#collect-held[hidden]'));
                    await snap('seller-edit');
                    assert.equal(attempts,1);
                    assert.deepEqual(await sales.findOne({}),held);
                    assert.deepEqual(await stock.findOne({_id:initial._id}),after);
                    if(shift)assert.deepEqual(await registers.findOne({_id:shift._id}),shift);
                    if(correct){
                        const press=key=>page.keyboard.press(key);
                        await page.focus('#edit-held');
                        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:60000}),press('Enter')]);
                        const trigger='#classic-salesperson .seller-trigger';
                        await wait(trigger+'.invalid');
                        await snap('inactive');
                        await page.focus(trigger);
                        await press('Enter');
                        await wait('#classic-salesperson dialog[open] input:focus');
                        await page.keyboard.type('QA0592');
                        await press('Enter');
                        await wait(trigger+'.assigned');
                        assert.equal(await page.evaluate(()=>PosnicPro.sales.seller.value()),'QA0592');
                        assert.equal(await page.$eval('#grand_total',el=>Number(el.value)),Number(held.sales_total));
                        await snap('replacement');
                        if(process.argv.includes('--arabic-tender')){
                            await page.evaluate(()=>PosnicPro.i18n.change('ar'));
                            await page.waitForFunction(()=>document.documentElement.dir==='rtl',{timeout:12000});
                        }
                        await page.focus('.salesBalanceAmount .change-pay-text');
                        await press('Enter');
                        await wait('#save_btn');
                        const drawer='#infobar-settings-sidebar-tender-details';
                        assert.equal(await page.$eval(drawer,el=>getComputedStyle(el).transitionDuration),'0s');
                        assert.ok(await page.$eval('#save_btn',el=>{
                            const b=el.getBoundingClientRect();
                            return el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
                        }));
                        if(process.argv.includes('--arabic-tender'))await module.exports.checkTenderLanguage(page);
                        await snap('corrected-tender');
                        if(process.argv.includes('--arabic-tender')){
                            const hint=await page.$eval(drawer+' .lang_alt_1_9_to_focus_a_payment_method_space_to',el=>el.innerText);
                            assert.ok(hint.includes('طريقة الدفع') && hint.includes('Alt') && hint.includes('Enter'),hint);
                        }
                        await page.focus('#save_btn');
                        await press('Enter');
                        await page.waitForFunction(number=>Array.from(document.querySelectorAll('tr')).some(row=>
                            row.offsetWidth && row.innerText.includes(number) && /Paid|مدفوعة?/.test(row.innerText)),
                            {timeout:30000},held.sales_id);
                        assert.ok(await page.evaluate(()=>!document.querySelector('#infobar-settings-sidebar-tender-details')?.offsetWidth));
                        await snap('corrected-history');
                        const bill=await sales.findOne({_id:held._id});
                        assert.equal(await sales.countDocuments(),1);
                        assert.equal(bill.payment_status,'Paid');
                        assert.equal(bill.salesperson_credit.code,'QA0592');
                        assert.equal(bill.sales_total,held.sales_total);
                        assert.equal((await stock.findOne({_id:initial._id})).available_quantity,after.available_quantity);
                        console.log('Replaced inactive seller and settled same parked bill without another stock deduction');
                    }
                }finally{
                    assert.equal((await settings.updateOne({...filter,[field]:false},{$set:{[field]:true}})).modifiedCount,1);
                }
                if(!correct)console.log('Inactive seller kept order unpaid with Edit available and no payment replay');
                return;
            }
            await sales.updateOne({_id:held._id},{$set:{updated_date:new Date(),sales_description:'Collect Monday'}});
            assert.equal(await submit(),409);
            await wait('#leave-hold:focus');
            assert.equal((await sales.findOne({})).payment_status,'Unpaid');
            assert.equal(attempts,1);
            if(shift)assert.deepEqual(await registers.findOne({_id:shift._id}),shift);
            assert.equal(await page.$eval('#leave-hold',el=>el.innerText),'Refresh');
            const refresh=page.waitForResponse(r=>r.url().includes('/sales/getLatestSales') && !r.url().includes('holdId='));
            await page.click('#leave-hold');
            assert.equal((await refresh).status(),200);
            await wait('#parked-list input:focus');
            await wait(inspect);
            assert.equal(attempts,1);
            await page.click(inspect);
            await wait('#collect-held');
            assert.match(await page.$eval('#held-note',el=>el.innerText),/Collect Monday/);
            await wait('#compare-held:focus');
            assert.equal(await page.$eval('#held-given',el=>el.value),'');
            assert.ok(await page.$('#collect-held:disabled'));
            await snap('ready');
            await page.keyboard.press('Enter');
            await wait('#held-comparison[open] button:focus');
            assert.match(await page.$eval('#held-comparison section:last-child',el=>el.innerText),/Collect Monday/);
            assert.equal(await page.$('#held-comparison li'),null);
            await snap('cash-comparison');
            await page.keyboard.press('Escape');
            await wait('#held-given:focus');
            await page.keyboard.press('Enter');
            assert.equal(attempts,1);
            assert.equal((await sales.findOne({})).payment_status,'Unpaid');
            console.log('STATE refused cash reopened on note-only comparison without any tender or replay');
            const overpay=process.argv.includes('--held-change');
            if(!overpay)await page.keyboard.type('40');
            if(overpay){
                await page.focus('#held-given');
                await page.keyboard.type('30');
                await page.keyboard.press('Enter');
                assert.ok(await page.$('#held-given:focus'));
                assert.ok(await page.$('#collect-held:disabled'));
                assert.match(await page.$eval('#held-change',el=>el.innerText),/10.00/);
                await snap('short');
                await require('./denominations.cjs').checkKeys(page,'#held-given','#held-count');
                assert.equal(attempts,1);
                await page.keyboard.type('30');
                assert.ok(await page.$('#held-count:not([open])'));
                await page.keyboard.press('Tab');
                assert.ok(await page.$('#held-count summary:focus'));
                await page.keyboard.press('Enter');
                const hundred='#held-count input[data-minor="10000"]';
                await wait(hundred);
                await page.focus(hundred);
                await page.keyboard.type('1');
                assert.match(await page.$eval('#held-change',el=>el.innerText),/60.00/);
                if(process.argv.includes('--collection-key'))
                    await require('./denominations.cjs').checkReturnKey(page,'#held-count','#held-given');
                await snap('counted');
                assert.ok(await page.$eval('#held-count fieldset',el=>el.scrollHeight<=el.clientHeight+1 &&
                    el.scrollWidth<=el.clientWidth+1));
                assert.ok(await page.$eval('#resume-hold',el=>el.scrollHeight<=el.clientHeight+1));
                await page.keyboard.down('Enter');
                await page.keyboard.down('Enter');
                await page.keyboard.up('Enter');
                assert.ok(await page.$('#collect-held:focus'));
                assert.equal(attempts,1);
                assert.equal((await sales.findOne({})).payment_status,'Unpaid');
            }
            if(dropCash){
                await page.focus('#collect-held');
                await page.keyboard.press('Enter');
                await wait('#leave-hold:focus');
                assert.ok(dropped);
                assert.match(await page.$eval('#held-alert',el=>el.innerText),/check payment status/i);
                assert.equal(await page.$('#collect-held:not([hidden]),#edit-held:not([hidden])'),null);
                await snap('unknown');
                const refreshed=page.waitForResponse(r=>r.url().includes('/sales/getLatestSales'));
                await page.keyboard.press(process.argv.includes('--escape-after-loss')?'Escape':'Enter');
                assert.equal((await refreshed).status(),200);
                await wait('#parked-list[open] input:focus');
                await wait('#reload-parked:enabled');
                assert.equal(await page.$('#parked-list .parked-entry'),null);
                await page.click('#close-parked');
                const text=await page.evaluate(()=>document.body.innerText);
                assert.ok(text.includes(held.sales_id));
                assert.match(text,/check payment status/i);
                assert.doesNotMatch(text,/no payment taken/i);
                console.log('STATE dropped 200, refreshed list and payment warning');
                await snap('after-loss');
                await page.reload({waitUntil:'domcontentloaded'});
                await wait('#product-query:focus');
                assert.match(await page.evaluate(()=>document.body.innerText),/Parked · Check payment status/i);
                await page.click('#parked');
                await wait('#parked-list input:focus');
                await page.keyboard.down('Shift');
                await page.keyboard.press('Tab');
                await page.keyboard.up('Shift');
                await wait('#check-held-cash:focus');
                await snap('review-recovered');
                const panel='dialog[aria-labelledby=cash-review-title][open] ';
                if(shift){
                    // Synthetic register only. A matching sale with two postings needs review.
                    const filter={_id:shift._id};
                    const original=await registers.findOne(filter);
                    const posting=original.register_sales.find(r=>String(r.sales_id)===String(held._id));
                    assert.ok(posting);
                    try{
                        await registers.updateOne(filter,{$push:{register_sales:posting}});
                        const conflict=page.waitForResponse(r=>r.url().includes('held-cash-status'));
                        await page.keyboard.press('Enter');
                        assert.equal((await conflict).status(),409);
                        await page.waitForFunction(()=>document.querySelector('#cash-review-title')?.parentNode
                            .querySelector('[role=status]').textContent.includes('Payment unknown'));
                        await snap('conflict');
                        await page.keyboard.press('Escape');
                        await wait('#check-held-cash:focus');
                        console.log('STATE duplicate register row withheld confirmation');
                    }finally{
                        await registers.updateOne(filter,{$set:{register_sales:original.register_sales}});
                    }
                }
                const response=page.waitForResponse(r=>r.url().includes('held-cash-status'));
                await page.keyboard.press('Enter');
                const read=await response;
                console.log('STATE read after reload',read.status());
                assert.equal(read.status(),200);
                await wait(panel+'footer button:focus');
                assert.equal(await page.$eval(panel+'bdi',el=>el.innerText),held.sales_id);
                assert.match(await page.$eval(panel+'p',el=>el.innerText),/paid · cash/i);
                if(process.argv.includes('--no-reprint')){
                    assert.equal((await read.json()).lines,undefined);
                    assert.equal(await page.$('.sandbox-preview,#kb-print'),null);
                    console.log('STATE payment confirmed without receipt access');
                }else if(process.argv.includes('--held-receipt')){
                    const result=await read.json();
                    assert.equal(result.lines?.length,1);
                    assert.deepEqual(Object.keys(result.lines[0]).sort(),
                        ['item_name','item_quantity','item_unit','total_amount']);
                    assert.equal(result.lines[0].item_name,initial.name);
                    assert.equal(result.lines[0].total_amount,40);
                    assert.equal(await page.$('.sandbox-receipt[open]'),null);
                }
                await snap('verified');
                await page.keyboard.press('Escape');
                await wait('#parked-list input:focus');
                assert.equal(await page.$('#check-held-cash:not([hidden])'),null);
                await page.click('#close-parked');
                if(process.argv.includes('--held-receipt'))await page.focus('#product-query');
                console.log('STATE confirmed after reload without a new payment');
            }else{
                assert.equal(await submit(),200);
                await wait('#product-query:focus');
            }
            const bill=await sales.findOne({});
            assert.equal(await sales.countDocuments(),1);
            assert.deepEqual(bill._id,held._id);
            assert.equal(bill.payment_status,'Paid');
            assert.equal(bill.dine_type||'',held.dine_type||'');
            assert.equal(bill.payment_mode,'Cash');
            assert.equal(bill.sales_total,held.sales_total);
            assert.equal(bill.cash_received,overpay?100:40);
            assert.equal(bill.change_due,overpay?60:0);
            if(overpay)assert.match(await page.evaluate(()=>document.body.innerText),/Change to return.*60.00/i);
            assert.equal(bill.sales_description,'Collect Monday');
            assert.equal(bill.salesperson_credit?.code,'S014');
            assert.equal((await stock.findOne({_id:initial._id})).available_quantity,after.available_quantity);
            assert.equal(attempts,2);
            assert.equal(paid,0);
            if(shift){
                const register=await registers.findOne({_id:shift._id});
                const rows=register.register_sales.filter(row=>String(row.sales_id)===String(held._id));
                assert.equal(rows.length,1);
                assert.equal(rows[0].register_amount,40);
                assert.equal(register.parked_checkout_locks?.length||0,0);
                console.log('STATE register one entry',Object.keys(rows[0]));
            }
            await snap(dropCash?'after-check':'paid');
            if(process.argv.includes('--held-receipt')){
                const preview='.sandbox-receipt[open]';
                const direct='#sale-cart .sandbox-preview';
                const keyHint=()=>page.$eval(direct,el=>[el.querySelector('kbd')?.textContent,el.getAttribute('aria-keyshortcuts')]);
                assert.deepEqual(await keyHint(),['F7','F7']);
                assert.equal(await page.$('#kb-print[aria-keyshortcuts]'),null);
                await page.keyboard.press('F7');
                await wait(preview+' section:not([hidden])');
                await page.keyboard.press('Escape');
                await wait('#product-query:focus');
                await page.keyboard.type('8123');
                await page.keyboard.press('F7');
                assert.equal(await page.$(preview),null);
                assert.equal(await page.$eval('#product-query',el=>el.value),'8123');
                await page.keyboard.press('Escape');
                await wait(direct+' kbd');
                assert.deepEqual(await keyHint(),['F7','F7']);
                await page.click('#open-guide');
                await page.click('#edit-keys');
                await page.click('#key-action');
                await page.keyboard.type('preview');
                await page.keyboard.press('Enter');
                assert.equal(await page.$eval('#key-message bdi',el=>el.textContent),'F7');
                await page.focus('#key-choice');
                const custom=async()=>{
                    await page.keyboard.down('Control');
                    await page.keyboard.down('Shift');
                    await page.keyboard.press('F8');
                    await page.keyboard.up('Shift');
                    await page.keyboard.up('Control');
                };
                await custom();
                await page.click('#key-save');
                await page.keyboard.press('Escape');
                assert.deepEqual(await keyHint(),['Ctrl+Shift+F8','Control+Shift+F8']);
                await page.focus('#product-query');
                await page.keyboard.press('F7');
                await custom();
                await wait(preview+' section:not([hidden])');
                await page.keyboard.press('Escape');
                await wait('#product-query:focus');
                console.log('STATE single-key receipt, custom shortcut and scan priority');
                let tabs=0;
                while(tabs<24 && !await page.$('.sandbox-preview:focus')){
                    await page.keyboard.press('Tab');
                    tabs++;
                }
                console.log('STATE tabs to Preview',tabs);
                assert.ok(await page.$('.sandbox-preview:focus'));
                await page.keyboard.press('Enter');
                await wait(preview+' section:not([hidden])');
                const text=await page.$eval(preview,el=>el.innerText);
                assert.ok(text.includes('#'+bill.sales_id));
                assert.ok(text.includes(bill.items[0].item_name));
                assert.match(text,/40[.]00/);
                if(overpay){
                    assert.match(text,/Cash received[\s\S]*100[.]00/i);
                    assert.match(text,/Change to return[\s\S]*60[.]00/i);
                }
                await snap('held-receipt');
                // A stale receipt cannot print after the saved bill becomes unavailable.
                await page.evaluate(()=>{window.print=()=>{window.testPrintCalled=true;};});
                await page.setOfflineMode(true);
                try{
                    await page.keyboard.press('Enter');
                    await wait(preview+' [role=status]:not([hidden])');
                    assert.ok(await page.$(preview+' section[hidden]'));
                    assert.ok(!await page.evaluate(()=>window.testPrintCalled));
                }finally{await page.setOfflineMode(false);}
                await page.keyboard.press('Enter');
                await wait(preview+' section:not([hidden])');
                assert.ok(!await page.evaluate(()=>window.testPrintCalled));
                await page.keyboard.press('Escape');
                await wait('#product-query:focus');
                assert.deepEqual(await sales.findOne({}),bill);
                assert.equal(await sales.countDocuments(),1);
                assert.deepEqual(await stock.findOne({_id:initial._id}),after);
                assert.equal(attempts,2);
                console.log('STATE verified parked receipt and scan focus');
            }
            console.log('STATE cash settlement passed');
            return;
        }
        const large=process.argv.includes('--large-roster') && require('./large-roster.cjs');
        if(large)restoreRoster=await large.expand(db);
        let lookups=0;
        page.on('request',request=>{
            if(new URL(request.url()).pathname==='/sales-team/lookup')lookups++;
        });
        await page.click('#parked-list div button');
        await wait('#leave-hold:focus');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:60000}),
            page.click('#edit-held')]);
        await page.waitForFunction(()=>document.querySelectorAll('[id^=touchsale_item_qty]').length===1 &&
            window.PosnicPro?.sales?.seller?.value()==='S014',{timeout:45000});
        await wait('#classic-salesperson .seller-trigger');
        assert.match(await page.$eval('#classic-salesperson .seller-trigger',el=>el.innerText),/Meena/);
        assert.equal(await page.$eval('#grand_total',el=>Number(el.value)),Number(held.sales_total));
        assert.equal(await page.$eval('[id^=touchsale_item_qty]',el=>Number(el.value)),1);
        assert.equal(lookups,1);
        assert.deepEqual(await sales.findOne({}),held);
        assert.deepEqual(await stock.findOne({_id:initial._id}),after);
        assert.equal(paid,0);
        await snap('restored');
        console.log('Restored parked seller, quantity and total with one roster lookup');
        if(large){
            await large.exercise(page,snap);
            assert.equal(lookups,1);
            assert.deepEqual(await sales.findOne({}),held);
            assert.deepEqual(await stock.findOne({_id:initial._id}),after);
            assert.equal(paid,0);
        }
        if(process.argv.includes('--classic-notes')){
            await require('./classic-notes.cjs')(page,snap);
            assert.equal(lookups,1);
            assert.equal(await page.evaluate(()=>PosnicPro.sales.seller.value()),'S014');
            assert.equal(await page.$eval('#grand_total',el=>Number(el.value)),Number(held.sales_total));
            assert.deepEqual(await sales.findOne({}),held);
            assert.deepEqual(await stock.findOne({_id:initial._id}),after);
            assert.equal(paid,0);
        }
    }catch(error){
        console.log('STATE failure',await page.evaluate(()=>document.body.innerText.slice(-420)));
        await snap('hold-error');
        throw error;
    }finally{
        try{await restoreRoster?.();}
        finally{await channel.send('Fetch.disable');await channel.detach();}
    }
};

// Change only presentation while cash is already in the drawer.
module.exports.checkTenderLanguage=async page=>{
    const assertLabels=async(status,action)=>{
        const labels=await page.evaluate(()=>['#payment_status_label','#save_btn .changeSalesBtnText']
            .map(sel=>document.querySelector(sel).textContent.trim()));
        assert.deepEqual(labels,[status,action]);
    };
    await assertLabels('مدفوعة','حفظ');
    await page.focus('#tendered_amount');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type('100');
    const draft=()=>page.evaluate(()=>({
        amount:document.querySelector('#tendered_amount').value,
        paid:document.querySelector('#unpaid_payment_toggle').checked,
        seller:PosnicPro.sales.seller.value(),
        total:document.querySelector('#grand_total').value
    }));
    const saved=await draft();
    assert.equal(Number(saved.amount),100);
    assert.equal(saved.paid,true);
    assert.equal(saved.seller,'QA0592');
    for(const [language,status,action] of [['en','Paid','Save'],['ar','مدفوعة','حفظ']]){
        // A hidden desktop webview may release the remote Promise. Observe
        // the actual redraw before checking the payment fields.
        await page.evaluate(code=>{ PosnicPro.i18n.change(code); },language);
        await page.waitForFunction((state,label)=>document.querySelector('#payment_status_label')?.textContent.trim()===state &&
            document.querySelector('#save_btn .changeSalesBtnText')?.textContent.trim()===label,
            {timeout:20000,polling:100},status,action);
        await assertLabels(status,action);
        assert.deepEqual(await draft(),saved);
    }
    await module.exports.checkTenderContrast(page);
    console.log('Arabic, English, Arabic paid and save labels preserved 100 tendered, total and seller');
};

module.exports.checkTenderContrast=async page=>{
    const results=await page.evaluate(()=>{
        const manager=PosnicPro.themeManager;
        const initial=manager.getCurrentSettings();
        const states=Object.keys(manager.presets).map(preset=>({preset,overrides:{}}));
        states.push({preset:'custom',overrides:{cardBg:'#fff9ed',textPrimary:'#22352b'}});
        const light=color=>{
            const channels=color.match(/[0-9.]+/g).map(Number);
            if(channels.length!==3)throw Error('Expected opaque RGB, got '+color);
            return channels.reduce((sum,n,i)=>{
                const v=n/255;
                return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
            },0);
        };
        const panel=document.querySelector('#infobar-settings-sidebar-tender-details');
        const still=document.createElement('style');
        still.textContent='html,body,#infobar-settings-sidebar-tender-details,#infobar-settings-sidebar-tender-details *{transition:none!important}';
        document.head.append(still);
        try{
            return states.map(state=>{
                manager.applyTheme(state);
                // The lang child uses display: contents. Measure the painted parent.
                const ratios=['#payment_status_label','.tendered_total','#tendered_balance'].map(selector=>{
                    const el=[...panel.querySelectorAll(selector)].find(node=>node.offsetWidth);
                    if(!el?.offsetWidth)throw Error('Missing '+selector);
                    const ink=light(getComputedStyle(el).color);
                    const paper=light(getComputedStyle(el.closest('.badge,#payment_status_label')).backgroundColor);
                    return (Math.max(ink,paper)+.05)/(Math.min(ink,paper)+.05);
                });
                return [state.preset,Math.min(...ratios),getComputedStyle(panel.querySelector('#payment_status_label')).backgroundColor];
            });
        }finally{
            manager.applyTheme(initial);
            still.remove();
        }
    });
    console.log('Tender contrast',JSON.stringify(results));
    const backgrounds=Object.fromEntries(results.map(([name,,color])=>[name,color]));
    assert.notEqual(backgrounds.dark,backgrounds.default);
    assert.equal(backgrounds.custom,'rgb(255, 249, 237)');
    assert.ok(results.length>1 && results.every(([,ratio])=>ratio>=4.5));
};

// Isolated Test Bakery data. Simulate a second counter assigning a different
// seller while the cashier reads the hold. Payment and lines stay untouched.
module.exports.checkReassignment=async(page,sales,held,team,snap)=>{
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    assert.equal(held.salesperson_credit.code,'S014');
    const other=team.people.find(person=>person.code==='QA0592' && person.active);
    const scope={_id:held._id,branch_id:team.branch_id,sale_process:'Hold',payment_status:'Unpaid'};
    const before={updated_date:held.updated_date,salesperson_credit:held.salesperson_credit};
    const after={updated_date:new Date(+held.updated_date+1000),salesperson_credit:{
        ...held.salesperson_credit,name:other.name,id:other.id,code:other.code,via:'code'
    }};
    const assign=async(from,to)=>assert.equal((await sales.updateOne({...scope,...from},{$set:to})).modifiedCount,1);
    const openComparison=async(name)=>{
        await page.focus('#edit-held');
        await page.keyboard.press('Enter');
        await page.waitForFunction(n=>document.querySelector('#held-customer')?.textContent.includes(n) &&
            document.querySelector('#compare-held:not([hidden])'),{timeout:15000},name);
        await page.focus('#compare-held');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#held-comparison[open] button:focus',{timeout:10000});
    };
    await assign(before,after);
    try{
        await openComparison(other.name);
        const columns=await page.$$eval('#held-comparison section',nodes=>nodes.map(n=>n.innerText));
        assert.equal(columns.length,2);
        assert.ok(columns[0].includes(before.salesperson_credit.name) && columns[1].includes(other.name));
        assert.ok(columns.every(col=>!col.includes('QA0592') && !col.includes('S014')));
        await snap('seller-comparison');
        await page.keyboard.press('Escape');
    }finally{await assign(after,before);}
    await openComparison(before.salesperson_credit.name);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#collect-held:not([hidden])',{visible:true,timeout:10000});
    assert.deepEqual(await sales.findOne(scope),held);
    console.log('Seller-only change compared in both directions with original hold restored');
};
