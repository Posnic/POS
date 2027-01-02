const assert=require('node:assert/strict');

module.exports=async function customerFields(page,db,session){
    const branches=db.collection('branches');
    const branch=await branches.findOne({branch_name:'Test Bakery'});
    assert.equal(String(branch._id),session.branch);
    const original=branch.sales_customer_fields;
    const reload=async fields=>{
        await branches.updateOne({_id:branch._id},{$set:{sales_customer_fields:fields}});
        const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-preview');
        await page.reload();
        const current=await (await reply).json();
        assert.equal(current.branch,session.branch);
        await page.waitForSelector('.keyboard-sale');
        return current;
    };
    const press=key=>page.keyboard.press(key);
    const open=async()=>{
        await press('F3');
        await page.waitForSelector('#new-name',{visible:true,timeout:4000});
        return page.$$eval('.customer-fields input',inputs=>inputs.map(i=>i.name+(i.required?':required':'')));
    };
    const name='Field sample '+Date.now();
    const people=db.collection('customers');
    const sales=await db.collection('sales').countDocuments();
    try{
        if(process.argv.includes('--no-customers')){
            const current=await reload(['city:required']);
            assert.equal(current.canCreate,false);
            assert.equal(current.customerFields,undefined);
            await press('F3');
            assert.equal(await page.$('#new-customer'),null);
            console.log('No customer configuration or creation for restricted cashier');
            return;
        }
        assert.equal(session.canCreate,true);
        if(original==null){
            assert.deepEqual(await open(),['name:required','phone','email','address']);
            await press('Escape');
        }
        const damaged=await reload(['phone','phone:required']);
        assert.equal(damaged.canCreate,false);
        assert.equal(damaged.customerFields,undefined);
        assert.equal(await page.$('#new-customer'),null);
        assert.ok(await page.$('#choose-customer'));
        assert.equal(await page.$eval('#product-query',input=>input.disabled),false);
        const nameOnly=await reload([]);
        assert.deepEqual(nameOnly.customerFields,[]);
        assert.deepEqual(await open(),['name:required']);
        await press('Escape');
        for(const choice of ['grid','modern','keyboard']){
            await page.select('.layout-choice',choice);
            if(choice==='grid'){
                await page.click('#choose-customer');
                await page.waitForSelector('#customer-picker[open] #new-customer',{visible:true,timeout:4000});
            }
            if(choice!=='keyboard'){
                await page.click('#new-customer');
                await page.waitForSelector('#new-name',{visible:true,timeout:4000});
                assert.equal(await page.$$eval('.customer-fields input',items=>items.length),1);
                await press('Escape');
                if(choice==='grid')await press('Escape');
            }
        }
        console.log('Malformed list blocked only creation. Name-only preference shared by all layouts.');
        await page.emulateTimezone('America/Los_Angeles');
        await reload(['date_of_birth:required','city:required']);
        assert.deepEqual(await open(),['name:required','date_of_birth:required','city:required']);
        await page.keyboard.type(name);
        await press('Enter');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'new-date_of_birth');
        await page.$eval('#new-date_of_birth',input=>{
            input.value='2000-02-29';
            input.dispatchEvent(new Event('input',{bubbles:true}));
        });
        await page.$eval('#customer-entry form',form=>form.requestSubmit());
        assert.equal(await page.evaluate(()=>document.activeElement.id),'new-city');
        assert.equal(await people.countDocuments({name}),0);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/city.png'});
        await page.keyboard.type('Kyoto');
        await press('Enter');
        await page.waitForFunction(n=>document.querySelector('#choose-customer').textContent===n,{timeout:6000},name);
        const person=await people.findOne({name});
        assert.equal(person.city,'Kyoto');
        assert.equal(person.date_of_birth,'2000-02-29');
        assert.equal(await people.countDocuments({name}),1);
        assert.equal(await db.collection('sales').countDocuments(),sales);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        console.log('Name-only, required birthday and city, date-only persistence and focus passed');
    }finally{
        await branches.updateOne({_id:branch._id},original===undefined?
            {$unset:{sales_customer_fields:1}}:{$set:{sales_customer_fields:original}});
    }
};
