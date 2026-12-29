const assert=require('node:assert/strict');
const code='8123000002186';
const packs=factor=>[{unit:'Box',factor,price:210,whole_units:true}];
const lastBox=process.argv.includes('--last-box');
const thirds=lastBox || process.argv.includes('--third-box');
const opening=lastBox?1:2.000000009;
const fractional=thirds||process.argv.includes('--pound-box');
const kg=thirds?1/3:0.45359237;
const documents=process.argv.includes('--pack-documents');
exports.seed=async db=>{
    if(documents)await db.collection('branches').updateOne({branch_name:'Test Bakery'},
        {$set:{quotes_enable:true,invoices_enable:true}});
    assert.equal((await db.collection('items').updateOne({name:'Croissant'},{$set:{
        barcodes:[code],...(fractional
            ? {unit:'kg',available_quantity:opening,quantity:opening,selling_units:packs(kg)}
            : {unit:'Pc',available_quantity:8,quantity:8,selling_units:packs(6)})
    }})).matchedCount,1);
};
exports.exercise=async(page,db,session)=>{
    const selected=session.catalog.find(item=>item.name==='Croissant');
    const preview=lines=>page.evaluate((items,register_id)=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-preview',quietStatuses:[422],
        data:JSON.stringify({register_id,items,extra_discount:0,extra_discount_type:'price',customer_id:''})
    },()=>resolve(200),xhr=>resolve(xhr.status))),lines,session.registerId);
    const box={item_id:selected.id,item_unit:'Box',item_quantity:1,line_id:'pack_a',counter_pack:{base:'Pc',factor:6}};
    const piece={...box,item_unit:'Pc',line_id:'pack_b',counter_pack:{base:'Pc',factor:1}};
    if(!fractional){
        assert.equal(await preview([piece,box]),200);
        for(const invalid of [[box,{...piece,line_id:'pack_a'}],[box,{...box,line_id:'pack_c'}],
            [{...box,item_quantity:.5}],[{...box,counter_pack:{base:'Pc',factor:5}}],
            [{...piece,item_unit:'Case'}],[{...box,line_id:undefined}]])assert.equal(await preview(invalid),422);
    }
    const press=k=>page.keyboard.press(k);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const capture=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const scan=async()=>{
        await page.focus('#product-query');
        await page.keyboard.sendCharacter(code);
        await press('Enter');
        await wait('#unit-picker[open]');
    };
    const save=async()=>{
        await page.keyboard.down('Shift');
        await press('F9');
        await page.keyboard.up('Shift');
    };
    const stock=async()=> (await db.collection('items').findOne({name:'Croissant'})).available_quantity;
    if(process.argv.includes('--pack-layouts')){
        const tap=async selector=>{
            await wait(selector);
            const hit=await page.$eval(selector,el=>{
                const r=el.getBoundingClientRect();
                return [el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),r.width,r.height];
            });
            if(!hit[0] || hit[1]<44 || hit[2]<44)await capture('obstructed');
            assert.ok(hit[0] && hit[1]>=44 && hit[2]>=44,selector+' '+hit);
            await page.tap(selector);
        };
        const layout=async(value,width)=>{
            await page.setViewport({width,height:768,hasTouch:true});
            await wait('.layout-choice');
            await page.select('.layout-choice',value);
            await page.waitForFunction(view=>document.querySelector('.layout-choice').value===view,{},value);
        };
        const pick=async()=>{
            await wait('#product-results button');
            const index=await page.$$eval('#product-results button',els=>els.findIndex(el=>el.innerText.includes('Croissant')));
            assert.ok(index>=0);
            const tile='#product-results button:nth-of-type('+(index+1)+')';
            assert.match(await page.$eval(tile,el=>el.innerText),/₹40\.00 \/ Pc/);
            if(process.argv.includes('--pack-rtl')){
                const ordered=await page.$eval(tile,el=>{
                    el.dir='rtl';
                    const base=el.querySelector('b bdi bdi');
                    const amount=document.createRange();
                    amount.selectNodeContents(base.previousSibling);
                    return amount.getBoundingClientRect().right<=base.getBoundingClientRect().left;
                });
                await capture('rtl-rate-'+await page.$eval('.layout-choice',el=>el.value));
                assert.ok(ordered,'RTL price must precede its base unit');
            }
            await tap(tile);
            await wait('#unit-picker[open]');
        };
        const check=async(count,total)=>{
            await page.waitForFunction((n,amount)=>document.querySelectorAll('.lines>div').length===n &&
                document.querySelector('.total output').innerText.includes(amount),{timeout:8000},count,total);
            assert.equal(await stock(),8);
            assert.equal(await db.collection('sales').countDocuments(),0);
        };
        await layout('grid',1024);
        await pick();
        await capture('touch-units');
        await tap('#unit-options button:nth-child(2)');
        await check(1,'210.00');
        await capture('touch-box');
        const positions=await page.$$eval('.cart-heading > *',els=>els.filter(el=>el.offsetHeight).map(el=>{
            const r=el.getBoundingClientRect();
            return [el.id||el.tagName,r.width,r.height,r.y];
        }));
        console.log('STATE touch header',JSON.stringify(positions));
        const sameRow=async()=>{
            const rects=await page.$$eval('.cart-heading > *',els=>els.filter(el=>el.offsetHeight).map(el=>{
                const r=el.getBoundingClientRect();
                return [r.top+r.height/2,r.width,r.height,el.tagName];
            }));
            assert.ok(rects.every(([y,w,h,tag])=>Math.abs(y-rects[0][0])<2 &&
                (tag==='H1'||(w>=44 && h>=44))),JSON.stringify(rects));
        };
        await sameRow();
        await tap('#sale-note');
        await wait('#note-editor[open] textarea:focus');
        await page.keyboard.sendCharacter('Separate bags');
        await tap('#apply-note');
        await wait('#sale-note.has-note');
        await capture('touch-note');
        await sameRow();
        await layout('modern',1366);
        await check(1,'210.00');
        await pick();
        await capture('modern-units');
        assert.ok(await page.$('#unit-options button:nth-child(2):disabled'));
        await tap('#unit-options button:first-child');
        await check(2,'250.00');
        await capture('modern-mixed');
        await layout('keyboard',1366);
        await check(2,'250.00');
        await capture('keyboard-mixed');
        const finish=process.argv.includes('--finish-modern')?'modern':'grid';
        await layout(finish,finish==='modern'?1366:1024);
        await check(2,'250.00');
        await capture('before-payment');
        if(finish==='grid')await sameRow();
        await tap(finish==='grid'?'#review:enabled':'#kb-review:enabled');
        await wait('#cash[open]');
        await tap('#confirm:enabled');
        await page.waitForFunction(()=>!document.querySelector('#cash').open && !document.querySelector('.lines>div'),{timeout:9000});
        const sales=await db.collection('sales').find({}).toArray();
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,250);
        assert.equal(sales[0].sales_description,'Separate bags');
        assert.equal(sales[0].payment_status,'Paid');
        assert.deepEqual(sales[0].items.map(line=>line.item_unit),['Box','Pc']);
        assert.equal(await stock(),1);
        assert.equal(await db.collection('stocklogs').countDocuments(),2);
        console.log('STATE populated basket preserved across layouts, paid once',finish);
        return;
    }
    await page.setViewport({width:1024,height:768});
    if(lastBox){
        const due=amount=>page.waitForFunction(value=>document.querySelector('.total output').innerText.includes(value)
            && !document.querySelector('#kb-save').disabled,{timeout:6000},amount+'.00');
        for(const n of [1,2,3]){
            await scan();
            const option='#unit-options button:nth-child(2)';
            await capture('box-'+n);
            assert.ok(await page.$(option+':enabled'));
            assert.match(await page.$eval(option,el=>el.innerText),new RegExp('Available '+(4-n)+'$'));
            await press('End');
            await wait(option+':focus');
            await press('Enter');
            await due(n*210);
        }
        await page.focus('#product-query');
        await press('ArrowDown');
        await press('+');
        await due(630);
        await press('-');
        await due(420);
        await press('Enter');
        await wait('#quantity-value:focus');
        await page.keyboard.sendCharacter('4');
        await press('Enter');
        await wait('#quantity-value[aria-invalid=true]');
        await page.keyboard.down('Control');
        await press('a');
        await page.keyboard.up('Control');
        await page.keyboard.sendCharacter('3');
        await press('Enter');
        await due(630);
        await save();
        await page.waitForFunction(()=>!document.querySelector('.lines>div'),{timeout:9000});
        const sale=await db.collection('sales').findOne();
        assert.equal(sale.sales_total,630);
        assert.equal(sale.items[0].item_quantity,3);
        assert.equal(sale.payment_status,'Paid');
        assert.equal(await stock(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),1);
        console.log('STATE three scans and direct edit agree, extra box refused, stock zero');
        return;
    }
    await scan();
    await capture('choose');
    await press('Escape');
    await wait('#product-query:focus');
    assert.equal(await page.$('.lines>div'),null);
    await scan();
    await press('ArrowDown');
    await wait('#unit-options button:nth-child(2):focus');
    await press('Enter');
    await wait('#kb-save:enabled');
    assert.match(await page.$eval('.lines',el=>el.innerText),/Box/);
    if(documents){
        for(const kind of ['quotation','invoice']){
            const panel='#cart-'+kind;
            if(!await page.$('.kb-extra[open]'))await page.click('.kb-extra summary');
            await wait('#save-'+kind+':enabled');
            await page.click('#save-'+kind);
            await wait(panel+'[open] [role=alert]:not(:empty)');
            await capture('blocked-'+kind);
            const text=await page.$eval(panel+' [role=alert]',el=>el.innerText);
            console.log('STATE',kind,text);
            assert.match(text,/Croissant.*Box/);
            assert.equal(await page.$(panel+' .primary:enabled:not([hidden])'),null);
            const back=panel+' footer button:first-child';
            await wait(back+':focus');
            assert.match(await page.$eval(back,el=>el.innerText),/Back to sale/);
            await press(kind==='quotation'?'Escape':'Enter');
            await wait('#product-query:focus');
            await wait('#kb-save:enabled');
            assert.match(await page.$eval('.lines',el=>el.innerText),/Box/);
            assert.equal(await stock(),8);
            for(const table of ['quotes','invoices','stocklogs','sales'])
                assert.equal(await db.collection(table).countDocuments(),0,table);
        }
        await save();
        await page.waitForFunction(()=>!document.querySelector('.lines>div'),{timeout:9000});
        assert.equal(await stock(),2);
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal((await db.collection('sales').findOne()).sales_total,210);
        console.log('STATE unsupported drafts preserved box and sale paid once');
        return;
    }
    if(fractional){
        const reduce=process.argv.includes('--fewer-boxes');
        if(reduce){
            await page.focus('#product-query');
            await press('ArrowDown');
            await press('+');
            await page.waitForFunction(()=>document.querySelector('#sale-cart .total output').innerText.includes('420'));
        }
        await press('F4');
        await wait('#park-confirm:focus');
        await press('Enter');
        await wait('#product-query:focus');
        const held=await db.collection('sales').findOne();
        assert.equal(held.sale_process,'Hold');
        const one=thirds?1.666666676:1.546407639;
        const two=thirds?1.333333342:1.092815269;
        const before=reduce?two:one;
        assert.equal(await stock(),before);
        console.log('STATE fractional hold',before);
        await page.focus('#parked');
        await press('Enter');
        const row='#parked-list .parked-entry > button:first-child';
        await wait(row);
        await page.focus(row);
        await press('Enter');
        await wait('#adjust-held:enabled');
        await page.focus('#adjust-held');
        await press('Enter');
        await wait('#held-qty-0:focus');
        await press(reduce?'-':'+');
        await press('Enter');
        await wait('#held-given:focus');
        assert.equal(await stock(),before);
        await page.keyboard.type('500');
        await capture('box-change');
        await press('Enter');
        await wait('#collect-held:focus');
        await press('Enter');
        await wait('#product-query:focus');
        const sale=await db.collection('sales').findOne({_id:held._id});
        assert.equal(sale.payment_status,'Paid');
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.equal(sale.items.length,1);
        assert.equal(sale.items[0].line_id,held.items[0].line_id);
        assert.equal(sale.items[0].unit_conversion.factor,kg);
        assert.equal(sale.items[0].item_quantity,reduce?1:2);
        assert.equal(sale.sales_total,reduce?210:420);
        assert.equal(sale.change_due,reduce?290:80);
        if(session.registerId){
            const shift=await db.collection('cashregister').findOne({register_status:'Opened'});
            assert.equal(String(shift._id),session.registerId);
            assert.equal(shift.parked_checkout_locks?.length||0,0);
            const entries=shift.register_sales.filter(row=>String(row.sales_id)===String(held._id));
            assert.equal(entries.length,1);
            assert.equal(entries[0].register_amount,sale.sales_total);
            const {tally}=require('../../../api/src/helpers/register-tally');
            assert.equal(tally(shift,{currencyDigits:session.digits}).get('cash'),(100+sale.sales_total)*100);
        }else assert.equal(sale.parked_checkout_locks?.length||0,0);
        const after=reduce?one:two;
        assert.equal(await stock(),after);
        const logs=await db.collection('stocklogs').find({}).sort({_id:1}).toArray();
        assert.equal(logs.length,2);
        const log=logs[1];
        assert.equal(log.opening_balance,before);
        assert.equal(log.closing_balance,after);
        const moved=thirds?0.333333334:kg;
        assert.equal(Number(log.item_quantity),moved);
        assert.equal(log.action,reduce?'Add':'Subtract');
        assert.equal(Number(log.count),reduce?moved:-moved);
        console.log('STATE fractional box paid',sale.sales_total,'stock and audit',before,after);
        if(thirds && !reduce){
            const balances=[];
            for(const n of [1,2]){
                await wait('#find-return:enabled');
                await page.focus('#find-return');
                await press('Enter');
                await wait('#refund-number:focus');
                await page.keyboard.sendCharacter(sale.sales_id);
                await press('Enter');
                await wait('#refund .refund-line input:focus');
                await press('ArrowUp');
                await press('Enter');
                await wait('#refund footer button[type=button]:focus');
                await capture('part-'+n);
                const label=await page.$eval('#refund section',el=>el.innerText);
                assert.ok(label.includes('₹210.00'),label);
                assert.ok(label.includes(n===1?'0.333333334 kg':'0.333333333 kg'),label);
                await press('Tab');
                await wait('#refund .primary:focus');
                await press('Enter');
                await page.waitForFunction(()=>document.querySelector('#refund .primary').hidden &&
                    document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000});
                const receipt=await db.collection('sales').findOne({_id:held._id});
                assert.equal(receipt.items_return_total,210*n);
                const movement=await db.collection('stocklogs').find({}).sort({_id:-1}).limit(1).next();
                balances.push([await stock(),movement.closing_balance,Number(movement.item_quantity)]);
                console.log('STATE fractional refund',n,balances[n-1]);
                await press('Escape');
            }
            assert.deepEqual(balances,[[one,one,0.333333334],[2.000000009,2.000000009,0.333333333]]);
            if(session.registerId){
                const shift=await db.collection('cashregister').findOne({register_status:'Opened'});
                assert.equal(shift.refund_postings.length,2);
                assert.equal(require('../../../api/src/helpers/register-tally').tally(shift,{currencyDigits:session.digits}).get('cash'),10000);
            }
        }
        return;
    }
    await scan();
    assert.ok(await page.$('#unit-options button:nth-child(2):disabled'));
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2 &&
        !document.querySelector('#kb-save').disabled,{timeout:6000});
    assert.equal(await page.$eval('#sale-cart .total output',el=>el.innerText.trim()),'₹250.00');
    await capture('basket');
    const items=db.collection('items');
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(5)}});
    await save();
    await wait('.measurement-review');
    await capture('changed');
    assert.equal(await stock(),8);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(6)}});
    await page.click('.measurement-review button');
    await wait('#kb-save:enabled');
    assert.equal(await page.$$eval('.lines>div',els=>els.length),1);
    assert.doesNotMatch(await page.$eval('.lines',el=>el.innerText),/Box/);
    await scan();
    await press('ArrowDown');
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2 &&
        !document.querySelector('#kb-save').disabled,{timeout:6000});
    await items.updateOne({name:'Croissant'},{$set:{selling_units:[]}});
    await save();
    await wait('.measurement-review');
    assert.match(await page.$eval('.measurement-review',el=>el.innerText),/Box/);
    assert.equal(await stock(),8);
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(6)}});
    await page.click('.measurement-review button');
    await wait('#kb-save:enabled');
    assert.doesNotMatch(await page.$eval('.lines',el=>el.innerText),/Box/);
    await scan();
    await press('ArrowDown');
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2 &&
        !document.querySelector('#kb-save').disabled,{timeout:6000});
    const editCounts=process.argv.includes('--pack-counts');
    let held;
    if(process.argv.includes('--pack-park')){
        await press('F4');
        await wait('#park-confirm:focus');
        await press('Enter');
        await wait('#product-query:focus');
        held=await db.collection('sales').findOne();
        assert.equal(held.sale_process,'Hold');
        assert.equal(await stock(),1);
        const openHeld=async()=>{
            await wait('#parked:enabled');
            await page.focus('#parked');
            await press('Enter');
            const row='#parked-list .parked-entry > button:first-child';
            await wait(row);
            await page.focus(row);
            await press('Enter');
            await wait('#resume-hold[open]');
            await capture('held-pack');
            await wait('#collect-held:enabled');
            const lines=await page.$$eval('#resume-hold li',els=>els.map(el=>el.innerText));
            assert.match(lines[0],/1 Pc/);
            assert.match(lines[1],/1 Box/);
            await page.focus('#collect-held');
        };
        await openHeld();
        await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(5)}});
        await press('Enter');
        await wait('#leave-hold:focus');
        assert.match(await page.$eval('#held-alert',el=>el.innerText),/Selling unit changed/);
        assert.equal((await db.collection('sales').findOne()).sale_process,'Hold');
        assert.equal(await db.collection('stocklogs').countDocuments(),2);
        assert.equal(await stock(),1);
        await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(6)}});
        await page.reload({waitUntil:'domcontentloaded'});
        await openHeld();
        if(editCounts){
            await page.focus('#adjust-held');
            await press('Enter');
            await wait('#held-qty-0:focus');
            const labels=await page.$$eval('.held-count-row button:last-child',els=>els.map(e=>e.ariaLabel));
            assert.match(labels[0],/Croissant · Pc/);
            assert.match(labels[1],/Croissant · Box/);
            await press('ArrowDown');
            await wait('#held-qty-1:focus');
            if(process.argv.includes('--pack-short')){
                await press('+');
                await press('Enter');
                await wait('#held-qty-1[aria-invalid=true]:focus');
                assert.doesNotMatch(await page.$eval('#held-alert',el=>el.innerText),/cash|payment/i);
                await capture('review-short');
                assert.equal(await stock(),1);
                // Another till restocks before review and sells the box before confirmation.
                await items.updateOne({name:'Croissant'},{$set:{available_quantity:7}});
                await press('Enter');
                await wait('#held-given:focus');
                await items.updateOne({name:'Croissant'},{$set:{available_quantity:1}});
                await page.keyboard.type('500');
                await press('Enter');
                await wait('#collect-held:focus');
                const refused=page.waitForResponse(r=>r.url().includes('/sales/keyboard-held-cash/'));
                await press('Enter');
                const response=await refused;
                console.log('STATE insufficient stock',response.status(),(await response.json()).data?.code);
                await page.waitForFunction(()=>document.querySelector('#held-alert').innerText.trim().length>0,{timeout:6000});
                await capture('shortage');
                const original=await db.collection('sales').findOne();
                assert.equal(original.sale_process,'Hold');
                assert.equal(original.sales_total,250);
                assert.equal(await stock(),1);
                assert.equal(await db.collection('stocklogs').countDocuments(),2);
                assert.equal(response.status(),409);
                assert.match(await page.$eval('#held-alert',el=>el.innerText),/Not enough stock/);
                if(session.registerId){
                    const before=await db.collection('cashregister').findOne({register_status:'Opened'});
                    assert.equal(before.parked_checkout_locks?.length||0,0);
                    assert.equal(require('../../../api/src/helpers/register-tally').tally(before,{currencyDigits:session.digits}).get('cash'),10000);
                    await wait('#held-qty-1:focus');
                    assert.equal(await page.$eval('#held-qty-1',el=>el.value),'2');
                    await press('-');
                    console.log('STATE stock refusal preserved hold, stock and drawer, corrected box');
                }else{
                    assert.equal(original.parked_checkout_locks?.length||0,0);
                    await wait('#leave-hold:focus');
                    await press('Enter');
                    const row='#parked-list .parked-entry > button:first-child';
                    await wait(row);
                    await page.focus(row);
                    await press('Enter');
                    await wait('#resume-hold[open]');
                    await wait('#adjust-held:enabled');
                    await capture('refreshed');
                    await page.focus('#adjust-held');
                    await press('Enter');
                    await wait('#held-qty-0:focus');
                    await press('ArrowDown');
                    await wait('#held-qty-1:focus');
                    console.log('STATE registerless hold reopened with stock intact');
                }
            }
            await press('ArrowUp');
            await wait('#held-qty-0:focus');
            await press('+');
            await capture('pack-edit');
            await press('Enter');
            await wait('#held-given:focus');
            assert.equal(await page.$eval('#held-given',el=>el.value),'');
            assert.equal(await stock(),1);
            assert.equal((await db.collection('sales').findOne()).sales_total,250);
            await page.keyboard.type('300');
            await capture('pack-revised');
            await press('Enter');
            await wait('#collect-held:focus');
        }
        await press('Enter');
        await page.waitForSelector('#resume-hold[open]',{hidden:true,timeout:7000});
    }else await save();
    await page.waitForFunction(()=>!document.querySelector('.lines>div') && document.activeElement.id==='product-query',{timeout:8500});
    const sales=await db.collection('sales').find({}).toArray();
    assert.equal(sales.length,1);
    if(held){
        assert.equal(String(sales[0]._id),String(held._id));
        assert.equal(sales[0].payment_status,'Paid');
        assert.deepEqual(sales[0].items.map(i=>i.line_id),held.items.map(i=>i.line_id));
        console.log('STATE changed pack refused then held sale paid with original line references');
    }
    if(editCounts){
        assert.equal(sales[0].sales_total,290);
        assert.deepEqual(sales[0].items.map(i=>[i.item_unit,i.item_quantity]),[['Pc',2],['Box',1]]);
        assert.equal(await stock(),0);
        assert.equal(sales[0].change_due,10);
        assert.equal(await db.collection('stocklogs').countDocuments(),3);
        if(!session.registerId){
            console.log('STATE confirmed without register, stock zero, change 10');
            return;
        }
        const register=await db.collection('cashregister').findOne({register_status:'Opened'});
        assert.equal(require('../../../api/src/helpers/register-tally').tally(register,{currencyDigits:session.digits}).get('cash'),39000);
        console.log('STATE held piece changed to two, box unchanged, stock zero, change 10 drawer 390');
        return;
    }
    assert.equal(Number(sales[0].sales_total),250);
    assert.deepEqual(sales[0].items.map(i=>[i.item_unit,i.item_quantity,i.unit_conversion.factor]),[['Pc',1,1],['Box',1,6]]);
    assert.ok(sales[0].items.every(i=>i.line_id?.startsWith('pack_')));
    assert.equal(new Set(sales[0].items.map(i=>i.line_id)).size,2);
    assert.equal(await db.collection('stocklogs').countDocuments(),2);
    assert.equal(await stock(),1);
    console.log('STATE pack and piece saved once, stock 8 to 1, stale conversion refused');
    if(!process.argv.includes('--pack-returns'))return;
    const sale=sales[0];
    if(process.argv.includes('--shift-roundtrip'))assert.ok(session.registerId);
    const checkDrawer=async(refunded,count)=>{
        if(!session.registerId)return;
        const register=await db.collection('cashregister').findOne({register_status:'Opened'});
        assert.equal(String(register._id),session.registerId);
        assert.equal(register.refund_postings?.length||0,count);
        assert.equal(register.refund_locks?.length||0,0);
        const {tally}=require('../../../api/src/helpers/register-tally');
        const cash=tally(register,{currencyDigits:session.digits}).get('cash');
        assert.equal(cash,100*(100+250-refunded));
        console.log('STATE pack drawer',cash/100,'refund postings',count);
    };
    await checkDrawer(0,0);
    // A future box size must not change the stock or price of an earlier sale.
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(5)}});
    const reverse=process.argv.includes('--piece-first');
    const together=process.argv.includes('--pack-together');
    const sequence=together?[1]:reverse?[0,1]:[1,0];
    let refunded=0, restored=1;
    for(const [index,position] of sequence.entries()){
        const line=sale.items[position],unit=line.item_unit,amount=together?250:position?210:40;
        await wait('#find-return:enabled');
        await page.focus('#find-return');
        await press('Enter');
        await wait('#refund-number:focus');
        await page.keyboard.sendCharacter(sale.sales_id);
        await press('Enter');
        await wait('#refund .refund-line input:focus');
        await capture('return-lines-'+unit);
        const inputs='#refund .refund-line input';
        assert.equal(await page.$$eval(inputs,els=>els.length),2-index);
        if(!index){
            const boxRow='#refund .refund-line:nth-of-type(2)';
            assert.match(await page.$eval(boxRow,e=>e.innerText),/1 Box = 6 Pc/);
            assert.match(await page.$eval(boxRow+' input',e=>e.getAttribute('aria-label')),/1 Box = 6 Pc/);
            await page.keyboard.down('Control');
            await press('ArrowDown');
            assert.ok(await page.$(boxRow+' input:focus'));
            if(position===0)await press('ArrowUp');
            await page.keyboard.up('Control');
            assert.deepEqual(await page.$$eval(inputs,els=>els.map(el=>el.value)),['0','0']);
        }
        assert.equal(await page.$eval(inputs+':focus',el=>el.closest('.refund-line').dataset.line),line.line_id);
        assert.ok(await page.$eval(inputs+':focus',(el,unit)=>el.getAttribute('aria-label').includes(unit),unit));
        await press('ArrowUp');
        if(together){
            await page.keyboard.down('Control');
            await press('ArrowUp');
            await page.keyboard.up('Control');
            await press('ArrowUp');
            assert.deepEqual(await page.$$eval(inputs,els=>els.map(el=>el.value)),['1','1']);
        }
        await press('Enter');
        await wait('#refund footer button[type=button]:focus');
        const text=await page.$eval('#refund section',el=>el.innerText);
        console.log('STATE pack review',unit,text);
        assert.ok(text.includes('₹'+amount+'.00') && text.includes('1 '+unit),text);
        if(position)assert.match(text,/1 Box = 6 Pc/);
        else assert.doesNotMatch(text,/ = /);
        await capture('return-review-'+unit);
        if(together){
            assert.match(text,/1 Pc/);
            await page.setViewport({width:320,height:640});
            assert.ok(await page.$eval('#refund',el=>[el,el.querySelector('section')].every(
                node=>node.scrollWidth<=node.clientWidth+1)));
            await capture('review-narrow');
            await page.setViewport({width:1024,height:768});
            await wait('#refund footer button[type=button]:focus');
        }
        await press('Tab');
        await wait('#refund .primary:focus');
        await press('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund .primary').hidden &&
            document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000});
        await capture('returned-'+unit);
        const result=await db.collection('sales').findOne({_id:sale._id});
        refunded+=amount;
        restored+=together?7:position?6:1;
        assert.equal(await stock(),restored);
        assert.equal(result.items_return_total,refunded);
        assert.equal(result.return_refund_transactions.length,index+1);
        assert.equal(await db.collection('stocklogs').countDocuments(),together?4:3+index);
        const returned=result.items_return[index].returnArray.returnValue;
        assert.equal(returned.length,together?2:1);
        for(const original of together?sale.items:[line]){
            const row=returned.find(r=>r.line_id===original.line_id);
            assert.equal(row.item_unit,original.item_unit);
            assert.equal(row.unit_conversion.factor,original.unit_conversion.factor);
        }
        await checkDrawer(refunded,index+1);
        console.log('STATE returned',unit,'stock',restored,'cumulative refund',refunded);
        await press('Escape');
    }
};
