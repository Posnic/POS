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
    const fromLookup=async query=>{
        await page.keyboard.down('Alt');
        try{await press('c');}finally{await page.keyboard.up('Alt');}
        await page.waitForSelector('#customer-picker input:focus');
        await page.keyboard.sendCharacter(query);
        await press('F3');
        await page.waitForSelector('#new-name:focus',{timeout:5000});
    };
    const back=async query=>{
        await press('Escape');
        await page.waitForSelector('#customer-picker input:focus',{timeout:5000});
        assert.equal(await page.$eval('#customer-picker input',el=>el.value),query);
        await press('Escape');
    };
    const email='test+counter@example.invalid';
    const phone='(202) 555-0136';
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
        for(const query of [email,phone]){
            await fromLookup(query);
            assert.equal(await page.$eval('#new-name',el=>el.value),'');
            assert.equal(await page.$('#new-email,#new-phone'),null);
            await back(query);
        }
        console.log('STATE hidden contacts stayed out of Name, Escape preserved the search');
        if(process.argv.includes('--customer-prefill')){
            await reload(['phone','email']);
            await press('F2');
            await page.keyboard.type('Cro');
            await press('Enter');
            await page.waitForSelector('#kb-save:enabled');
            const formatted='+١ (٢٠٢) ٥٥٥‑٠١٣٦';
            const canonical='+12025550136';
            const lookup=async query=>{
                await page.keyboard.down('Alt');
                try{await press('c');}finally{await page.keyboard.up('Alt');}
                await page.waitForSelector('#customer-picker input:focus',{timeout:5000});
                const result=page.waitForResponse(r=>{
                    const url=new URL(r.url());
                    return url.pathname==='/customers/getCustomersAjaxList' && url.searchParams.get('query')===query;
                },{timeout:5000});
                await page.keyboard.sendCharacter(query);
                return (await (await result).json()).suggestions;
            };
            const peopleBefore=await people.countDocuments();
            const existing=await people.insertOne({name:'Known Buyer',phone:canonical,license:branch.license,branch_id:branch._id});
            assert.deepEqual((await lookup('+1 (202) 555-0136')).map(row=>row.id),[String(existing.insertedId)]);
            await press('Escape');
            assert.deepEqual((await lookup(formatted)).map(row=>row.id),[String(existing.insertedId)]);
            await people.updateOne({_id:existing.insertedId},{$set:{phone:'+1 (202) 555-0136'}});
            await press('F3');
            await page.waitForSelector('#new-name:focus',{timeout:4000});
            assert.equal(await page.$eval('#new-phone',el=>el.value),formatted);
            assert.equal(await page.$eval('#new-name',el=>el.value),'');
            await page.keyboard.type('Another Buyer');
            const create=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/customers',{timeout:5000});
            await press('Enter');
            assert.equal(JSON.parse((await create).postData()).phone,canonical);
            await page.waitForSelector('#new-phone:focus[aria-invalid=true]',{timeout:5000});
            assert.equal(await people.countDocuments(),peopleBefore+1);
            await back(formatted);
            console.log('STATE formatted and Arabic phone found, duplicate refused');
            const count=await people.countDocuments();
            const basket=()=>page.$eval('.lines',el=>el.innerText);
            const before=await basket();
            for(const [layout,query,target] of [['keyboard',email,'email'],['grid',phone,'phone'],['modern','Rina 42','name']]){
                await page.select('.layout-choice',layout);
                await fromLookup(query);
                const values=await page.$$eval('.customer-fields input',els=>Object.fromEntries(els.map(el=>[el.name,el.value])));
                assert.deepEqual(values,{name:'',email:'',phone:'',[target]:query});
                await back(query);
            }
            await page.select('.layout-choice','keyboard');
            await fromLookup(email);
            await press('Enter');
            assert.ok(await page.$('#new-name:focus[aria-invalid=true][aria-describedby=customer-error]'));
            assert.equal(await page.$eval('#customer-error',el=>el.innerText),'Enter a customer name.');
            assert.equal(await page.$('#new-email[aria-describedby], #new-phone[aria-describedby]'),null);
            await press('Tab');
            await page.keyboard.type('2');
            await press('Backspace');
            await page.keyboard.sendCharacter('０２０２ ５５５ ０１３７');
            assert.ok(await page.$('#new-name[aria-invalid=true]'));
            await page.keyboard.down('Shift');
            try{await press('Tab');}finally{await page.keyboard.up('Shift');}
            assert.ok(await page.$('#new-name:focus'));
            assert.equal(await people.countDocuments(),count);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/name-required.png'});
            await page.keyboard.type('Example Buyer');
            assert.equal(await page.$('#new-name[aria-invalid],#new-name[aria-describedby],#customer-error:not(:empty)'),null);
            await press('Enter');
            await page.waitForSelector('#product-query:focus',{timeout:6000});
            await page.waitForSelector('#kb-save:enabled');
            assert.equal(await people.countDocuments({name:'Example Buyer',email,phone:'02025550137'}),1);
            assert.equal(await people.countDocuments(),count+1);
            assert.equal(await basket(),before);
            assert.equal(await db.collection('sales').countDocuments(),sales);
            console.log('STATE lookup contact placed correctly in all layouts, cancelled and saved once, basket retained');
            return;
        }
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
