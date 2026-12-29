const assert=require('node:assert/strict');
module.exports=async(page,db)=>{
    const promote=process.argv.includes('--save-named');
    const press=key=>page.keyboard.press(key);
    const shift=async key=>{
        await page.keyboard.down('Shift');
        try{await press(key);}finally{await page.keyboard.up('Shift');}
    };
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const items=db.collection('items'),sales=db.collection('sales');
    const stock=await items.findOne({name:'Croissant'});
    const before=await items.countDocuments();
    const shot=async id=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/mixed-'+id+'.png'});};
    const priced=async amount=>page.waitForFunction(value=>document.querySelector('#kb-save:enabled') &&
        document.querySelector('#sale-cart .total output')?.textContent.includes(value),{timeout:8000},amount);
    await page.select('.layout-choice','keyboard');
    await press('F2');
    await page.keyboard.type('Croissant');
    await press('Enter');
    await priced('40.00');
    await shift('F3');
    await wait('#quick-amount:focus');
    assert.equal(await page.$eval('#quick-method',el=>el.getClientRects().length),0);
    await page.keyboard.type('999');
    await press('Escape');
    await priced('40.00');
    if(promote){
        await page.select('.layout-choice','grid');
        await page.click('.coupon-more summary');
        await page.click('#quick-item-launch');
    }else{
        await press('F2');
        await shift('F3');
    }
    await wait('#quick-amount:focus');
    await page.keyboard.type('12.50');
    await press('Tab');
    await page.keyboard.type('Gift wrap');
    await press('Enter');
    await wait('#quick-sale .primary:focus');
    assert.equal(await page.$eval('#quick-help',el=>!el.hidden),promote);
    await shot('add');
    await press('Enter');
    await wait('#product-query:focus');
    if(promote){
        await page.select('.layout-choice','modern');
        await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2);
    }
    await priced('52.50');
    await shot('basket');
    assert.equal(await items.countDocuments(),before);
    assert.equal(await sales.countDocuments(),0);
    console.log('Mixed preview no writes');
    if(promote){
        await page.click('.lines>div:last-child>button:last-of-type');
        await priced('65.00');
        await page.focus('.discount input');
        await page.keyboard.type('5');
        await priced('60.00');
        await press('F2');
        await shot('adjusted');
    }
    const park=process.argv.includes('--mixed-hold');
    if(park){
        await press('F4');
        await wait('#park-confirm:focus');
        await press('Enter');
    }else await shift('F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:8000});
    assert.equal(await sales.countDocuments(),1);
    const bill=await sales.findOne();
    assert.equal(bill.sales_total,promote?60:52.5);
    assert.equal(bill.items[1].item_quantity,promote?2:1);
    assert.equal(bill.items.length,2);
    assert.equal(bill.items[1].item_name,'Gift wrap');
    assert.equal(bill.items[1].item_status,'instant');
    assert.equal((await items.findOne({_id:stock._id})).available_quantity,stock.available_quantity-1);
    assert.equal(await items.countDocuments({name:'Gift wrap',item_status:'instant',track_inventory:false}),1);
    if(park){
        assert.equal(bill.sale_process,'Hold');
        assert.equal(bill.payment_status,'Unpaid');
        assert.equal(await items.countDocuments(),before+1);
        await page.click('#parked');
        const row='#parked-list .parked-entry button';
        await wait(row);
        assert.match(await page.$eval(row,el=>el.innerText),/60[.]00/);
        await page.click(row);
        await wait('#resume-hold[open] li');
        const held=await page.$eval('#resume-hold',el=>el.innerText);
        for(const text of ['Gift wrap','Croissant','60.00'])assert.ok(held.includes(text));
        assert.equal(bill.sale_extra_discount,5);
        assert.match(await page.$eval('#held-order-discount',el=>el.innerText),/5[.]00/);
        assert.match(await page.$eval('#resume-hold dd:last-child',el=>el.innerText),/60[.]00/);
        await shot('held');
        console.log('Mixed hold saved without catalogue promotion');
        return;
    }
    assert.equal(await items.countDocuments({name:'Gift wrap',item_status:'regular'}),promote?1:0);
    assert.equal(await items.countDocuments(),before+(promote?2:1));
    await press('F7');
    await wait('dialog[open] #sandbox-slip');
    const slip=await page.$eval('dialog[open]',el=>el.innerText);
    for(const text of ['Gift wrap','Croissant',promote?'60.00':'52.50'])assert.ok(slip.includes(text));
    await shot('receipt');
    console.log('Mixed sale, stock and receipt passed');
};
