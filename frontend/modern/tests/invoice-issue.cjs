'use strict';
const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,touch})=>{
    const Repository=require('../../../api/src/repositories/invoice.repository');
    const item=await db.collection('items').findOne({name:'Croissant'});
    const customer=await db.collection('customers').findOne({});
    const ctx={branchId:item.branch_id,licenseId:item.license,userName:'bakery'};
    const repo=new Repository();
    const draft=await repo.upsertInvoice({
        customer_id:customer._id,customer_name:customer.name,
        items:[{item_id:item._id,item_name:item.name,qty:2,unit_price:40}],total:80,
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
        await invoices.updateOne({},{$set:{updated_date:new Date(),total:80}});
        await press('#invoice-retry');
        await review();
        await db.collection('customers').updateOne({_id:customer._id},{$set:{creditLimit:60}});
        await press('#invoice-confirm-issue');
        await visible('#invoice-retry');
        assert.match(await page.$eval(panel,el=>el.innerText),/Credit limit exceeded/);
        await capture('credit');
        await untouched();
        await db.collection('customers').updateOne({_id:customer._id},{$set:{creditLimit:100}});
        await press('#invoice-retry');
        await review();
        Repository.prototype.applySaleSnapshot=async()=>({status:false,message:'Interrupted after booking'});
        await page.$eval('#invoice-confirm-issue',el=>{el.click();el.click();});
        await visible('#invoice-check-sale');
        Repository.prototype.applySaleSnapshot=mirror;
        assert.equal(commands.length,4);
        assert.ok((await lookup()).issue_pending);
        assert.equal(await sales.countDocuments(),1);
        assert.equal(await stock(),item.available_quantity-2);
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
        assert.equal(saved.balance,80);
        assert.equal(saved.status,'unpaid');
        assert.equal(saved.issue_pending,undefined);
        assert.equal(String(saved.sale_id),String((await sales.findOne({}))._id));
        assert.equal(await sales.countDocuments(),1);
        assert.equal(await db.collection('transaction').countDocuments(),0);
        assert.equal(await stock(),item.available_quantity-2);
        await capture('issued');
        await key('Escape');
        await rows(1);
        assert.match(await page.$eval(panel+' .qb-summary',el=>el.innerText),/80[.]00/);
        await key('Escape');
        assert.equal(await cart(),active);
        await press('[aria-label="Decrease Croissant"]');
        assert.deepEqual(errors,[]);
        console.log('PASS cancelled review, stale draft, total mismatch, credit refusal, double click, recovery, one unpaid sale of 80, two stock units, unchanged cart');
    }catch(error){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-440)));
        await capture('failure');
        throw error;
    }finally{
        Repository.prototype.applySaleSnapshot=mirror;
    }
};
