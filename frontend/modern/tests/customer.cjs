const assert = require('node:assert/strict');

exports.seed = async (db,mode)=>{
    const write=mode!=='--customer-denied';
    await db.collection('users').updateOne({},{$set:{'access.customer.write':write,usertype:write?'owner':'cashier'}});
    if (mode==='--customer-create' || mode==='--customer-defer-phone-touch')
        await db.collection('customers').updateOne({name:'Test customer'},{$set:{phone:'+447700900123'}});
    const fields=mode==='--customer-name'?[]:mode.startsWith('--customer-defer')?['phone']:['phone','date_of_birth:required'];
    await db.collection('branches').updateOne({},{$set:{sales_customer_fields:fields}});
};
exports.exercise = async ({page,db,verifyReceipt,customerCase:mode,classicScan:classic,mobileScan:touch,capture,key,errors,writes})=>{
    const name='Ana Silva',birth='2000-02-29';
    const creates=[],draftNames=[];
    page.on('request',r=>{
        if (r.method()==='POST' && new URL(r.url()).pathname==='/sales') {
            const body=JSON.parse(r.postData());
            draftNames.push(body.customer_name);
        }
    });
    page.on('request',r=>{
        if (r.method()==='POST' && ['/customers','/sales/modern/customer'].includes(new URL(r.url()).pathname))
            creates.push(JSON.parse(r.postData()));
    });
    if (touch) await page.setViewport({width:390,height:768,hasTouch:true});
    if (classic) {
        const product=await db.collection('items').findOne({name:'Croissant'});
        const tile='.wsk-cp[id="'+product._id+'"]';
        await page.waitForSelector(tile,{visible:true});
        await page.click(tile);
        await page.waitForSelector('#sales_new_items_table .cart-qty',{visible:true});
    } else {
        await page.click('[aria-label^="Croissant "]');
        await page.waitForFunction(()=>document.querySelector('output').textContent.endsWith('40.00'));
        if (touch) await page.tap('#open-cart');
    }
    await capture('cart');
    const field=classic?'#customer_name':'#new-name';
    const date=classic?'#customer_date_of_birth':'#new-date_of_birth';
    const save=classic?'#customerSubmitForm':'#save-customer';
    const collision=mode==='--customer-defer-phone-touch',race=mode.endsWith('-race');
    const deferred=mode.startsWith('--customer-defer'),nameOnly=mode==='--customer-name',lost=mode==='--customer-lost';
    if (mode==='--customer-denied') {
        await key('F3');
        assert.equal(await page.$('#new-customer, #customer-entry'),null);
        await page.click('#choose-customer');
        await capture('denied');
        await key('Escape');
        await page.click('#open-guide');
        assert.doesNotMatch(await page.$eval('#sale-guide',e=>e.innerText),/Add customer|F3/);
        assert.equal(creates.length,0);
        assert.equal(writes(),0);
        assert.deepEqual(errors,[]);
        await key('Escape');
        await page.click('[aria-label="Decrease Croissant"]');
        await page.waitForSelector('#classic:enabled');
        console.log('PASS restricted cashier retained cart without customer command or write');
        return;
    }
    if (touch) {
        await page.tap('#choose-customer');
        await page.tap('#new-customer');
    } else await key('F3');
    await page.waitForSelector(field,{visible:true});
    if (!classic) {
        await page.type(field,'Mistake');
        await key('F1');
        assert.equal(await page.$eval('#customer-entry .sale-keytip',e=>e.textContent),'Esc');
        await key('Escape');
        assert.ok(await page.$('#customer-entry[open]'));
        await key('Escape');
        await page.waitForSelector(field,{hidden:true});
        assert.equal(creates.length,0);
        assert.equal(writes(),0);
        if (touch) await page.tap('#new-customer');
        else await key('F3');
        await page.waitForSelector(field,{visible:true});
        assert.equal(await page.$eval(field,e=>e.value),'');
    }
    await page.type(field,name);
    await capture('entry');
    assert.ok(classic?await page.$eval('#customer_email',e=>e.disabled):!(await page.$('#new-email')));
    if (deferred) {
        await page.type('#new-phone','+44 7700 900123');
        await page.click('#defer-customer');
    } else if (nameOnly) {
        assert.deepEqual(await page.$$eval('.customer-fields input',els=>els.map(e=>e.name)),['name']);
    } else {
        assert.ok(await page.$eval(date,e=>e.required));
        await page.click(save);
        await page.waitForFunction(s=>document.activeElement.matches(s),{},date);
        assert.equal(creates.length,0);
        await capture('required');
        await page.$eval(date,(el,value)=>{
            el.value=value;
            for(const type of ['input','change']) el.dispatchEvent(new Event(type,{bubbles:true}));
        },birth);
    }
    if(verifyReceipt && !classic && !deferred && !nameOnly && mode!=='--customer-create')
        await page.type('#new-phone','+44 7700 900123');
    if(classic) assert.ok(await page.$eval(date,el=>el.getAttribute('aria-invalid')!=='true' &&
        !el.closest('.form-group').querySelector('label.error_customer')?.getClientRects().length),
        'Correcting the date must clear the error before Save can move under the pointer');
    const duplicate=mode==='--customer-create';
    if (duplicate) {
        await page.type('#new-phone','+44 7700 900123');
        await page.click(save);
        await page.waitForFunction(()=>document.querySelector('#customer-error').textContent.includes('phone'));
        assert.equal(await db.collection('customers').countDocuments({name}),0);
        assert.equal(await page.$eval(date,e=>e.value),birth);
        assert.equal(await page.$eval('#shared-phone',e=>e.checked),false);
        await capture('duplicate');
        await page.focus('#new-phone');
        await page.keyboard.down('Control');
        await key('a');
        await page.keyboard.up('Control');
        await key('Backspace');
        assert.equal(await page.$eval('#new-phone',e=>e.value),'');
    }
    const correct=async()=>{
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        assert.ok(await page.$eval('#review',el=>el.disabled));
        await capture('blocked');
        await page.click('#edit-sale-customer');
        await page.waitForSelector('#customer-entry[open]');
        assert.deepEqual(await page.$$eval('.customer-fields input',els=>els.map(el=>el.value)),[name,'+447700900123']);
        assert.equal(await page.$eval('#defer-customer',el=>el.checked),true);
        const change=mode.endsWith('name-race')?field:'#new-phone';
        assert.ok(await page.$eval(change,el=>el===document.activeElement && el.getAttribute('aria-invalid')==='true'));
        assert.match(await page.$eval('#customer-error',el=>el.textContent),change===field?/saved customer/i:/phone/i);
        await capture('correct');
        await page.keyboard.type(change===field?'Ana Silva Two':'+447700900124');
        await page.click(save);
        await page.waitForSelector('#review:enabled');
        await capture('corrected');
    };
    await capture('complete');
    if (deferred) {
        await page.click(save);
        assert.equal(creates.length,0);
        assert.equal(await db.collection('customers').countDocuments({name}),0);
        if(collision){
            await page.waitForFunction(()=>/phone/.test(document.querySelector('#sale-cart > [role=status]').textContent));
            await correct();
        }
        await page.waitForFunction(()=>!document.querySelector('#review').disabled);
        assert.match(await page.$eval('#choose-customer',e=>e.textContent),/Save with sale/);
    } else {
        const created=page.waitForResponse(r=>['/customers','/sales/modern/customer'].includes(new URL(r.url()).pathname) && r.request().method()==='POST');
        if (classic || touch) await page.click(save);
        else await page.$eval(save,b=>{ b.click(); b.click(); });
        const response=await created;
        console.log('Customer status',response.status());
        assert.equal(response.status(),lost?503:201);
        if (lost) {
            await page.waitForFunction(()=>document.querySelector('#customer-error').textContent.includes('not confirmed'));
            assert.ok(await page.$eval(save,b=>b.disabled));
            await capture('uncertain');
            await page.click('#cancel-customer');
            await page.waitForFunction(()=>document.querySelector('#customer-picker div button')?.textContent==='Ana Silva');
            await capture('recover');
            await page.click('#customer-picker div button');
        }
        if (classic) await page.waitForFunction(()=>location.hash==='#/sales/new' &&
            !document.querySelector('#infobar-settings-sidebar-customer').classList.contains('sidebarshow') &&
            document.querySelector('#customer_name').getBoundingClientRect().left>=innerWidth);
        else await page.waitForSelector(field,{hidden:true});
        assert.equal(creates.length,duplicate?2:1);
        if (nameOnly) assert.deepEqual(creates[0],{name});
        else assert.equal(creates[0].date_of_birth,birth);
        assert.equal('email' in creates[0],false);
        const saved=await db.collection('customers').findOne({name});
        if (classic) assert.equal(await page.$eval('#sales_new_customer_id',e=>e.value),String(saved._id));
        else {
            await page.waitForFunction(()=>!document.querySelector('#review').disabled);
            assert.equal(await page.$eval('#choose-customer',e=>e.textContent),name);
        }
    }
    assert.equal(writes(),0);
    await capture('attached');
    if (touch) await page.tap('#review');
    else await key('F9');
    const confirm=classic?'#save_btn':'#confirm';
    await page.waitForFunction(s=>{
        const b=document.querySelector(s);
        if (!b || b.disabled) return false;
        const r=b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    },{},confirm);
    await capture('review');
    if (deferred) assert.equal(await db.collection('customers').countDocuments({name}),0);
    if(race){
        const other=await db.collection('customers').findOne({name:'Test customer'});
        const patch=mode.endsWith('name-race')?{name}:{phone:'+447700900123'};
        await db.collection('customers').updateOne({_id:other._id},{$set:patch});
        await page.click(confirm);
        await page.waitForFunction(()=>document.activeElement.id==='edit-sale-customer');
        await correct();
        await key('F9');
        await page.waitForSelector('#cash[open] #confirm:enabled');
    }
    await page.click(confirm);
    await page.waitForSelector(classic?'.sale-done-primary':'#classic:enabled',{visible:true});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    await verifyReceipt?.(sale);
    const savedName=mode.endsWith('name-race')?'Ana Silva Two':name;
    assert.deepEqual(draftNames,race?[name,savedName]:[name]);
    assert.equal(sale.customer_name,savedName);
    assert.ok(!sale.customer_creation_pending);
    const person=await db.collection('customers').findOne({name:savedName});
    assert.equal(await db.collection('customers').countDocuments({name:savedName}),1);
    if (deferred) {
        assert.equal(person.phone,collision||mode==='--customer-defer-race'?'+447700900124':'+447700900123');
        assert.ok(await page.$eval('#edit-sale-customer',el=>el.hidden));
    }
    else if (!nameOnly) assert.equal(person.date_of_birth,birth);
    assert.equal(String(sale.customer_id),String(person._id));
    assert.equal(String(person.branch_id),String(sale.branch_id));
    assert.equal(String(person.license),String(sale.license));
    assert.equal(sale.payment_status,'Paid');
    assert.equal(Number(sale.sales_total),40);
    assert.ok(!JSON.stringify(sale).includes(birth));
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,99);
    assert.equal(writes(),race?2:1);
    assert.deepEqual(errors,[]);
    await capture('ready');
    console.log('PASS',mode,'one linked customer, one paid 40 sale, stock 100 to 99');
};
