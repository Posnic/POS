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
        const preview=(product,quantity,unit)=>page.evaluate(line=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-preview',quietStatuses:[422],
            data:JSON.stringify({items:[line],extra_discount:0,extra_discount_type:'price',customer_id:''})
        },()=>resolve(200),xhr=>resolve(xhr.status))),{item_id:product.id,item_quantity:quantity,item_unit:unit});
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
        await press('F7');
        await wait('.sandbox-receipt[open] section:not([hidden])');
        const receipt=await page.$eval('.sandbox-receipt',el=>el.innerText);
        assert.match(receipt,/0\.305 kg/);
        assert.match(receipt,/Cash\s*₹122\.00/);
        await shot('receipt');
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
    }catch(error){
        await shot('failure');
        console.log('STATE weight failure',await page.evaluate(()=>['#weight-feedback','#scan-notice','#stock-notice','.lines','.total'].map(s=>document.querySelector(s)?.innerText?.slice(0,95))));
        throw error;
    }
};
