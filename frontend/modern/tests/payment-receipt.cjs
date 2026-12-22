'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,sale,key,touch,capture,due,paid,lookup})=>{
    const snapshots=async()=>Promise.all(['sales','transaction','stocklogs','cashregister'].map(
        collection=>db.collection(collection).find({}).toArray()));
    const before=await snapshots();
    const press=selector=>touch?page.tap(selector):page.click(selector);
    const label=lookup?'paid':'partial';
    const check=async name=>{
        await page.waitForSelector('#saved-receipt iframe',{timeout:6000});
        await page.select('#saved-receipt label select','58');
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="58"]');
        const text=await frame.evaluate(()=>document.body.innerText);
        console.log('Receipt',name,text.replace(/\s+/g,' '));
        assert.ok(text.includes(sale.sales_id)&&text.includes(paid)&&text.includes(due)&&text.includes('6.25'),text);
        await frame.evaluate(()=>document.querySelector('.rd-totals').scrollIntoView({block:'end'}));
        await capture('payment-'+name);
        await key('Escape');
        await page.waitForSelector('#saved-receipt:not([open])');
    };
    assert.ok(await page.$eval(touch?'#receipt-status .receipt-number':'#sale-cart .receipt-number',el=>{
        const range=document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length===1&&getComputedStyle(el).direction==='ltr';
    }));
    await press(touch?'#receipt-status button':'#sale-cart > [role=status] button');
    await check(label);
    if(lookup){
        await page.reload();
        await page.waitForSelector('#find-receipt:enabled',{timeout:15000});
        if(touch)await press('#open-cart');
        await press('#find-receipt');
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
                for(const selector of ['h2','label','small','input','button','.primary'])
                    assert.ok(await contrast(page,'#receipt-lookup '+selector)>=4.5,preset+' '+selector);
                assert.ok(await page.$eval('#receipt-lookup',el=>el.scrollWidth<=el.clientWidth+1&&
                    [...el.querySelectorAll('button,input')].every(node=>node.offsetHeight>=44&&node.scrollWidth<=node.clientWidth+1)),preset);
                if(['default','dark','custom'].includes(preset))await capture('lookup-'+preset);
            }
            console.log('PASS receipt lookup contrast and bounds at 320',presets.length,'presets plus custom RTL');
        }
        await require('./receipt-picker.cjs')({db,sale,page,key,press,capture,check,touch});
        await key('F1');
        await page.waitForSelector('#receipt-lookup .sale-keytip',{timeout:4000});
        await key('Escape');
        assert.ok(await page.$('#receipt-lookup[open]'));
        await page.type('#receipt-query','not-a-bill');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#receipt-lookup [role=alert]').innerText.includes('branch'),{timeout:5000});
        assert.equal(await page.$('#saved-receipt iframe'),null);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'receipt-query');
        await capture('receipt-missing');
        assert.ok(await page.$eval('#receipt-lookup',el=>el.scrollWidth<=el.clientWidth+1));
        // Current tills enforce uniqueness. The controller tests also cover
        // ambiguous records from installations predating this index.
        await assert.rejects(db.collection('sales').insertOne({
            license:sale.license,branch_id:sale.branch_id,sales_id:sale.sales_id
        }),error=>error.code===11000&&error.keyPattern?.sales_id===1);
        console.log('PASS duplicate receipt number refused by database');
        const reply=page.waitForResponse(result=>result.url().endsWith('/sales/modern/receipt-lookup'));
        await page.$eval('#receipt-query',(field,number)=>{
            field.value=number;
            field.form.requestSubmit();
            field.form.querySelector('[type=button]').click();
        },sale.sales_id);
        assert.equal((await reply).status(),200);
        await press('#find-receipt');
        assert.equal(await page.$('#saved-receipt[open]'),null);
        assert.equal(await page.$eval('#receipt-query',el=>el.value),'');
        await page.keyboard.type('#'+sale.sales_id);
        await capture('receipt-search');
        await key('Enter');
        await check('recovered');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'find-receipt');
    }
    assert.deepEqual(await snapshots(),before);
    console.log('PASS payment receipt',label,'paid',paid,'due',due,'sale, stock, ledger, register unchanged');
};
