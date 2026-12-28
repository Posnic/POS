const assert=require('node:assert/strict');

module.exports=async(page,db,snap,desktop=false,namesakes=process.argv.includes('--namesakes'))=>{
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch?.license);
    const customers=db.collection('customers'),sales=db.collection('sales');
    const phone='2025550189';
    const scope={branch_id:branch._id,license:branch.license};
    const name=namesakes?'QA Willow Lee':'';
    const record={...scope,name,phone,demo_pack:'training',status:'active'};
    assert.equal(await customers.countDocuments({...scope,phone}),0);
    const initial=await page.$eval('.layout-choice',el=>el.value);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:12000});
    const press=key=>page.keyboard.press(key);
    const before=await sales.countDocuments(scope);
    const other={...record,phone:'2025550148'};
    if(namesakes)assert.equal(await customers.countDocuments({...scope,name}),0);
    const first=namesakes && await customers.insertOne(other);
    const {insertedId}=await customers.insertOne({...record});
    const extra=[];
    const linked={...scope,customer_id:{$in:[insertedId,String(insertedId)]}};
    let added=false,screen;
    try{
        await page.setViewport({width:1366,height:768});
        if(!desktop){
            const origin=new URL(page.url()).origin;
            await page.goto(origin+'/public/keyboard-sale.html#customer-display',{waitUntil:'domcontentloaded'});
            await wait('#open-customer-display');
            const target=page.browser().waitForTarget(candidate=>
                candidate.url().startsWith(origin+'/public/customer-display.html#'),{timeout:15000});
            await page.click('#open-customer-display');
            screen=await (await target).page();
            await screen.setViewport({width:1024,height:768});
            await screen.waitForSelector('.notice',{timeout:15000});
            // Only in the isolated headless browser. The new tab otherwise
            // suspends frame-based pointer interaction on the cashier tab.
            await page.bringToFront();
            console.log('Cashier tab active, second screen connected');
        }
        await page.select('.layout-choice','grid');
        await wait('.shelf button');
        assert.equal(await page.$('.lines [role=spinbutton]'),null);
        const tile=await page.evaluateHandle(()=>[...document.querySelectorAll('.shelf button')]
            .find(el=>el.offsetWidth && el.textContent.includes('Croissant')));
        await tile.asElement().click();
        await wait('.lines [role=spinbutton]');
        added=true;
        await page.select('.layout-choice','keyboard');
        if(await page.$('.seller-trigger:not(.assigned)')){
            await page.click('.seller-trigger');
            await wait('.seller-options [role=option]');
            await page.click('.seller-options [role=option]');
            await wait('.seller-trigger.assigned');
        }
        const choose='#choose-customer',input='#customer-picker input';
        const guest=await page.$eval(choose,el=>el.textContent);
        await page.click(choose);
        await wait(input);
        if(namesakes){
            // Split this pair across the 12th/13th positions and put two
            // indistinguishable people under a separate household search.
            const fixtures=Array.from({length:11},(_,i)=>({...record,name:'QA Willow '+i,phone:''}));
            for(const key of ['a','b'])fixtures.push({...record,name:'QA Household',phone:'2025550171',
                email:'qa-household-'+key+'@example.invalid'});
            const created=await customers.insertMany(fixtures);
            extra.push(...Object.values(created.insertedIds));
            const query=async term=>{
                await page.focus(input);
                await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
                await page.keyboard.sendCharacter(term);
            };
            await query('QA Willow');
            await page.waitForSelector('#customer-picker [aria-keyshortcuts=PageDown]',{visible:true,timeout:8000});
            await press('PageDown');
            await wait('#customer-picker .customer-result:focus');
            assert.equal(await page.$eval('#customer-picker .customer-result:focus bdi:last-child',el=>el.textContent),phone);
            await press('Enter');
            await page.waitForSelector('#customer-picker',{hidden:true,timeout:5000});
            await snap('park-code');
            assert.ok((await page.$eval(choose,el=>el.textContent)).includes('0189'),'page boundary lost cue');
            await page.click(choose);
            await query('QA Household');
            await page.waitForFunction(()=>document.querySelectorAll('#customer-picker .customer-result').length===2);
            await snap('cash-diff');
            assert.ok(await page.$('#customer-ambiguity:not([hidden])'));
            await press('Enter');
            assert.ok(await page.$eval('#customer-picker',el=>el.open));
            await query('qa-household-b@example.invalid');
            await page.waitForFunction(()=>document.querySelectorAll('#customer-picker .customer-result').length===1);
            assert.ok(await page.$('#customer-ambiguity[hidden]'));
            assert.ok(!await page.$eval('#customer-picker div',el=>el.textContent.includes('@example.invalid')));
            await press('Enter');
            await page.waitForSelector('#customer-picker',{hidden:true,timeout:5000});
            assert.equal(await page.$eval(choose,el=>el.previousElementSibling.value),String(extra.at(-1)));
            await page.click(choose);
            await wait(input);
        }
        await page.keyboard.sendCharacter(name || phone);
        await wait('#customer-picker .customer-result');
        if(namesakes){
            const rows='#customer-picker .customer-result';
            await page.waitForFunction(sel=>document.querySelectorAll(sel).length===2,{timeout:8000},rows);
            await press('Enter');
            assert.equal(await page.$eval('#customer-picker',el=>el.open),true);
            await press('ArrowDown');
            await press('ArrowDown');
            assert.equal(await page.$eval(rows+':focus bdi:last-child',el=>el.textContent),phone);
            await snap('cash-reopen');
        }else assert.equal(await page.$eval('#customer-picker .customer-result',el=>el.innerText.trim()),phone);
        await press('Enter');
        await page.waitForSelector('#customer-picker',{hidden:true,timeout:5000});
        const selected=()=>page.$eval('#choose-customer',el=>[el.textContent,el.getAttribute('aria-label')]);
        const label=await selected();
        if(namesakes){
            await snap('cash-only');
            assert.ok(label[0].includes(name));
        }else assert.equal(label[0],'\u2066•••• 0189\u2069');
        await snap('keyboard-list');
        assert.equal(await page.$eval('#choose-customer',el=>el.previousElementSibling.value),String(insertedId));
        for(const text of label){
            assert.ok(text.includes('0189'));
            assert.ok(!text.includes('202555'));
        }
        await wait('#kb-save:enabled');
        await press('F9');
        await wait('#cash[open] #confirm');
        await snap('review');
        const identity=await page.$eval('#cash p',el=>el.textContent);
        assert.ok(identity.includes('0189')&&!identity.includes('202555'));
        assert.ok(identity.includes(namesakes?name:await page.$eval('.customer-label',el=>el.textContent.trim())));
        if(screen){
            await screen.waitForFunction(()=>document.querySelector('footer').innerText.includes('40.00'),{polling:100,timeout:12000});
            const display=await screen.$eval('body',el=>el.innerText);
            assert.match(display,/Croissant/);
            assert.ok(!display.includes('0189')&&!display.includes('202555')&&!display.includes(String(insertedId)));
            if(process.env.BOARD){
                // Chromium can suspend capture of an inactive headless tab.
                await screen.bringToFront();
                await screen.screenshot({path:process.env.BOARD+'/buyer.png'});
            }
            await page.bringToFront();
            console.log('Separate browser display contains product and total without phone, suffix or ID');
        }
        await page.click('#cancel');
        for(const layout of ['grid','modern']){
            await page.select('.layout-choice',layout);
            assert.deepEqual(await selected(),label);
            await snap(layout+'-list');
        }
        if(!desktop){
            await page.select('.layout-choice','keyboard');
            await wait('#kb-save:enabled');
            await page.focus('#kb-save');
            await press('Enter');
            await page.waitForFunction(text=>document.querySelector('#choose-customer').textContent===text,
                {timeout:15000},guest);
            added=false;
            assert.equal(await sales.countDocuments(scope),before+1);
            assert.equal(await sales.countDocuments(linked),1);
            const sale=await sales.findOne(linked);
            assert.equal(sale.customer_name || '',name);
            assert.equal(sale.customer_phone || '','');
            assert.equal(sale.sales_total,40);
            assert.equal(sale.items.length,1);
            assert.equal((await customers.findOne({_id:insertedId})).name,name);
            console.log('Single synthetic sale linked by ID, original name retained, till reset');
        }
    }finally{
        if(screen && !screen.isClosed())await screen.close();
        if(desktop){
            try{
                assert.equal(await sales.countDocuments(scope),before);
                if(added){
                    await page.evaluate(()=>document.querySelector('dialog[open]')?.close());
                    await page.select('.layout-choice','grid');
                    const minus=await page.evaluateHandle(()=>document.querySelector('.lines [role=spinbutton]').previousElementSibling);
                    assert.equal(await minus.evaluate(el=>el.textContent),'−');
                    await minus.asElement().click();
                    await page.click('#choose-customer');
                    await wait('#customer-picker div button');
                    await page.click('#customer-picker div button');
                }
                await page.select('.layout-choice',initial);
            }finally{
                assert.equal(await sales.countDocuments(linked),0);
                assert.equal((await customers.deleteOne({...record,_id:insertedId})).deletedCount,1);
                assert.equal(await customers.countDocuments({_id:insertedId}),0);
                if(namesakes)assert.equal((await customers.deleteOne({...other,_id:first.insertedId})).deletedCount,1);
                for(const id of extra)assert.equal((await customers.deleteOne({...scope,_id:id,demo_pack:'training'})).deletedCount,1);
                console.log('Temporary customer fixture removed');
            }
        }
    }
};
