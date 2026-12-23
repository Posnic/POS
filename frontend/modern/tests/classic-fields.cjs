const assert=require('node:assert/strict');

// Persist only against the disposable sandbox. Desktop checks the payload without changing preferences.
module.exports=async function classicFields(page,fixture){
    await page.waitForFunction(()=>location.hash==='#/dashboard');
    await page.setCacheEnabled(false);
    const read=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/branches/getOneStore'));
    await page.evaluate(()=>{location.hash='#/settings/general';});
    const response=await read;
    console.log('Classic branch response',response.status());
    const access=await response.json();
    assert.equal(access.canConfigureCheckoutFields,true);
    await page.waitForFunction(()=>window.$('#checkout_customer_settings').data('checkoutPolicy')?.editable);
    const field='#sale_ask_phone';
    await page.waitForSelector(field,{visible:true});
    const disabled=await page.$$eval('#sales_sms,#sales_mail,#whatsapp_receipt',nodes=>nodes.map(n=>n.disabled));
    assert.deepEqual(disabled,Array(3).fill(!access.canManageReceiptAutomation));
    console.log('Classic settings loaded, receipt controls matched permissions');
    if(fixture){
        const branch=fixture.db.collection('branches');
        const filter={branch_name:'Test Bakery'};
        assert.equal(await branch.countDocuments(filter),1);
        assert.equal(access.data.sales_team_enable,true);
        assert.equal(await page.$eval('#sales_team_enable',node=>node.checked),true);
        const other=await page.browser().newPage();
        try{
            await other.goto(fixture.origin+'/public/dashboard.html');
            await other.waitForFunction(()=>location.hash==='#/dashboard');
            const updated=await other.evaluate(()=>new Promise(resolve=>PosnicPro.put({
                url:'settings/group/preferences',data:JSON.stringify({sales_customer_fields:['city:required']})
            },r=>resolve(r.type),()=>resolve('error'))));
            assert.equal(updated,'success');
            const disabledTeam=await other.evaluate(()=>new Promise(resolve=>PosnicPro.put({
                url:'settings/group/features',data:JSON.stringify({sales_team_enable:false})
            },r=>resolve(r.type),()=>resolve('error'))));
            assert.equal(disabledTeam,'success');
        }finally{await other.close();}
        assert.deepEqual((await branch.findOne(filter)).sales_customer_fields,['city:required']);
        assert.equal((await branch.findOne(filter)).sales_team_enable,false);
        const save=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/setting/updateCommonSettings'),{timeout:15000});
        await page.evaluate(()=>{
            document.querySelector('#sales_prefix').value='BKT';
            document.querySelector('#tax_discount_add').requestSubmit();
        });
        const result=await save;
        console.log('Classic save result',result.status(),(await result.json()).type);
        assert.equal((await result.json()).type,'success');
        assert.equal('sales_team_enable' in JSON.parse(result.request().postData()),false);
        const saved=await branch.findOne(filter);
        assert.equal(saved.sales_team_enable,false);
        console.log('Classic preserved independent Sales Team disable');
        assert.equal(saved.sales_prefix,'BKT');
        assert.deepEqual(saved.sales_customer_fields,['city:required']);
        console.log('Classic persisted prefix without replacing newer checkout policy');
    }
    const payload=()=>page.evaluate(()=>{
        const put=PosnicPro.put;
        let result;
        try{
            PosnicPro.put=params=>{
                if(params.url==='setting/updateCommonSettings'){
                    const data=JSON.parse(params.data);
                    result={fields:data.sales_customer_fields,
                        receiptKeys:['sales_sms','sales_mail','whatsapp_receipt'].filter(key=>key in data)};
                }
            };
            PosnicPro.settings.updateCommonSetting();
            return result;
        }finally{PosnicPro.put=put;}
    });
    const initial=await payload();
    assert.ok(initial);
    assert.equal(initial.fields,undefined);
    assert.deepEqual(initial.receiptKeys,[]);
    await page.select(field,'required');
    const changed=await payload();
    assert.deepEqual(changed.receiptKeys,[]);
    assert.ok(changed.fields.includes('phone:required'));
    console.log('Classic unrelated save omitted fields and edited save included required phone');
};
