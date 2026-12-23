const assert=require('node:assert/strict');

module.exports=async function customerChanges(page,db,session,manager=page,foreign='000000000000000000000000'){
    const branches=db.collection('branches'),people=db.collection('customers');
    const branch=await branches.findOne({branch_name:'Test Bakery'});
    assert.equal(String(branch._id),session.branch);
    const update=async fields=>{
        const status=await manager.evaluate(fields=>new Promise(resolve=>window.PosnicPro.put({
            url:'settings/group/preferences',data:JSON.stringify({sales_customer_fields:fields}),
            quietStatuses:[400,403,409,422]
        },res=>resolve(res?.type==='error'?'error':'saved'),xhr=>resolve(xhr.status))),fields);
        console.log('Settings API',status);
        assert.equal(status,'saved');
        assert.deepEqual((await branches.findOne({_id:branch._id})).sales_customer_fields,fields);
    };
    const original=branch.sales_customer_fields;
    const sales=await db.collection('sales').countDocuments();
    const name='Policy sample '+Date.now();
    const press=key=>page.keyboard.press(key);
    const submit=async()=>{
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/customers' &&
            r.request().method()==='POST',{timeout:9000});
        await press('Enter');
        return (await reply).status();
    };
    try{
        await update(['city:required']);
        const rejected=await page.evaluate(async({branch,name,foreign})=>{
            const submit=(scope,extra)=>new Promise(resolve=>window.PosnicPro.post({
                url:'customers',quietStatuses:[403,409],
                data:JSON.stringify({name,...extra,checkout_form:{branch:scope,fields:['city:required']}})
            },()=>resolve(201),xhr=>resolve(xhr.status)));
            return [
                await submit(foreign,{city:'Kyoto'}),
                await submit(branch,{}),
                await submit(branch,{city:'Kyoto',address:'Removed field'})
            ];
        },{branch:session.branch,name,foreign});
        assert.deepEqual(rejected,[403,409,409]);
        assert.equal(await people.countDocuments({name}),0);
        console.log('Wrong branch, missing required and hidden field all refused before customer creation');
        await update(['email','address']);
        await page.reload();
        await page.waitForSelector('.keyboard-sale');
        await press('F2');
        await page.keyboard.type('Cro');
        await press('Enter');
        await page.waitForSelector('#kb-save:enabled');
        await press('F3');
        await page.waitForSelector('#new-name',{visible:true});
        await page.keyboard.type(name);
        await press('Tab');
        await page.keyboard.type('till@example.invalid');
        await press('Tab');
        await page.keyboard.type('Example Street');
        await update(['address','city:required']);
        const status=await submit();
        console.log('Changed configuration',status,'new records',await people.countDocuments({name}));
        assert.equal(status,409);
        assert.equal(await people.countDocuments({name}),0);
        await page.waitForFunction(()=>document.activeElement.id==='new-city',{timeout:4500});
        assert.equal(await page.$('#new-email'),null);
        const warning=await page.$eval('#customer-error',el=>el.textContent);
        assert.match(warning,/Email · Hidden/);
        assert.match(warning,/City · Required/);
        assert.ok(!warning.includes('@'));
        assert.equal(await page.$eval('#new-name',el=>el.value),name);
        assert.equal(await page.$eval('#new-address',el=>el.value),'Example Street');
        const viewport=page.viewport();
        await page.setViewport({width:320,height:480});
        await page.$eval('#new-city',input=>input.scrollIntoView({block:'center'}));
        const geometry=await page.$eval('#customer-entry',dialog=>{
            const footer=dialog.querySelector('footer').getBoundingClientRect();
            const bounds=dialog.getBoundingClientRect();
            const field=dialog.querySelector('#new-city').getBoundingClientRect();
            return {gap:bounds.bottom-footer.bottom,clear:field.bottom<=footer.top};
        });
        assert.ok(geometry.gap<=2 && geometry.clear,JSON.stringify(geometry));
        await page.setViewport(viewport);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/review.png'});
        await page.keyboard.type('Kyoto');
        // A second, less restrictive change still requires a fresh confirmation.
        await update(['city']);
        const conflict=page.waitForResponse(r=>new URL(r.url()).pathname==='/customers' && r.status()===409);
        await page.keyboard.down('Enter');
        await conflict;
        await page.waitForFunction(()=>document.activeElement.id==='save-customer');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        assert.equal(await page.$eval('#save-customer',el=>el.disabled),false);
        assert.equal(await people.countDocuments({name}),0);
        assert.equal(await page.$('#new-address'),null);
        assert.equal(await page.$eval('#new-city',el=>el.value),'Kyoto');
        assert.equal(await submit(),201);
        await page.waitForFunction(n=>document.querySelector('#choose-customer').textContent===n,{},name);
        const person=await people.findOne({name});
        assert.equal(await people.countDocuments({name}),1);
        assert.equal(person.city,'Kyoto');
        assert.ok(!person.email && !person.address && !person.checkout_form);
        assert.equal(await db.collection('sales').countDocuments(),sales);
        await page.waitForSelector('#kb-save:enabled');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        assert.ok(await page.$eval('.lines',el=>el.textContent.includes('Croissant')));
        console.log('Two field changes reviewed. One customer, retained basket, no sale.');
    }finally{
        await branches.updateOne({_id:branch._id},original===undefined?
            {$unset:{sales_customer_fields:1}}:{$set:{sales_customer_fields:original}});
    }
};
