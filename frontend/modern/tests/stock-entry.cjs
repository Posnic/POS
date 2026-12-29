const assert=require('node:assert/strict');
module.exports=async(page,db,session)=>{
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:7000});
    const press=key=>page.keyboard.press(key);
    const shift=async key=>{
        await page.keyboard.down('Shift');
        try{await press(key);}finally{await page.keyboard.up('Shift');}
    };
    const shot=async id=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/product-'+id+'.png'});};
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const items=db.collection('items'), sales=db.collection('sales');
    const scope={branch_id:branch._id,license:branch.license};
    const before=await items.countDocuments();
    const large=process.argv.includes('--stock-many');
    const aisle=large?2015:15;
    await db.collection('categories').insertMany(Array.from({length:aisle},(_,i)=>({...scope,name:'Grocery aisle '+(i+1)})));
    const barcode='4011122233334';
    await items.updateOne({name:'Croissant'},{$set:{barcode_id:'001234'}});
    await page.select('.layout-choice','keyboard');
    await press('F2');
    if(process.argv.includes('--quick-sale-denied')){
        assert.ok(!session.canAddStockItem);
        await shift('F2');
        assert.equal(await page.$('#stock-entry-launch'),null);
        await page.keyboard.type(barcode);
        await press('Enter');
        await wait('.missed-scans:not([hidden])');
        assert.equal(await page.$('#stock-scan-offer'),null);
        assert.equal(await items.countDocuments(),before);
        console.log('Restricted cashier has no product creation or scan offer');
        return;
    }
    assert.equal(session.canAddStockItem,true);
    if(process.argv.includes('--stock-small')){
        const taxes=Array.from({length:13},(_,i)=>({...scope,name:'VAT '+(i+1),rate:i+1}));
        await db.collection('grouptax').insertMany(taxes);
        await db.collection('branches').updateOne({_id:branch._id},{$set:{
            module_tax_enable:true,default_tax:taxes[4]._id,tax_type:'inclusive'
        }});
        await page.select('.layout-choice','grid');
        await page.setViewport({width:1024,height:768});
        await page.click('.coupon-more summary');
        await page.click('#stock-entry-launch');
        await wait('#stock-name:focus');
        await page.type('#stock-name','Saffron tea · 茶');
        await page.type('#stock-price','105');
        await page.type('#stock-opening','7');
        assert.match(await page.$eval('#stock-tax-choice',el=>el.textContent),/VAT 5 /);
        await page.click('#stock-tax-choice');
        await wait('.stock-tax [role=combobox]:focus');
        assert.equal(await page.$$eval('.stock-tax [role=option]',els=>els.length),14);
        await page.keyboard.type('At 13');
        await press('Escape');
        await wait('#stock-tax-choice:focus');
        assert.match(await page.$eval('#stock-tax-choice',el=>el.textContent),/VAT 5 /);
        await page.click('#stock-tax-choice');
        await page.keyboard.type('AT 12');
        await press('Enter');
        assert.match(await page.$eval('#stock-tax-choice',el=>el.textContent),/VAT 12 /);
        for(const [width,height] of [[1024,768],[390,740],[320,568]]){
            await page.setViewport({width,height});
            await page.focus('#stock-entry .primary');
            const box=await page.$eval('#stock-entry',dialog=>{
                const footer=dialog.querySelector('footer').getBoundingClientRect();
                const scroller=dialog.querySelector('.stock-scroll');
                return {overflow:Math.max(dialog.scrollWidth-dialog.clientWidth,scroller.scrollWidth-scroller.clientWidth),bottom:footer.bottom,top:footer.top};
            });
            assert.ok(box.overflow<2 && box.top>=0 && box.bottom<=height,JSON.stringify(box));
            await shot('touch-'+width);
        }
        await page.click('#stock-entry .primary');
        await page.waitForSelector('#stock-entry[open]',{hidden:true,timeout:8000});
        const product=await items.findOne({name:'Saffron tea · 茶'});
        assert.equal(product.tax,12);
        assert.equal(product.tax_type,'inclusive');
        assert.equal(product.available_quantity,7);
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
        assert.equal(await sales.countDocuments(),0);
        console.log('Touch layout, narrow widths, tax search and cancel, one product passed');
        return;
    }
    const interrupted=process.argv.includes('--stock-interrupted');
    if(interrupted || process.argv.includes('--stock-lost')){
        await page.select('.layout-choice','modern');
        await press('F2');
        await page.keyboard.type('Unlisted');
        await wait('#stock-entry-offer');
        await page.click('#stock-entry-offer');
        await wait('#stock-price:focus');
        assert.equal(await page.$eval('#stock-name',el=>el.value),'Unlisted');
        await press('Escape');
        await press('F2');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.type(barcode);
        await press('Enter');
        await wait('#stock-scan-offer:enabled');
        await shot('miss');
        await page.click('#stock-scan-offer');
        await wait('#stock-name:focus');
        assert.equal(await page.$eval('#stock-code',el=>el.value),barcode);
        await page.keyboard.type('Green tea');
        await press('Tab');
        if(interrupted){
            await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
            await page.keyboard.type('001234');
        }
        await press('Tab');
        await page.keyboard.type('75.50');
        await press('Enter');
        await page.keyboard.type('6');
        if(interrupted){
            await press('Tab');
            await page.keyboard.type('23.25');
            await press('Tab');
            await press('Enter');
            await wait('.stock-category input:focus');
            await page.keyboard.type('sle '+aisle);
            await press('Enter');
            await page.focus('#stock-entry .primary');
        }else await press('Enter');
        await wait('#stock-entry .primary:focus');
        const requestIds=[];
        page.on('request',request=>{
            if(request.method()==='POST' && request.url().includes('/inventory-counts/quick-stock'))
                requestIds.push(JSON.parse(request.postData()).id);
        });
        const sessionCDP=await page.createCDPSession();
        await sessionCDP.send('Fetch.enable',{patterns:[{urlPattern:'*/inventory-counts/quick-stock',requestStage:interrupted?'Request':'Response'}]});
        let lost=0,interceptedId;
        sessionCDP.on('Fetch.requestPaused',async event=>{
            if(event.request.method==='POST' && (interrupted || event.responseStatusCode===200)){
                interceptedId=JSON.parse(event.request.postData).id;
                lost++;
                await sessionCDP.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'Failed'});
            }else await sessionCDP.send('Fetch.continueRequest',{requestId:event.requestId});
        });
        await press('Enter');
        await wait('#stock-entry [role=alert]');
        await sessionCDP.detach();
        assert.equal(lost,1);
        await shot('lost');
        assert.equal(await items.countDocuments(),before+(interrupted?0:1));
        await press('Escape');
        await press('F2');
        await shift('F2');
        await wait('#stock-entry .primary:focus');
        await press('Enter');
        if(interrupted){
            await wait('#stock-code[aria-invalid=true]:focus');
            assert.equal(await page.$eval('#stock-name',el=>el.value),'Green tea');
            assert.equal(await page.$eval('#stock-code',el=>el.value),'001234');
            assert.equal(await page.$eval('#stock-opening',el=>el.value),'6');
            assert.equal(await items.countDocuments(),before);
            assert.equal(await page.$eval('#stock-cost',el=>el.value),'23.25');
            assert.equal(await page.$eval('#stock-price',el=>el.value),'75.50');
            assert.equal(await page.$eval('#stock-category-choice',el=>el.textContent),'Grocery aisle '+aisle);
            await shot('retry-conflict');
            await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
            await page.keyboard.type(barcode);
            await page.focus('#stock-entry .primary');
            await press('Enter');
        }
        await wait('#product-query:focus');
        await wait('#kb-save:enabled');
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
        assert.equal(await page.$('.missed-scans:not([hidden])'),null);
        assert.equal(await items.countDocuments(),before+1);
        assert.equal(await db.collection('stocklogs').countDocuments({process:'Quick Stock opening'}),1);
        assert.equal(await sales.countDocuments(),0);
        // Chrome can fail the intercepted request before emitting page.request.
        // Compare its actual body to both subsequent requests.
        assert.ok(interceptedId);
        assert.ok(requestIds.length>=2);
        assert.ok(requestIds.every(id=>id===interceptedId));
        const created=await items.findOne({barcode_id:barcode});
        assert.equal(created.available_quantity,6);
        if(interrupted){
            assert.equal(created.company_price,23.25);
            assert.equal(created.category_name,'Grocery aisle '+aisle);
        }
        console.log('Product recovery passed, one identity, one opening, one product, one basket line');
        return;
    }
    await page.keyboard.type('Croissant');
    await press('Enter');
    await wait('#kb-save:enabled');
    await shift('F2');
    await wait('#stock-name:focus');
    await page.keyboard.type('Green tea');
    await press('Enter');
    await page.keyboard.type('001234');
    await press('Enter');
    await page.keyboard.type('75.50');
    await press('Enter');
    let stockPosts=0;
    page.on('request',request=>{
        if(request.method()==='POST' && request.url().includes('/inventory-counts/quick-stock'))stockPosts++;
    });
    await page.keyboard.type('1000000');
    await press('Enter');
    await press('Enter');
    await wait('#stock-opening[aria-invalid=true]:focus');
    assert.match(await page.$eval('#stock-entry [role=alert]',el=>el.textContent),/1–999999/);
    assert.equal(stockPosts,0);
    await shot('opening-limit');
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type('6');
    await press('Tab');
    await page.keyboard.type('28.25');
    await press('Tab');
    await press('Enter');
    await wait('.stock-category input:focus');
    assert.ok(await page.$$eval('.stock-category [role=option]',els=>els.length)>10);
    await page.keyboard.type('SLe '+aisle);
    await press('Enter');
    assert.equal(await page.$eval('#stock-category-choice',el=>el.textContent),'Grocery aisle '+aisle);
    await shot('review');
    await page.focus('#stock-entry .primary');
    await press('Enter');
    await wait('#stock-code:focus');
    assert.equal(await items.countDocuments(),before);
    assert.ok(await page.$eval('#stock-entry [role=alert]',el=>el.innerText.includes('001234')));
    await shot('duplicate');
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type(barcode);
    await page.focus('#stock-entry .primary');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await wait('#product-query:focus');
    await page.waitForFunction(()=>document.querySelector('#kb-save:enabled') &&
        document.querySelector('#sale-cart .total output').textContent.includes('115.50'),{timeout:6500});
    assert.equal(await page.$$eval('.lines>div',rows=>rows.length),2);
    const row=await items.findOne({barcode_id:barcode});
    assert.equal(row.name,'Green tea');
    assert.equal(row.category_name,'Grocery aisle '+aisle);
    assert.equal(row.available_quantity,6);
    assert.equal(row.company_price,28.25);
    assert.equal(await items.countDocuments(),before+1);
    assert.equal(await sales.countDocuments(),0);
    await shot('basket');
    await page.keyboard.type(barcode);
    await press('Enter');
    await page.waitForFunction(()=>document.querySelector('#kb-save:enabled') &&
        document.querySelector('#sale-cart .total output').textContent.includes('191.00'),{timeout:6500});
    assert.equal(await page.$$eval('.lines>div',rows=>rows.length),2);
    assert.equal(await page.$('.missed-scans:not([hidden])'),null);
    assert.equal((await items.findOne({_id:row._id})).available_quantity,6);
    await shot('rescan');
    await shift('F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount,{timeout:8000});
    const bill=await sales.findOne();
    assert.equal(stockPosts,2); // One duplicate rejection, one corrected submission.
    assert.equal(bill.sales_total,191);
    assert.equal(bill.items.length,2);
    assert.equal((await items.findOne({_id:row._id})).available_quantity,4);
    assert.equal(await sales.countDocuments(),1);
    await wait('#product-query:focus');
    await page.keyboard.type(barcode);
    await press('Enter');
    await page.waitForFunction(()=>document.querySelector('#kb-save:enabled') &&
        document.querySelector('#sale-cart .total output').textContent.includes('75.50'),{timeout:6500});
    assert.equal(await page.$$eval('.lines>div',rows=>rows.length),1);
    assert.equal(await items.countDocuments(),before+1);
    assert.equal(await sales.countDocuments(),1);
    console.log('Duplicate, create, rescan, one committed sale, correct stock and next basket passed');
};
