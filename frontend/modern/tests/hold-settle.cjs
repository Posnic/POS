const assert=require('node:assert/strict');

// Synthetic local Test Bakery only. Never send a print job or a receipt.
module.exports=async(page,fixture)=>{
    // Keep the catalogue request pending while the cashier enters cash.
    const slow=process.argv.includes('--slow-shelf');
    const deferred=[];
    if(slow){
        await page.setRequestInterception(true);
        page.on('request',request=>{
            if(new URL(request.url()).pathname==='/items/onlineSalesItemsAjaxLists')deferred.push(request);
            else request.continue().catch(()=>{});
        });
    }
    await require('./hold-retry.cjs')(page,fixture,false);
    assert.match(new URL(page.url()).origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const sales=fixture.db.collection('sales');
    const held=await sales.findOne({});
    assert.equal(held.sale_process,'Hold');
    assert.equal(held.dine_type,'');
    const available=async()=>(await fixture.db.collection('items').findOne({name:'Croissant'})).available_quantity;
    const before=await available();
    await page.focus('#sales_new_item_name');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='tendered_amount');
    const preview=await page.waitForFunction(()=>{
        const box=document.querySelector('#tender_receipt_preview');
        const image=box?.querySelector('.tender-receipt-thermal');
        if(image?.naturalHeight)return {width:image.naturalWidth,height:image.naturalHeight};
        const text=box?.querySelector('iframe')?.contentDocument?.body?.innerText;
        return text?.includes('Croissant') && {text};
    },{timeout:35000});
    const receipt=await preview.jsonValue();
    if(receipt.text){
        assert.doesNotMatch(receipt.text,/Dine-in|Take away/i);
        assert.match(receipt.text,/40\.00/);
    }else assert.ok(receipt.width>0&&receipt.height>0);
    assert.equal(await page.evaluate(()=>PosnicPro.tenderReceipt.cartData({}).dine_type),'');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tendered_amount');
    if(slow){
        assert.ok(deferred.length);
        assert.equal(await page.$$('#sales_new_productList > .loadingSpinner').then(nodes=>nodes.length),1);
        const accessible=()=>page.$eval('#tendered_amount',input=>{
            const rect=input.getBoundingClientRect();
            return document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===input;
        });
        assert.ok(await accessible(),'The catalogue overlay must not cover cash entry');
        await page.click('#tendered_amount');
        await Promise.all(deferred.splice(0).map(request=>request.continue()));
        await page.waitForSelector('#sales_new_productList > .loadingSpinner',{hidden:true});
        assert.ok(await accessible());
        assert.equal(await page.evaluate(()=>document.activeElement.id),'tendered_amount');
        console.log('STATE cash entry reachable while catalogue pending and after refresh');
    }
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/tender.png'});
    await page.keyboard.press('Enter');
    let sale;
    for(let i=0;i<100;i++){
        sale=await sales.findOne({_id:held._id});
        if(sale?.payment_status==='Paid')break;
        await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert.equal(sale.payment_status,'Paid');
    assert.equal(sale.dine_type,'');
    assert.equal(sale.salesperson_credit.id,held.salesperson_credit.id);
    assert.equal(Number(sale.sales_total),Number(held.sales_total));
    assert.equal(await sales.countDocuments(),1);
    assert.equal(await available(),before);
    console.log('STATE retail receipt and Enter settlement passed',receipt.width||'HTML',receipt.height||'',before);
};
