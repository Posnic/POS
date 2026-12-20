'use strict';
const assert=require('node:assert/strict');

module.exports=async function correct({page,db,touch,lost,key,capture,errors,state,verifyFloat}){
    await key('F9');
    await page.waitForSelector('#confirm:enabled',{visible:true});
    await page.click('#confirm');
    await page.waitForFunction(()=>document.querySelector('#receipt-status').textContent.includes('Cash sale recorded'));
    const [sale]=(await state('Original')).docs;
    const call=(path,data)=>page.evaluate(({path,data})=>new Promise(resolve=>{
        PosnicPro.post({url:'sales/modern/'+path,data:JSON.stringify({...data,register_id:PosnicPro.local.get('cash_register_id')}),quietStatuses:[409,422,500]},
            body=>resolve(body),xhr=>resolve({error:xhr.status,code:xhr.responseJSON?.code}));
    }),{path,data});
    if(touch)await page.setViewport({width:390,height:768,hasTouch:true});
    const press=async s=>{
        await page.waitForSelector(s,{visible:true,timeout:6000});
        if(touch)await page.tap(s);
        else{await page.focus(s);await key('Enter');}
    };
    const dialog='#bill-correction',field=dialog+' input';
    if(touch)await press('#receipt-status button');
    else{
        await press('#find-receipt');
        await press('#browse-receipts');
        await press('#receipt-picker li button');
    }
    await press('#correct-bill');
    await page.waitForSelector(field,{visible:true});
    const changeTo=async n=>{
        await page.focus(field);
        await page.$eval(field,el=>el.select());
        await page.keyboard.type(String(n));
        await press(dialog+' [type=submit]');
        await page.waitForSelector(dialog+' footer button:last-child:not([hidden]):enabled',{timeout:6000});
        assert.ok(await page.$eval(dialog,el=>el.scrollWidth<=el.clientWidth+1));
        console.log('Review',await page.$eval(dialog,el=>el.innerText));
    };
    const confirm=async()=>{
        const next=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/retail-confirm');
        await press(dialog+' footer button:last-child');
        return next;
    };
    await changeTo(3);
    await capture('review');
    await key('F1');
    await capture('keytips');
    assert.deepEqual(await page.$$eval('.sale-keytip',els=>els.map(el=>[el.closest('dialog')?.id,el.textContent])),
        [['bill-correction','Esc']]);
    await key('Escape');
    assert.ok(await page.$('#bill-correction[open]'));
    assert.equal(await page.$('.sale-keytip'),null);
    if(touch){
        const contrast=require('./contrast.cjs');
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...presets,'custom']){
            await page.evaluate(async name=>{
                document.documentElement.dir=name==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
            },preset);
            for(const selector of ['h2','input','dd','p','footer button:last-child']){
                const ratio=await contrast(page,dialog+' '+selector);
                assert.ok(ratio>=4.5,preset+' '+selector+' '+ratio);
            }
            assert.ok(await page.$eval(dialog,d=>d.scrollWidth<=d.clientWidth+1 &&
                [...d.querySelectorAll('button:not([hidden]),input')].every(el=>el.offsetHeight>=44)));
            if(preset==='dark'||preset==='custom')await capture(preset);
        }
        console.log('Themes',presets,'and custom RTL');
        await page.evaluate(()=>{
            document.documentElement.dir='ltr';
            PosnicPro.themeManager.applyTheme({preset:'default'});
        });
    }
    await key('Escape');
    await page.waitForSelector(dialog+':not([open])');
    assert.deepEqual((await state('Cancel')).docs,[sale]);
    await press('#correct-bill');
    await changeTo(3);
    const item=db.collection('items');
    await item.updateOne({name:'Croissant'},{$set:{available_quantity:1}});
    const refused=await confirm();
    assert.equal(refused.status(),409);
    assert.equal((await refused.json()).code,'retail_stock_shortage');
    await page.waitForFunction(()=>document.querySelector('#bill-correction [role=alert]').textContent.includes('stock'));
    await capture('short');
    assert.deepEqual((await state('Shortage')).docs,[sale]);
    await changeTo(2);
    await capture('corrected');
    const originalReview=await call('receipt-lookup',{number:sale.sales_id});
    const edit={id:String(sale._id),revision:originalReview.correction.revision,quantities:[2]};
    const pricing=await call('retail-review',edit);
    for(const patch of [{total:81},{pricing:'0'.repeat(64)},{quantities:[1.5]}]){
        const altered=await call('retail-confirm',{...edit,...pricing,...patch});
        assert.ok([409,422].includes(altered.error));
    }
    assert.deepEqual((await state('Altered terms refused')).docs,[sale]);
    const result=await confirm();
    assert.equal(result.status(),lost?503:200);
    if(lost){
        await page.waitForFunction(()=>document.querySelector('#bill-correction [role=alert]').textContent.includes('unconfirmed'));
        assert.ok(await page.$$eval('#bill-correction footer button',buttons=>buttons.slice(1).every(b=>b.hidden)));
        assert.match(await page.$eval(dialog,el=>el.innerText),/80[.]00/);
        assert.doesNotMatch(await page.$eval(dialog,el=>el.innerText),/Collect cash/);
        await capture('unknown');
        await press(dialog+' footer button');
    }
    await page.waitForFunction(message=>document.querySelector('#saved-receipt [role=alert]').textContent.includes(message),
        {},lost?'Check this bill':'Bill updated');
    const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
    await frame.waitForSelector('.rd-totals');
    assert.match(await frame.evaluate(()=>document.body.innerText),/80[.]00/);
    await frame.evaluate(()=>document.querySelector('.rd-totals').scrollIntoView({block:'center'}));
    await capture('saved');
    const sent=JSON.parse(result.request().postData());
    assert.equal((await call('retail-confirm',sent)).error,409);
    const final=await state('Stale confirmation refused');
    assert.equal(final.stock,0);
    assert.equal(final.logs,2);
    assert.equal(final.docs.length,1);
    const [saved]=final.docs;
    for(const k of ['_id','sales_id','date','created_date','user_id','customer_id','salesperson_credit'])
        assert.deepEqual(saved[k],sale[k],k);
    assert.equal(saved.sales_total,80);
    assert.equal(saved.changes.length,sale.changes.length+1);
    const shift=await db.collection('cashregister').findOne({});
    assert.equal(shift.register_sales.length,1);
    assert.equal(shift.register_sales[0].register_amount,80);
    await verifyFloat(db,shift,105);
    if(!touch){
        await key('Escape');
        await page.waitForFunction(()=>document.activeElement.matches('#receipt-picker li button') &&
            document.activeElement.textContent.includes('80.00'));
        await capture('refreshed');
        await key('Enter');
    }
    await press('#correct-bill');
    await changeTo(1);
    await capture('decrease');
    assert.equal((await confirm()).status(),200);
    await page.waitForFunction(()=>!document.querySelector('#bill-correction').open);
    const reduced=await state('Cash given back');
    assert.equal(reduced.stock,1);
    assert.equal(reduced.docs[0].sales_total,40);
    assert.equal(reduced.logs,3);
    await verifyFloat(db,await db.collection('cashregister').findOne({}),65);
    assert.deepEqual(errors,[]);
    console.log('PASS Modern corrected one paid bill, drawer and stock');
};
