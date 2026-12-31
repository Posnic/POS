const assert=require('node:assert/strict');

// Control the order of otherwise ordinary lookup replies without creating people.
module.exports=async function customerKeys(page){
    const press=key=>page.keyboard.press(key);
    const input='#customer-picker input';
    const active=()=>page.evaluate(()=>document.activeElement.matches('#customer-picker input'));
    const find=async()=>{
        await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
        await page.waitForSelector(input,{visible:true,timeout:5000});
    };
    // Cancelling quick creation should leave the scanner ready, or return
    // to the existing lookup without losing its query.
    await page.focus('#product-query');
    await press('F3');
    await page.waitForSelector('#new-name',{visible:true,timeout:5000});
    await press('Escape');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    await find();
    await page.keyboard.sendCharacter('Pending customer');
    await press('F3');
    await page.waitForSelector('#new-name',{visible:true,timeout:5000});
    assert.equal(await page.$eval('#new-name',el=>el.value),'Pending customer');
    await press('Escape');
    assert.equal(await active(),true);
    assert.equal(await page.$eval(input,el=>el.value),'Pending customer');
    await press('Escape');
    assert.equal(await page.evaluate(()=>document.querySelector('#customer-picker').open),false);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    console.log('F3 cancellation restored scanner and customer search');
    const path='/customers/getCustomersAjaxList';
    const pending=new Map();
    await page.setRequestInterception(true);
    page.on('request',request=>{
        const url=new URL(request.url());
        if(url.pathname!==path)return request.continue();
        pending.set(url.searchParams.get('query'),request);
    });
    const query=async (text,key='Enter')=>{
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter(text);
        await press(key);
        const deadline=Date.now()+5000;
        while(!pending.has(text)){
            if(Date.now()>deadline)throw Error('No customer request for '+text);
            await new Promise(resolve=>setTimeout(resolve,10));
        }
    };
    const reply=async(text,...names)=>{
        const request=pending.get(text);
        pending.delete(text);
        const response=page.waitForResponse(r=>r.request()===request,{timeout:5000});
        const base=(Number(new URL(request.url()).searchParams.get('page')||1)-1)*12;
        const suggestions=names.map((name,index)=>({name,id:String(base+index+1).padStart(24,'0')}));
        await request.respond({status:200,contentType:'application/json',body:JSON.stringify({suggestions,more:text==="fast-down" && names.length===12})});
        await (await response).text();
    };
    const original=await page.$eval('#choose-customer',e=>e.textContent);
    await find();
    await query('fast-down','ArrowDown');
    await press('ArrowDown');
    await reply('fast-down',...Array.from({length:12},(_,i)=>'Buyer '+(i+1)));
    await page.waitForSelector('#customer-picker .customer-result:focus',{timeout:5000});
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Buyer 2');
    await press('PageDown');
    await press('ArrowDown');
    const deadline=Date.now()+5000;
    while(!pending.has('fast-down')){
        if(Date.now()>deadline)throw Error('No customer page request');
        await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(new URL(pending.get('fast-down').url()).searchParams.get('page'),'2');
    await page.keyboard.down('Enter');
    try{
        await reply('fast-down','Buyer 13','Buyer 14','Buyer 15');
        await page.waitForSelector('#customer-picker .customer-result:focus',{timeout:5000});
        assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Buyer 14');
        // A held key must not activate the newly focused customer.
        await page.keyboard.down('Enter');
    }finally{await page.keyboard.up('Enter');}
    assert.ok(await page.$('#customer-picker[open] .customer-result:focus'));
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),original);
    console.log('STATE rapid arrows reached customers 2 and 14 without selecting on held Enter');
    await page.focus(input);
    await query('stay','ArrowDown');
    await press('ArrowUp');
    await press('Enter');
    await reply('stay','Unselected');
    await page.waitForSelector('#customer-picker .customer-result',{timeout:5000});
    assert.ok(await active());
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),original);
    await query('inspect','ArrowDown');
    await press('Enter');
    await reply('inspect','Inspect');
    await page.waitForSelector('#customer-picker .customer-result:focus',{timeout:5000});
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),original);
    await press('ArrowUp');
    assert.ok(await active());
    await query('discard','ArrowDown');
    await query('replace','ArrowDown');
    await reply('discard','Discard');
    await reply('replace','Replacement A','Replacement B');
    await page.waitForSelector('#customer-picker .customer-result:focus',{timeout:5000});
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Replacement A');
    await press('ArrowUp');
    await query('leave','ArrowDown');
    await press('Tab');
    await reply('leave','Leave');
    await page.waitForSelector('#customer-picker .customer-result',{timeout:5000});
    assert.equal(await page.$('#customer-picker .customer-result:focus'),null);
    await page.focus(input);
    console.log('Down during lookup respects replacement, blur and deliberate selection');
    await query('older');await query('current');
    await reply('current','Current A','Current B');
    await page.waitForFunction(()=>document.querySelectorAll('#customer-picker div button').length===2);
    await reply('older','Older');
    assert.ok(await active());
    assert.deepEqual(await page.$$eval('#customer-picker div button',els=>els.map(e=>e.textContent)),['Current A','Current B']);
    await query('empty');await reply('empty');
    await page.waitForFunction(()=>document.querySelector('#customer-picker div').textContent==='No matching customers');
    await query('paused');
    await press('Tab');
    await reply('paused','Paused');
    await page.waitForSelector('#customer-picker div button',{visible:true,timeout:5000});
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),original);
    await press('Escape');
    await page.waitForSelector('#customer-picker',{hidden:true});
    await find();
    await query('single');
    await press('Enter');
    await reply('single','Selected');
    await page.waitForSelector('#customer-picker',{hidden:true,timeout:5000});
    assert.equal(await page.$eval('#choose-customer',e=>e.textContent),'Selected');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    console.log('Customer lookup stale, multiple, empty, blur and explicit unique Enter passed');
};
