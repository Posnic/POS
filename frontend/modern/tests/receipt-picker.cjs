'use strict';

const assert=require('node:assert/strict');

module.exports=async({db,sale,page,key,press,capture,check,touch})=>{
    const sales=db.collection('sales');
    const bills=Array.from({length:13},(_,i)=>({
        license:sale.license,branch_id:i===12?new sale.branch_id.constructor():sale.branch_id,
        sales_id:'BROWSE-'+i,customer_name:i===0?'Asha [East]':'Nila',sale_process:i===11?'Hold':'Add',
        date:new Date(Date.UTC(2020,0,i+1,12)),sales_total:5,items_total:5,payment_status:i===1?'Unpaid':'Paid',
        payment_mode:'Cash',currencyCode:'INR',currencyDigits:2,
    }));
    const seeded=await sales.insertMany(bills);
    const dialog='#receipt-picker',row=dialog+' li button',form=dialog+' form';
    const load=async action=>{
        const response=page.waitForResponse(r=>r.url().includes('receipt_picker=true'),{timeout:10000});
        await action();
        const result=await response;
        const body=await result.json();
        console.log('Browse',result.status(),body.message,body.data?.total,body.data?.summary?.count);
        assert.equal(result.status(),200);
        await page.waitForFunction(()=>!document.querySelector('#receipt-picker ol').hasAttribute('aria-busy'));
        assert.ok(await page.$eval('#receipt-picker',d=>d.scrollWidth<=d.clientWidth+1));
        assert.ok(body.data.summary.count<=body.data.total);
        assert.ok(body.data.list.every(r=>!('customer_phone' in r)&&!('items' in r)));
        return body.data;
    };
    try{
        const all=await load(()=>press('#browse-receipts'));
        assert.equal(all.total,12);
        assert.equal(all.list.length,10);
        assert.equal(all.summary.count,11);
        assert.equal(all.summary.currencies.reduce((sum,c)=>sum+c.total,0),90);
        assert.match(await page.$eval('#receipt-picker [role=status]',el=>el.textContent),/Paid sales 11/);
        await capture('browse');
        if(touch){
            const contrast=require('./contrast.cjs');
            const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...presets,'custom']){
                await page.evaluate(async preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                        ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                for(const selector of ['h2','label','small','summary','input','button','.primary','li button'])
                    assert.ok(await contrast(page,dialog+' '+selector)>=4.5,preset+' '+selector);
                assert.ok(await page.$eval(dialog,el=>el.scrollWidth<=el.clientWidth+1 &&
                    [...el.querySelectorAll('button,input,summary')].filter(n=>n.offsetHeight)
                        .every(n=>n.offsetHeight>=44 && n.scrollWidth<=n.clientWidth+1)),preset);
                if(['default','dark','custom'].includes(preset))await capture('browse-'+preset);
            }
            console.log('PASS history 320 contrast, sizes and overflow',presets.length,'themes plus RTL custom');
        }
        // Simulate a lost reply after an authorized page-two read. Retry
        // must keep the requested page and must not submit a new sale.
        await page.evaluate(()=>{
            const get=PosnicPro.get;
            PosnicPro.get=function(params,done,fail){
                if(params.url!=='sales' || params.data?.receipt_picker!=='true' || params.data.page!==2)
                    return get.apply(this,arguments);
                PosnicPro.get=get;
                return get.call(this,params,()=>fail({status:503}),fail);
            };
        });
        await press(dialog+' footer button:last-child');
        await page.waitForSelector(dialog+' [role=alert]:not(:empty)',{timeout:6000});
        await capture('page-error');
        assert.equal(await page.$eval(form+' .primary',el=>el.textContent),'Retry');
        assert.equal(await page.$eval(form+' .primary',el=>el===document.activeElement),true);
        const second=await load(()=>touch?press(form+' .primary'):key('Enter'));
        console.log('Retry returned page',second.current_page);
        assert.equal(second.current_page,2);
        await capture('page-retry');
        assert.equal(second.list.length,2);
        assert.equal(second.list[1].sales_id,'BROWSE-0');
        await page.type(form+' [name=customer]','[East]');
        const match=await load(()=>key('Enter'));
        assert.equal(match.total,1);
        assert.equal(match.list[0].sales_id,'BROWSE-0');
        assert.equal(match.summary.currencies[0].total,5);
        await capture('browse-customer');
        await page.type(form+' [name=customer]','missing');
        assert.equal((await load(()=>key('Enter'))).total,0);
        assert.equal(await page.$(row),null);
        assert.equal(await page.$eval('#receipt-picker footer',el=>getComputedStyle(el).display),'none');
        await capture('browse-empty');
        const clear=await load(()=>press(form+' button'));
        assert.equal(clear.total,12);
        if(touch)await press(form+' summary');
        await page.$eval('#receipt-picker [name=day]',el=>{
            el.value='2020-01-01';
            el.dispatchEvent(new Event('input',{bubbles:true}));
        });
        const day=await load(()=>press(form+' .primary'));
        assert.equal(day.total,1);
        assert.equal(day.list[0].sales_id,'BROWSE-0');
        await load(()=>press(form+' button'));
        const oldest=await load(()=>page.select(form+' select','date_asc'));
        assert.equal(oldest.list[0].sales_id,'BROWSE-0');
        await load(()=>press(form+' button'));
        await page.type(form+' [name=number]','#'+sale.sales_id.slice(0,-1));
        const one=await load(()=>key('Enter'));
        assert.equal(one.total,1);
        await press(row);
        await check('browse');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('#receipt-picker li button')),true);
        assert.equal(await page.$eval(form+' [name=number]',n=>n.value),'#'+sale.sales_id.slice(0,-1));
        await key('Escape');
        assert.ok(await page.$('#receipt-lookup[open]'));
        await page.focus('#receipt-query');
        console.log('PASS receipt history pagination, totals, branch, held exclusion, customer, number, focus',touch);
    }finally{
        await sales.deleteMany({_id:{$in:Object.values(seeded.insertedIds)}});
    }
};
