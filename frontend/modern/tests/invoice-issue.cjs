'use strict';
const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,touch})=>{
    const Repository=require('../../../api/src/repositories/invoice.repository');
    const item=await db.collection('items').findOne({name:'Croissant'});
    const customer=await db.collection('customers').findOne({});
    const ctx={branchId:item.branch_id,licenseId:item.license,userName:'bakery'};
    await page.emulateTimezone('America/Los_Angeles');
    const repo=new Repository();
    const draft=await repo.upsertInvoice({
        customer_id:customer._id,customer_name:customer.name,due_date:'2028-02-29',
        items:[{item_id:item._id,item_name:item.name,qty:2,unit_price:40,discount:{type:'amount',value:10}}],total:70,
    },'',ctx);
    assert.equal(draft.status,true,draft.message);
    const panel='#invoice-browser',input='#invoice-query',row=panel+' .qb-rows button';
    const {visible,press,rows,evaluateBounds,themes}=require('./document-browser.cjs')({
        page,key,touch,capture,panel,input,row
    });
    const invoices=db.collection('invoices'),sales=db.collection('sales');
    const lookup=()=>invoices.findOne({});
    const stock=async()=>(await db.collection('items').findOne({_id:item._id})).available_quantity;
    const numbers=()=>db.collection('counters').find({kind:'sales_id'}).sort({_id:1}).toArray();
    const initialNumbers=await numbers();
    const untouched=async()=>{
        assert.deepEqual(await numbers(),initialNumbers,'refusal should not allocate a bill number');
        assert.equal(await sales.countDocuments(),0);
        assert.equal((await lookup()).issue_pending,undefined);
        assert.equal(await stock(),item.available_quantity);
    };
    const commands=[];
    page.on('request',req=>{
        if(req.url().endsWith('/modern/invoice-issue'))commands.push(JSON.parse(req.postData()));
    });
    const mirror=Repository.prototype.applySaleSnapshot;
    const review=async()=>{
        await visible('#invoice-issue');
        await press('#invoice-issue');
        await visible('#invoice-confirm-issue');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'invoice-cancel-issue');
    };
    try{
        await visible('#saved-invoices');
        await page.click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        if(touch){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
        const active=await cart();
        await press('#saved-invoices');
        await rows(1);
        await press(row);
        await visible('#invoice-issue');
        await capture('draft');
        const edit='#edit-invoice-details', form='#invoice-details';
        const due=form+' [name=due_date]', ref=form+' [name=reference]';
        const setDate=async value=>page.$eval(due,(el,value)=>{
            el.value=value;
            el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
        const original=await lookup();
        await press(edit);
        await visible(due);
        assert.equal(await page.$eval(due,el=>el.value),'2028-02-29');
        await setDate('2028-03-12');
        await page.type(ref,'PO-42');
        await key('Escape');
        await visible('#invoice-edit-keep');
        await capture('discard');
        await press('#invoice-edit-keep');
        assert.equal(await page.$eval(ref,el=>el.value),'PO-42');
        await invoices.updateOne({},{$set:{updated_date:new Date(),reference:'Other register'}});
        await press('#invoice-edit-save');
        await visible('#invoice-edit-save:enabled');
        assert.match(await page.$eval(form,el=>el.innerText),/draft changed/);
        assert.equal((await lookup()).reference,'Other register');
        assert.equal(await page.$eval(ref,el=>el.value),'PO-42');
        await capture('conflict');
        await press('#invoice-edit-cancel');
        await press('#invoice-edit-discard');
        await visible(edit);
        await press(edit);
        await visible(due);
        assert.equal(await page.$eval(ref,el=>el.value),'Other register');
        await setDate('2028-03-12');
        await page.type(form+' [name=terms]','Net 10');
        await page.type(form+' [name=notes]','Deliver to door 2');
        if(touch)await themes('editor',['#invoice-details h2','#invoice-details label','#invoice-details textarea','#invoice-edit-save']);
        await capture('edit');
        const save=Repository.prototype.editDetails;
        try{
            Repository.prototype.editDetails=async function(...args){
                const saved=await save.apply(this,args);
                return saved.status?{status:false,code:503}:saved;
            };
            await press('#invoice-edit-save');
            await visible('#invoice-edit-save:enabled');
            await capture('uncertain');
        }finally{Repository.prototype.editDetails=save;}
        const committed=await lookup();
        assert.equal(committed.due_date.toISOString(),'2028-03-12T00:00:00.000Z');
        assert.equal(committed.notes,'Deliver to door 2');
        assert.deepEqual(committed.items,original.items);
        await press('#invoice-edit-save');
        await page.waitForFunction(()=>document.querySelector('#invoice-browser [role=status]').innerText.includes('details saved'),{timeout:6500});
        assert.deepEqual(await lookup(),committed);
        await untouched();
        assert.match(await page.$eval(panel,el=>el.innerText),/12 Mar 2028|Mar 12, 2028/);
        await capture('edited');
        console.log('PASS west of UTC leap date, edit, discard, stale refusal, retry after save with stable revision, same items');

        const change='#edit-invoice-items', qty=form+' [name=qty0]', submit='#invoice-edit-save';
        const setQty=async value=>{
            await page.focus(qty);
            await page.keyboard.down('Control');
            await key('a');
            await page.keyboard.up('Control');
            await page.keyboard.type(value);
        };
        const preview=async()=>{
            await press(submit);
            await visible('#invoice-line-review');
        };
        await press(change);
        await visible(qty);
        await setQty('0');
        await press(submit);
        assert.ok(await page.$eval(qty,el=>!el.validity.valid));
        await setQty('2.5');
        await preview();
        assert.match(await page.$eval('#invoice-line-review',el=>el.innerText),/90[.]00/);
        await untouched();
        assert.deepEqual(await lookup(),committed);
        await invoices.updateOne({},{$set:{updated_date:new Date(),notes:'Newer note'}});
        await press(submit);
        await visible('#invoice-edit-save:enabled');
        assert.match(await page.$eval(form,el=>el.innerText),/draft changed/);
        await key('Escape');
        await press('#invoice-edit-discard');
        await visible(change);
        await press(change);
        await visible(qty);
        await setQty('4');
        await preview();
        await setQty('3');
        assert.equal(await page.$eval('#invoice-line-review',el=>el.hidden),true);
        await page.type(form+' [name=description0]','Gift box');
        await capture('items');
        await preview();
        assert.match(await page.$eval('#invoice-line-review',el=>el.innerText),/110[.]00/);
        if(touch)await themes('quantities',['#invoice-details legend','#invoice-details label','#invoice-line-review strong',submit]);
        await capture('line-review');
        const write=Repository.prototype.editLines;
        try{
            Repository.prototype.editLines=async function(...args){
                const saved=await write.apply(this,args);
                return saved.status?{status:false,code:503}:saved;
            };
            await press(submit);
            await visible('#invoice-edit-save:enabled');
            assert.match(await page.$eval(form,el=>el.innerText),/Save not confirmed/);
        }finally{Repository.prototype.editLines=write;}
        const revised=await lookup();
        assert.equal(revised.items[0].description,'Gift box');
        assert.equal(revised.items[0].qty,3);
        assert.equal(revised.notes,'Newer note');
        assert.equal(revised.total,110);
        await press(submit);
        await page.waitForFunction(()=>document.querySelector('#invoice-browser [role=status]').innerText.includes('items saved'),{timeout:6500});
        assert.deepEqual(await lookup(),revised);
        await untouched();
        await capture('line-saved');
        console.log('PASS quantity validation, fractional preview, collision, review invalidation, discount, description and uncertain save retry');
        const query='#invoice-product-query', match='#invoice-product-matches button';
        const add=async name=>{
            await page.type(query,name);
            await visible(match);
            if(touch)await press(match);
            else{
                await key('ArrowDown');
                assert.equal(await page.evaluate(()=>document.activeElement.closest('#invoice-product-matches')!==null),true);
                await key('Enter');
            }
        };
        const savedItems=async()=>{
            await press(submit);
            await page.waitForSelector(form,{hidden:true,timeout:6500});
            await page.waitForFunction(()=>document.querySelector('#invoice-browser [role=status]').innerText.includes('items saved'),{timeout:6500});
            await visible(change);
            await untouched();
        };
        const roll=await db.collection('items').findOne({name:'Cinnamon Roll'});
        const setPrice=price=>db.collection('items').updateOne({_id:roll._id},{$set:{selling_price:price,price}});
        await press(change);
        await visible(query);
        await press('#invoice-remove-0');
        await press(submit);
        assert.match(await page.$eval(form,el=>el.innerText),/at least one/);
        await press('#invoice-remove-0');
        assert.equal(await page.$eval(submit,el=>el.disabled),true);
        await page.type(query,'Cinn');
        await visible(match);
        if(touch)await themes('catalogue',[match,query,'#invoice-remove-0']);
        await capture('catalogue');
        await press(match);
        await visible('[name=qty1]');
        await db.collection('items').updateOne({_id:roll._id},{$set:{available_for_sale:false}});
        await press(submit);
        await visible('#invoice-edit-save:enabled');
        assert.match(await page.$eval(form,el=>el.innerText),/item is unavailable/);
        assert.deepEqual(await lookup(),revised);
        await db.collection('items').updateOne({_id:roll._id},{$set:{available_for_sale:true}});
        await add('Danish');
        await visible('[name=qty2]');
        await preview();
        assert.match(await page.$eval('#invoice-line-review',el=>el.innerText),/240[.]00/);
        await setPrice(61);
        await press(submit);
        await visible('#invoice-edit-save:enabled');
        assert.match(await page.$eval(form,el=>el.innerText),/current prices/);
        assert.deepEqual(await lookup(),revised);
        await capture('price-changed');
        await preview();
        assert.match(await page.$eval('#invoice-line-review',el=>el.innerText),/241[.]00/);
        assert.match(await page.$eval('#invoice-details fieldset:nth-of-type(2) legend',el=>el.innerText),/61[.]00/);
        assert.ok(await page.$eval(submit,el=>el.getBoundingClientRect().bottom<=el.closest('dialog').getBoundingClientRect().bottom));
        await capture('added');
        await savedItems();
        assert.equal((await lookup()).items.length,3);
        await press(change);
        await visible('#invoice-remove-2');
        await press('#invoice-remove-2');
        await preview();
        assert.match(await page.$eval('#invoice-line-review',el=>el.innerText),/Danish Pastry · removed/);
        await capture('removed');
        try{
            Repository.prototype.editLines=async function(...args){
                const saved=await write.apply(this,args);
                return saved.status?{status:false,code:503}:saved;
            };
            await press(submit);
            await visible('#invoice-edit-save:enabled');
        }finally{Repository.prototype.editLines=write;}
        const removed=await lookup();
        assert.equal(removed.items.length,2);
        assert.equal(removed.total,171);
        await savedItems();
        assert.deepEqual(await lookup(),removed);
        console.log('PASS search, restore, last item protection, stale price review, add, remove and lost response recovery');
        await review();
        await evaluateBounds();
        if(touch)await themes('issue',['#invoice-issue-effect','#invoice-cancel-issue','#invoice-confirm-issue']);
        await capture('review');
        await press('#invoice-cancel-issue');
        await review();
        assert.equal(commands.length,0);
        await invoices.updateOne({},{$set:{updated_date:new Date(),total:82}});
        await press('#invoice-confirm-issue');
        await visible('#invoice-retry');
        await capture('changed');
        await untouched();
        await press('#invoice-retry');
        await review();
        await press('#invoice-confirm-issue');
        await visible('#invoice-retry');
        assert.match(await page.$eval(panel,el=>el.innerText),/sale total differs/);
        await capture('mismatch');
        await untouched();
        await invoices.updateOne({},{$set:{updated_date:new Date(),total:171}});
        await press('#invoice-retry');
        await review();
        await db.collection('customers').updateOne({_id:customer._id},{$set:{creditLimit:60}});
        await press('#invoice-confirm-issue');
        await visible('#invoice-retry');
        assert.match(await page.$eval(panel,el=>el.innerText),/Credit limit exceeded/);
        await capture('credit');
        await untouched();
        await db.collection('customers').updateOne({_id:customer._id},{$set:{creditLimit:200}});
        await press('#invoice-retry');
        await review();
        Repository.prototype.applySaleSnapshot=async()=>({status:false,message:'Interrupted after booking'});
        await page.$eval('#invoice-confirm-issue',el=>{el.click();el.click();});
        await visible('#invoice-check-sale');
        Repository.prototype.applySaleSnapshot=mirror;
        assert.equal(commands.length,4);
        assert.ok((await lookup()).issue_pending);
        assert.equal(await sales.countDocuments(),1);
        assert.equal(await stock(),item.available_quantity-3);
        const bookedNumbers=await numbers();
        assert.notDeepEqual(bookedNumbers,initialNumbers);
        await key('Escape');
        await rows(1);
        await press(row);
        await visible('#invoice-check-sale');
        await capture('pending');
        assert.equal(await page.$('#invoice-issue'),null);
        await page.focus('#invoice-check-sale');
        await key('Enter');
        await visible('#invoice-receive');
        assert.equal(commands.length,5);
        assert.equal(commands.at(-1).checkOnly,true);
        assert.equal(commands.at(-1).reviewedTotal,undefined);
        const saved=await lookup();
        assert.deepEqual(await numbers(),bookedNumbers);
        assert.equal(await page.$(edit),null);
        assert.equal(await page.$(change),null);
        assert.equal(saved.balance,171);
        const inventory=async name=>(await db.collection('items').findOne({name})).available_quantity;
        assert.equal(await inventory('Cinnamon Roll'),roll.available_quantity-1);
        assert.equal(await inventory('Danish Pastry'),item.available_quantity);
        const booked=await sales.findOne({});
        assert.equal(booked.sales_total,171);
        assert.equal(booked.discount,10);
        assert.equal(booked.items[0].item_discount*booked.items[0].item_quantity,10);
        assert.equal(saved.status,'unpaid');
        assert.equal(saved.issue_pending,undefined);
        assert.equal(String(saved.sale_id),String((await sales.findOne({}))._id));
        assert.equal(await sales.countDocuments(),1);
        assert.equal(await db.collection('transaction').countDocuments(),0);
        assert.equal(await stock(),item.available_quantity-3);
        await capture('issued');
        await key('Escape');
        await rows(1);
        assert.match(await page.$eval(panel+' .qb-summary',el=>el.innerText),/171[.]00/);
        await key('Escape');
        assert.equal(await cart(),active);
        await press('[aria-label="Decrease Croissant"]');
        assert.deepEqual(errors,[]);
        console.log('PASS cancelled review, stale draft, total mismatch, credit refusal, double click, recovery, one unpaid sale of 171, four stock units, unchanged cart');
    }catch(error){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-440)));
        await capture('failure');
        throw error;
    }finally{
        Repository.prototype.applySaleSnapshot=mirror;
    }
};
