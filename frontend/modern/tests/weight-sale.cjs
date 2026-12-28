'use strict';
const assert=require('node:assert/strict');

exports.seed=async db=>{
    if(process.argv.includes('--scale-sim'))
        await db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{hardware_weight_machine_enable:true}});
    const result=await db.collection('items').updateOne({name:'Croissant'},{$set:{
        item_weight_machine_based:true,unit:'kg',selling_price:400,available_quantity:0.5,barcodes:['8123000002124']
    }});
    assert.equal(result.matchedCount,1);
};

exports.simulate=page=>page.evaluateOnNewDocument(()=>{
    if(!location.pathname.endsWith('/keyboard-sale.html'))return;
    const listeners=new Set();
    window.scaleTest={listeners,emit(data){for(const fn of listeners)fn(data);}};
    window.electronAPI={hardware:{onUsbData(fn){listeners.add(fn);return ()=>listeners.delete(fn);}}};
});

exports.exercise=async(page,{db},session)=>{
    const tamil=process.argv.includes('--weight-tamil')?require('../../../languages/ta.json'):null;
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:7000});
    const press=key=>page.keyboard.press(key);
    const shot=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const scan=async()=>{
        await press('F2');
        await page.keyboard.sendCharacter('8123000002124');
        await press('Enter');
        await wait('#weigh[open]');
    };
    const count=()=>db.collection('sales').countDocuments();
    try{
        const weighed=session.catalog.find(item=>item.name==='Croissant');
        const counted=session.catalog.find(item=>item.name==='Cinnamon Roll');
        assert.equal(weighed.weighed,true);
        assert.equal(counted.whole,true);
        const preview=(product,quantity,unit)=>page.evaluate((line,register_id)=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-preview',quietStatuses:[422],
            data:JSON.stringify({register_id,items:[line],extra_discount:0,extra_discount_type:'price',customer_id:''})
        },()=>resolve(200),xhr=>resolve(xhr.status))),{item_id:product.id,item_quantity:quantity,item_unit:unit},session.registerId);
        assert.equal(await preview(counted,1),200);
        assert.equal(await preview(counted,.305),422);
        assert.equal(await preview(counted,.305,'kg'),422);
        assert.equal(await preview(weighed,.305,'g'),422);
        assert.equal(await preview(weighed,.3051,'kg'),422);
        assert.equal(await preview(weighed,1),422);
        assert.equal(await preview(weighed,.305,'kg'),200);
        console.log('STATE weighed unit and precision boundaries passed');
        await scan();
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),0);
        await press('Escape');
        await wait('#product-query:focus');
        await scan();
        await wait('#measured:focus');
        if(process.argv.includes('--scale-sim')){
            const emit=(weight,stable=true,age=0)=>page.evaluate((weight,stable,age)=>{
                window.scaleTest.emit({weight,stable,isValid:weight!==null,timestamp:new Date(Date.now()-age).toISOString()});
            },weight,stable,age);
            const empty=async()=>assert.deepEqual(await page.evaluate(()=>[
                document.querySelector('#measured').value,document.querySelector('#set-weight').disabled
            ]),['',true]);
            assert.equal(await page.evaluate(()=>window.scaleTest.listeners.size),1);
            assert.ok(await page.$('#measured:read-only'));
            await emit(.499,true,6000);
            await empty();
            await emit(.499,false);
            await empty();
            await emit(.401);
            await wait('#set-weight:enabled');
            await emit(null,false);
            await empty();
            await emit(.302);
            await wait('#set-weight:enabled');
            await wait('#set-weight:disabled');
            await empty();
            await press('Enter');
            assert.equal(await page.$$eval('.lines>div',rows=>rows.length),0);
            await emit(.305);
        }else{
            assert.ok(await page.$('#weigh .weight-source[hidden]'));
            await page.focus('#requested');
            await page.keyboard.sendCharacter('120');
            await page.focus('#measured');
            await page.keyboard.sendCharacter('௦.௩௦௫');
            await wait('#weight-target:not(:empty)');
            assert.match(await page.$eval('#weight-target',el=>el.textContent),/0\.3 kg/);
        }
        await wait('#set-weight:enabled');
        assert.equal(await page.$eval('#weight-total',el=>el.innerText),'₹122.00');
        await shot('weight');
        if(!process.argv.includes('--scale-sim')){
            await press('Enter');
            await wait('#set-weight:focus');
            await page.keyboard.down('Enter');
            await page.keyboard.up('Enter');
        }else await press('Enter');
        await wait('#kb-print:enabled');
        assert.equal(await page.$eval('.edit-weight',el=>el.innerText),'0.305 kg');
        assert.ok(await page.$eval('.edit-weight',edit=>{
            const remove=edit.nextElementSibling;
            return [edit,remove].every(button=>{
                const box=button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
            });
        }),'Weight and Remove must each be reachable');
        if(process.argv.includes('--scale-sim'))assert.equal(await page.evaluate(()=>window.scaleTest.listeners.size),0);
        await shot('basket');
        assert.equal(await count(),0);
        if(process.argv.includes('--weight-change')){
            const products=db.collection('items');
            const change=async(name,values)=>{
                const result=await products.updateOne({name},{$set:values});
                assert.equal(result.matchedCount,1);
            };
            const addCounted=async()=>{
                await press('F2');
                await page.keyboard.sendCharacter('Cinnamon Roll');
                await press('Enter');
                await wait('#kb-save:enabled');
                await page.waitForFunction(()=>document.querySelector('.total').innerText.includes('182.00'),{timeout:6000});
            };
            let attempt=0;
            const refuse=async(name)=>{
                const park=process.argv.includes('--weight-hold');
                const path=park?'/sales/hold':'/sales';
                const response=page.waitForResponse(r=>new URL(r.url()).pathname===path &&
                    r.request().method()==='POST',{timeout:8000});
                if(park){
                    await press('F4');
                    await wait('#park-confirm:focus');
                    await press('Enter');
                }else await press('F7');
                const result=await response;
                const body=await result.json();
                console.log('STATE change refusal',result.status(),body.data?.code,await count());
                assert.equal(await count(),0);
                assert.equal(await db.collection('stocklogs').countDocuments(),0);
                assert.equal(body.data?.submission_outcome,'not_saved');
                assert.equal(body.data.code,'measurement_review');
                await wait('#stock-notice .measurement-review:focus');
                await press('Enter');
                await press('Tab');
                await wait('#stock-notice .remove-stale:focus');
                const notice=await page.$eval('#stock-notice',el=>({
                    message:el.innerText,overflow:el.scrollWidth>el.clientWidth+1
                }));
                assert.ok(notice.message.includes(name));
                if(tamil)assert.ok(notice.message.includes(tamil.lang_till_measurement_changed));
                assert.equal(notice.overflow,false);
                assert.equal(await page.$$eval('.lines>div',els=>els.length),2);
                assert.ok(await page.$('#kb-save:disabled'));
                assert.equal(await page.$eval('.lines [data-current] b',el=>el.textContent),name);
                assert.ok(await page.$$eval('.kb-amount',els=>els.length===2 && els.every(e=>e.textContent==='—')));
                await shot('changed-'+name.split(' ')[0]+'-'+(++attempt));
                await press('Enter');
                await wait('#product-query:focus');
                await wait('#kb-save:enabled');
                assert.equal(await page.$$eval('.lines>div',els=>els.length),1);
            };
            await addCounted();
            await change('Croissant',{item_weight_machine_based:false});
            await refuse('Croissant');
            await change('Croissant',{item_weight_machine_based:true});
            await scan();
            await wait('#measured:focus');
            await page.keyboard.sendCharacter('0.305');
            await wait('#set-weight:enabled');
            await press('Enter');
            await wait('#kb-save:enabled');
            // A former base unit remains a valid alternate in the catalogue.
            // This old basket does not carry a reviewed conversion.
            await change('Croissant',{unit:'g',selling_units:[{unit:'kg',factor:1000,price:400}]});
            await refuse('Croissant');
            await change('Croissant',{unit:'kg',selling_units:[]});
            await scan();
            await wait('#measured:focus');
            await page.keyboard.sendCharacter('0.305');
            await wait('#set-weight:enabled');
            await press('Enter');
            await wait('#kb-save:enabled');
            await change('Cinnamon Roll',{item_weight_machine_based:true,unit:'kg'});
            await refuse('Cinnamon Roll');
            assert.equal(await page.$eval('.edit-weight',el=>el.innerText),'0.305 kg');
            console.log('STATE stale measurements refused, unaffected line retained');
        }
        if(process.argv.includes('--weight-park')){
            await press('F4');
            await wait('#park-confirm:focus');
            await press('Enter');
            await wait('#product-query:focus');
            const parked=await db.collection('sales').findOne();
            assert.equal(parked.sale_process,'Hold');
            assert.equal(parked.items[0].unit_conversion.measured,true);
            assert.equal(parked.items[0].item_quantity,.305);
            assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,.195);
            const openHeld=async()=>{
                await wait('#parked:enabled');
                await page.focus('#parked');
                await press('Enter');
                const row='#parked-list .parked-entry > button:first-child';
                await wait(row);
                await page.focus(row);
                await press('Enter');
                await wait('#resume-hold[open]');
                await wait('#collect-held:enabled');
                assert.match(await page.$eval('#resume-hold li',el=>el.innerText),/0\.305 kg/);
            };
            const pay=async()=>{
                await page.focus('#collect-held');
                await press('Enter');
            };
            await openHeld();
            await shot('parked-weight');
            if(process.argv.includes('--park-unit-change')){
                const change=unit=>db.collection('items').updateOne({name:'Croissant'},{$set:{unit}});
                await change('g');
                await pay();
                await wait('#leave-hold:focus');
                const message=await page.$eval('#held-alert',el=>el.innerText);
                assert.ok(message.includes(tamil?.lang_hold_unit_changed||'Selling unit changed.'),message);
                assert.ok(message.includes(tamil?.lang_hold_verify_cash||'Check any cash already received.'),message);
                assert.equal(await page.$eval('#collect-held',el=>el.hidden),true);
                await shot('parked-changed');
                assert.equal((await db.collection('sales').findOne()).sale_process,'Hold');
                assert.equal(await db.collection('stocklogs').countDocuments(),1);
                assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,.195);
                await change('kg');
                await page.reload({waitUntil:'domcontentloaded'});
                await openHeld();
                console.log('STATE changed parked unit refused, original hold and stock intact');
            }
            await pay();
            await page.waitForSelector('#resume-hold[open]',{hidden:true,timeout:7000});
            assert.equal(String((await db.collection('sales').findOne())._id),String(parked._id));
        }else{
            await press('F7');
            await wait('.sandbox-receipt[open] section:not([hidden])');
            const receipt=await page.$eval('.sandbox-receipt',el=>el.innerText);
            assert.match(receipt,/0\.305 kg/);
            if(tamil)assert.ok(receipt.includes(tamil.lang_cash) && receipt.includes('₹122.00'));
            else assert.match(receipt,/Cash\s*₹122\.00/);
            await shot('receipt');
        }
        assert.equal(await count(),1);
        const sale=await db.collection('sales').findOne();
        assert.equal(Number(sale.sales_total),122);
        assert.equal(Number(sale.multi_payment.Cash),122);
        assert.equal(Number(sale.items[0].item_quantity),.305);
        assert.equal(sale.items[0].item_unit,'kg');
        const item=await db.collection('items').findOne({name:'Croissant'});
        assert.equal(item.available_quantity,.195);
        const moves=await db.collection('stocklogs').find().toArray();
        assert.equal(moves.length,1);
        assert.equal(Number(moves[0].item_quantity),.305);
        assert.equal(moves[0].reference,sale.sales_id);
        console.log('STATE weight checkout passed: 0.305 kg, INR 122, 0.195 kg remaining');
        if(process.argv.includes('--weight-return')){
            assert.match(page.url(),/^http:\/\/(localhost|127\.0\.0\.1):\d+\//);
            if(process.argv.includes('--weight-park')){
                assert.equal(sale.sale_process,'Edit');
                const check=()=>page.evaluate(scope=>new Promise((resolve,reject)=>window.PosnicPro.post({
                    url:'sales/keyboard-return-review',data:JSON.stringify(scope)
                },resolve,()=>reject(Error('Return lookup failed')))),{
                    id:String(sale._id),register_id:session.registerId,expectedBranch:session.branch,
                    expectedUser:session.user,currency:session.currency,digits:session.digits
                });
                const patch=update=>db.collection('sales').updateOne({_id:sale._id},update);
                const deny=async()=>{
                    const response=await check();
                    assert.equal(response.unavailable,true);
                    assert.equal(response.lines,undefined);
                };
                assert.ok(sale.counter_hold_paid_at instanceof Date);
                assert.equal(+sale.counter_hold_paid_at,+sale.updated_date);
                const proof={counter_hold_paid_at:sale.counter_hold_paid_at};
                if(session.registerId){
                    assert.match(sale.parked_checkout_attempt,/^[a-f0-9]{24}$/);
                    proof.parked_checkout_attempt=sale.parked_checkout_attempt;
                }
                await patch({$unset:{counter_hold_paid_at:'',parked_checkout_attempt:''}});
                await deny();
                await patch({$set:{...proof,paid_bill_corrections:[{}]}});
                await deny();
                await patch({$unset:{paid_bill_corrections:''}});
                if(session.registerId){
                    const registers=db.collection('cashregister');
                    const filter={register_status:'Opened'};
                    const register=await registers.findOne(filter);
                    assert.equal(register.register_sales.length,1);
                    await registers.updateOne(filter,{$set:{'register_sales.0.register_amount':120}});
                    await deny();
                    await registers.updateOne(filter,{$set:{register_sales:register.register_sales}});
                }
                const verified=await check();
                assert.equal(verified.lines[0].unit,'kg');
                console.log('STATE unverified edits and corrections denied, verified parked receipt selectable');
            }
            await press('Escape');
            const inspectReceipt=async stage=>{
                await wait('#product-query:focus');
                const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
                await page.click('.'+menu+' summary');
                await page.focus('#browse-receipts');
                await press('Enter');
                const row='#receipt-picker li:only-child';
                await wait(row+' > button');
                await page.focus(row+' > button');
                await press('Enter');
                if(stage){
                    await wait(row+' .receipt-history summary');
                    await page.focus(row+' .receipt-history summary');
                    await press('Enter');
                    await wait(row+' .receipt-event .receipt-line');
                }else await wait(row+' .receipt-lines > .receipt-line');
                await shot('history-'+stage);
                const read=selector=>page.$$eval(row+selector,els=>els.map(e=>e.innerText));
                const active=await read(' .receipt-lines > .receipt-line');
                const history=await read(' .receipt-event .receipt-line');
                console.log('STATE receipt',stage,JSON.stringify({active,history}));
                assert.equal(active.length,stage===2?0:1);
                if(stage<2)assert.ok(active[0].includes(stage?'0.205 kg × Croissant':'0.305 kg × Croissant'));
                assert.deepEqual(history,['0.1 kg × Croissant','0.205 kg × Croissant'].slice(0,stage));
                const totals=await read(' .receipt-event .refund-event-total');
                const money=new Intl.NumberFormat('en',{style:'currency',currency:'INR',currencyDisplay:'code'});
                assert.deepEqual(totals,[40,82].slice(0,stage).map(money.format));
                assert.equal(await page.$eval('#receipt-picker',el=>el.scrollWidth>el.clientWidth+1),false);
                if(stage===2){
                    const original=page.viewport();
                    for(const width of [320,768,1024]){
                        await page.setViewport({width,height:width===320?568:768});
                        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
                        const layout=await page.$eval('#receipt-picker',el=>{
                            const box=el.getBoundingClientRect();
                            const amounts=[...el.querySelectorAll('.receipt-refund-total bdi,.refund-event-total')];
                            return document.activeElement===el.querySelector('.receipt-history > summary') &&
                                amounts.length===3 && el.scrollWidth<=el.clientWidth+1 &&
                                amounts.every(node=>{
                                    const r=node.getBoundingClientRect();
                                    const visible=node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                                    return r.left>=box.left && r.right<=box.right && r.width>0 &&
                                        (!node.matches('.refund-event-total') || visible);
                                });
                        });
                        assert.ok(layout,'Refund history must fit '+width);
                        if(width===320)await shot('history-narrow');
                    }
                    await page.setViewport(original);
                }
                await press('Escape');
                await press('F2');
            };
            const history=process.argv.includes('--weight-history');
            if(history)await inspectReceipt(0);
            const refund=async(qty,amount,index,expectedStock,changeUnit=false)=>{
                await wait('#find-return:enabled');
                await page.focus('#find-return');
                await press('Enter');
                await wait('#refund-number:focus');
                await page.keyboard.sendCharacter(sale.sales_id);
                await press('Enter');
                await wait('#refund .refund-line input:focus');
                const available=await page.$eval('#refund .refund-line',el=>el.innerText);
                assert.ok(available.includes(index===1?'0.305 kg':'0.205 kg'),available);
                assert.ok(await page.$eval('#refund .refund-line input',el=>el.getAttribute('aria-label').includes('kg')));
                await shot('select-'+index);
                await page.keyboard.down('Control');
                await press('a');
                await page.keyboard.up('Control');
                await page.keyboard.sendCharacter(qty);
                await press('Enter');
                await wait('#refund footer button[type=button]:focus');
                await shot('review-'+index);
                const text=await page.$eval('#refund section',el=>el.innerText);
                console.log('STATE review',text);
                assert.ok(text.includes('₹'+amount+'.00'));
                assert.ok(text.includes(index===1?'0.1 kg':'0.205 kg'),text);
                const change=unit=>db.collection('items').updateOne({name:'Croissant'},{$set:{unit}});
                if(changeUnit)await change('g');
                await press('Tab');
                await wait('#refund .primary:focus');
                await press('Enter');
                if(changeUnit){
                    await page.waitForFunction(()=>document.querySelector('#refund').innerText.includes('Selling unit changed.'),{timeout:10000});
                    await shot('refund-unit-changed');
                    assert.equal(await db.collection('stocklogs').countDocuments(),1);
                    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,.195);
                    const unchanged=await db.collection('sales').findOne({_id:sale._id});
                    assert.equal(unchanged.return_refund_transactions?.length||0,0);
                    assert.equal(unchanged.return_refund_lock,undefined);
                    await change('kg');
                    await press('Escape');
                    console.log('STATE refund refused changed stock unit before posting');
                    return;
                }
                await page.waitForFunction(()=>document.querySelector('#refund .primary').hidden &&
                    document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000});
                await shot('returned-'+index);
                const current=await db.collection('sales').findOne({_id:sale._id});
                const actual=(await db.collection('items').findOne({name:'Croissant'})).available_quantity;
                console.log('STATE returned',current.items_return_total,actual,session.registerId?'register':'no register');
                assert.equal(actual,expectedStock);
                assert.equal(current.return_refund_transactions.length,index);
                assert.equal(current.items_return_total,index===1?40:122);
                assert.equal(await db.collection('stocklogs').countDocuments(),1+index);
                if(session.registerId){
                    const register=await db.collection('cashregister').findOne({register_status:'Opened'});
                    assert.equal(String(register._id),session.registerId);
                    assert.equal(register.refund_postings.length,index);
                    assert.deepEqual(register.refund_locks,[]);
                    const {tally}=require('../../../api/src/helpers/register-tally');
                    const cash=tally(register,{currencyDigits:session.digits}).get('cash');
                    assert.equal(cash,100*(100+122-current.items_return_total));
                    console.log('STATE drawer',cash/100);
                }
                await press('Escape');
            };
            await refund('0.100',40,1,.295,true);
            await refund('٠٫١٠٠',40,1,.295);
            if(history)await inspectReceipt(1);
            await refund('௦.௨௦௫',82,2,.5);
            if(history)await inspectReceipt(2);
        }
    }catch(error){
        await shot('failure');
        console.log('STATE weight failure',await page.evaluate(()=>['#weight-feedback','#scan-notice','#stock-notice','.lines','.total'].map(s=>document.querySelector(s)?.innerText?.slice(0,95))));
        throw error;
    }
};
