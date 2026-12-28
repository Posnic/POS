'use strict';
const assert = require('node:assert/strict');

// Authenticated synthetic fixtures only. Never activate a reminder.
module.exports = async function creditList(page, db, capture) {
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const branch = await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch && await db.collection('branches').countDocuments()===1);
    const scope = {branch_id:branch._id,license:branch.license};
    const customers = db.collection('customers'), sales = db.collection('sales');
    const ledger = db.collection('transaction');
    const sends = await db.collection('reminder_sends').countDocuments();
    const name = 'Willow Books '+String(await customers.countDocuments());
    const customer = (await customers.insertOne({...scope,name})).insertedId;
    const receipt = {...scope,customer_id:customer,customer_name:name,sales_id:'QA-'+customer,
        payment_status:'Partialy Paid',sale_process:'Add',sales_total:80,partial_balance:75,
        payment_pending:5,_syncMeta:{src:'remote'}};
    const id = (await sales.insertOne({...receipt})).insertedId;
    const scale = process.argv.includes('--credit-list-scale');
    if(scale){
        const names = Array.from({length:1000},(_,i)=>['Café','கடை','مكتبة','商店'][i%4]+' '+(i+1));
        const inserted = await customers.insertMany(names.map(label=>({...scope,name:label})));
        await sales.insertMany(names.map((label,i)=>({
            ...receipt,customer_id:inserted.insertedIds[i],customer_name:label,sales_id:'QA-SCALE-'+i,
            sales_total:81+i,payment_pending:6+i,
        })));
    }
    const row = '#credit_outstanding_body tr';
    const find = () => page.$$eval(row, (rows,name) => {
        const el = rows.find(r=>r.cells[0].textContent.trim()===name);
        if(!el)return null;
        el.scrollIntoView({block:'center'});
        return {amount:el.cells[2].textContent,remind:!!el.querySelector('.credit-remind-one'),
            label:el.cells[3].textContent.trim()};
    },name);
    const read = async () => {
        if(await page.evaluate(()=>location.hash==='#/settings/credit')){
            await page.click('#manage_sec_general');
            await page.waitForSelector('#v-pills-general.active',{visible:true});
        }
        const response = page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/credit/outstanding'));
        await page.click('#manage_sec_credit');
        const result = await response;
        assert.equal(result.status(),200);
        return (await result.json()).data.find(r=>String(r.customer_id)===String(customer));
    };
    await page.waitForFunction(()=>location.hash==='#/dashboard');
    await page.evaluate(()=>{location.hash='#/settings/general';});
    await page.waitForSelector('#manage_sec_credit',{visible:true,timeout:45000});
    if(scale)await page.evaluate(()=>{
        const body=document.querySelector('#credit_outstanding_body');
        window.creditRender={batches:0};
        const observer=new MutationObserver(records=>{
            window.creditRender.batches+=records.filter(r=>r.addedNodes.length).length;
            if(body.rows.length===1001){
                window.creditRender.ready=performance.now();
                observer.disconnect();
            }
        });
        observer.observe(body,{childList:true});
    });
    const shared = await read();
    assert.equal(shared.due,5);
    assert.equal(shared.canRemind,false);
    await page.waitForFunction(n=>document.querySelector('#credit_outstanding_body')?.textContent.includes(n),{},name);
    if(scale){
        const metrics=await page.evaluate(()=>{
            const rows=document.querySelector('#credit_outstanding_body').rows;
            const resource=performance.getEntriesByType('resource').filter(r=>r.name.endsWith('/credit/outstanding')).pop();
            return {count:rows.length,first:rows[0].cells[0].textContent,last:rows[rows.length-1].cells[0].textContent,
                batches:window.creditRender.batches,afterResponseMs:Math.round(window.creditRender.ready-resource.responseEnd)};
        });
        console.log('STATE credit render',JSON.stringify(metrics));
        assert.equal(metrics.count,1001);
        assert.equal(metrics.first,'商店 1000');
        assert.equal(metrics.last,name);
        assert.equal(metrics.batches,1);
    }
    const display = await find();
    assert.match(display.amount,/5\.00/);
    assert.ok(display.label && !display.remind);
    const bulk = () => page.$$eval('#credit_remind_all,#credit_remind_test',els=>els.map(el=>el.hidden));
    if(!await page.$('#credit_outstanding_body .credit-remind-one'))
        assert.deepEqual(await bulk(),[true,true]);
    await page.waitForFunction(()=>{
        const panel=document.querySelector('#v-pills-credit');
        return panel?.classList.contains('active') && getComputedStyle(panel).opacity==='1';
    });
    await page.evaluate(async()=>{await document.fonts.ready;});
    const listSelector='#v-pills-credit .credit-balances';
    await page.focus(listSelector);
    await page.keyboard.press('End');
    await page.waitForFunction(selector=>{
        const el=document.querySelector(selector);
        return el.scrollTop+el.clientHeight>=el.scrollHeight-1;
    },{},listSelector);
    const geometry=await page.$eval(listSelector,el=>{
        el.scrollIntoView({block:'center'});
        const head=el.querySelector('th'),last=el.querySelector('tbody tr:last-child');
        const a=el.getBoundingClientRect(),b=head.getBoundingClientRect(),c=last.getBoundingClientRect();
        return {headers:el.querySelectorAll('th[scope="col"]').length,focused:el===document.activeElement,
            named:!!document.getElementById(el.getAttribute('aria-labelledby')),
            visible:b.top>=0 && Math.abs(b.top-a.top)<3 && c.top>=b.bottom && c.bottom<=innerHeight+1,
            scroll:el.scrollTop};
    });
    console.log('STATE credit headings',JSON.stringify(geometry));
    assert.ok(geometry.focused && geometry.named && geometry.visible && geometry.headers===4);
    if(scale)assert.ok(geometry.scroll>0);
    await capture('credit-readonly');
    await sales.updateOne({_id:id},{$set:{payment_status:'Paid',payment_pending:0,partial_balance:80}});
    assert.equal(await read(),undefined);
    await page.waitForFunction(n=>!document.querySelector('#credit_outstanding_body').textContent.includes(n),{},name);
    assert.equal(await find(),null);
    const other = (await customers.insertOne({...scope,name:'Market Pantry'})).insertedId;
    await ledger.insertOne({...scope,customer_id:other,customer_name:'Market Pantry',pending:7});
    await read();
    await page.waitForFunction(key=>document.querySelector('#credit_outstanding_body [data-id="'+key+'"]'),{},String(other));
    assert.deepEqual(await bulk(),[false,false]);
    assert.equal(await db.collection('reminder_sends').countDocuments(),sends);
    console.log('STATE credit shared read only 5, settled row removed, local reminder available, no sends');
};
