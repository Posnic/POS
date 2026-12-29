const assert=require('node:assert/strict');
const code='8123000002186';
const packs=factor=>[{unit:'Box',factor,price:210,whole_units:true}];
exports.seed=async db=>{
    assert.equal((await db.collection('items').updateOne({name:'Croissant'},{$set:{
        unit:'Pc',available_quantity:8,quantity:8,barcodes:[code],selling_units:packs(6)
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
    assert.equal(await preview([piece,box]),200);
    for(const invalid of [[box,{...piece,line_id:'pack_a'}],[box,{...box,line_id:'pack_c'}],
        [{...box,item_quantity:.5}],[{...box,counter_pack:{base:'Pc',factor:5}}],
        [{...piece,item_unit:'Case'}],[{...box,line_id:undefined}]])assert.equal(await preview(invalid),422);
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
    await page.setViewport({width:1024,height:768});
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
