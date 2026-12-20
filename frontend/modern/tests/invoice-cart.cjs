'use strict';
const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,buyer,touch,reload})=>{
    const invoices=db.collection('invoices'),items=db.collection('items');
    const panel='#cart-invoice',button='#save-invoice';
    const {press,visible,themes}=require('./document-browser.cjs')({page,key,touch,capture,panel});
    const submit=panel+' .primary';
    const waitError=()=>visible(panel+' [role=alert]:not(:empty)');
    const requests=[];
    page.on('request',request=>{
        if(new URL(request.url()).pathname==='/sales/modern/invoice-draft')
            requests.push(JSON.parse(request.postData()));
    });
    const item=await items.findOne({name:'Croissant'});
    const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
    try{
        await page.waitForSelector(button);
        if(buyer)assert.equal(await page.$eval('#save-quotation',b=>b.getAttribute('aria-keyshortcuts')),'Alt+S');
        else assert.equal(await page.$('#save-quotation'),null);
        assert.equal(await page.$eval(button,el=>el.getAttribute('aria-keyshortcuts')),'Alt+I');
        await page.click('[aria-label^="Croissant "]');
        await page.click('[aria-label="Increase Croissant"]');
        await page.waitForSelector(button+':enabled');
        if(buyer){
            await page.click('#choose-customer');
            await page.keyboard.type('Test');
            await visible('[aria-label="Test customer"]');
            await page.click('[aria-label="Test customer"]');
            await page.waitForFunction(()=>document.querySelector('#choose-customer').textContent==='Test customer');
            await page.waitForSelector(button+':enabled');
        }
        if(touch){
            // A focused quantity control intentionally keeps the cart open on resize.
            await page.focus('.search input');
            await page.setViewport({width:320,height:768,hasTouch:true});
            await page.waitForSelector('#open-cart',{visible:true});
            await press('#open-cart');
            await page.$eval(button,b=>b.scrollIntoView({block:'center'}));
        }
        const before=await cart();
        await capture('cart');
        const review=async()=>{
            if(touch)await press(button);
            else{
                await page.keyboard.down('Alt');
                await key('i');
                await page.keyboard.up('Alt');
            }
            await visible(submit);
            assert.ok(await page.$eval(panel,el=>document.activeElement===el.querySelector('footer button')));
        };
        await review();
        await capture('review');
        if(touch)await themes('draft',['h2','[role=status]','dt','dd','footer button','.primary']);
        await key('Escape');
        assert.equal(await cart(),before);
        assert.equal(requests.length,0);
        await review();
        await items.updateOne({_id:item._id},{$set:{selling_price:45}});
        await press(submit);
        await waitError();
        assert.equal(await invoices.countDocuments(),0);
        await capture('changed');
        await key('Escape');
        await page.waitForSelector(button+':enabled');
        await review();
        assert.match(await page.$eval(panel,el=>el.innerText),/90[.]00/);
        await capture('revised');
        await page.$eval(submit,b=>{b.click();b.click();});
        await waitError();
        assert.equal(requests.length,2);
        assert.equal(await invoices.countDocuments(),1);
        assert.match(await cart(),/90[.]00/);
        await capture('interrupted');
        if(reload){
            if(!process.argv.includes('--electron'))page.once('dialog',d=>d.accept());
            await page.reload();
        }else await press(submit);
        await visible(panel+' [role=status] bdi');
        await capture('saved');
        assert.equal(requests.length,3);
        assert.equal(requests[1].key,requests[2].key);
        assert.equal(requests[2].checkOnly,reload);
        if(reload)assert.equal(requests[2].items,undefined);
        const doc=await invoices.findOne({});
        assert.equal(doc.status,'draft');
        if(buyer){
            assert.equal(doc.customer_name,'Test customer');
            assert.equal(String(doc.customer_id),String((await db.collection('customers').findOne({name:'Test customer'}))._id));
        }
        assert.equal(doc.total,90);
        assert.equal(doc.items[0].qty,2);
        assert.equal(doc.sale_id,null);
        assert.equal(doc.source_quote_id,null);
        assert.ok(doc.due_date);
        assert.equal(await page.$eval(panel+' bdi',el=>el.textContent),doc.invoice_id);
        // Historical numbers alone must never decide which invoice opens.
        await invoices.insertOne({...doc,_id:new doc._id.constructor(),customer_name:'Wrong buyer',total:333});
        await press('#view-cart-invoice');
        await visible('#invoice-issue');
        const detail=await page.$eval('#invoice-browser',el=>el.innerText);
        assert.match(detail,/90[.]00/);
        assert.doesNotMatch(detail,/Wrong buyer/);
        await capture('opened');
        await key('Escape');
        await visible('#invoice-query');
        await key('Escape');
        await page.waitForSelector(button+':disabled');
        assert.equal(await invoices.countDocuments(),2);
        assert.equal((await items.findOne({_id:item._id})).available_quantity,item.available_quantity);
        for(const name of ['transaction','sales','quotes'])assert.equal(await db.collection(name).countDocuments(),0);
        assert.deepEqual(errors,[]);
        console.log('PASS draft, cancel, stale 80 corrected to 90, double click, lost reply, one draft and no stock change',{buyer,touch,reload});
    }catch(e){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-400)));
        await capture('failure');
        throw e;
    }
};
