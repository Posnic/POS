const assert=require('node:assert/strict');

module.exports=async function basketStock(page,db,session){
    const names=['Danish Pastry','Croissant','Sourdough','Cinnamon Roll'];
    const items=db.collection('items');
    const before=await items.find({name:{$in:names}}).toArray();
    assert.equal(before.length,4);
    assert.equal(await db.collection('sales').countDocuments(),0);
    const press=key=>page.keyboard.press(key);
    await press('F2');
    for(const [i,name] of names.entries()){
        await page.keyboard.sendCharacter(name);
        await press('Enter');
        await page.waitForFunction(n=>document.querySelectorAll('.lines>div').length===n &&
            document.querySelector('#product-query:focus') && document.querySelector('#kb-save:enabled'),
            {timeout:6000},i+1);
    }
    if(process.argv.includes('--stock-conflict')){
        const typed=process.argv.includes('--typed-correction');
        const changed=[names[0],names[2]];
        if(typed){
            await press('F2');
            await page.keyboard.sendCharacter(names[0]);
            await press('Enter');
            await page.waitForFunction(()=>document.querySelector('.lines [role=spinbutton]').getAttribute('aria-valuenow')==='2' &&
                document.querySelector('#kb-save:enabled'),{timeout:6000});
        }
        await items.updateMany({name:{$in:changed}},{$set:{available_quantity:0}});
        if(typed)await items.updateOne({name:changed[0]},{$set:{available_quantity:1}});
        const decline=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' &&
            r.request().method()==='POST',{timeout:10000});
        await page.keyboard.down('Shift');
        try{await press('F9');}finally{await page.keyboard.up('Shift');}
        assert.equal((await decline).status(),400);
        const check=async (name,n)=>{
            await page.waitForFunction(name=>document.querySelector('#stock-notice').innerText.includes(name),
                {timeout:5000},name);
            const state=await page.evaluate(()=>({
                focus:document.activeElement.getAttribute('aria-label'),
                hint:document.activeElement.getAttribute('aria-describedby'),
                current:document.querySelector('.lines [data-current] b')?.innerText,
                blocked:document.querySelector('#kb-save').disabled,
                count:document.querySelectorAll('.lines>div').length
            }));
            console.log('STATE correction',JSON.stringify(state));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/correction-'+(changed.indexOf(name)+1)+'.png'});
            assert.equal(state.count,n);
            assert.equal(state.blocked,true);
            assert.ok(state.focus?.includes(name));
            assert.equal(state.hint,'stock-notice');
            assert.equal(state.current,name);
        };
        await check(changed[0],4);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        if(typed){
            await press('1');
            await page.waitForSelector('#ask-quantity[open] #quantity-value:focus',{timeout:5000});
            await press('Enter');
        }else await press('-');
        await check(changed[1],typed?4:3);
        await press('Enter');
        await page.waitForSelector('#kb-save:enabled',{timeout:5000});
        assert.equal(await page.$eval('#stock-notice',el=>el.textContent),'');
        assert.equal(await page.$$eval('.lines>div',rows=>rows.length),typed?3:2);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        await page.keyboard.down('Shift');
        try{await press('F9');}finally{await page.keyboard.up('Shift');}
        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
            document.activeElement.id==='product-query',{timeout:6000});
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        assert.equal(sales[0].sales_total,typed?170:100);
        assert.deepEqual(sales[0].items.map(i=>i.item_name),typed?[names[0],names[1],names[3]]:[names[1],names[3]]);
        assert.equal(await db.collection('stocklogs').countDocuments(),typed?3:2);
        console.log('STATE two shortages corrected, one cash sale with remaining lines',sales[0].sales_total);
        return;
    }
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/four-items.png'});
    const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' &&
        r.request().method()==='POST',{timeout:10000});
    await page.keyboard.down('Shift');
    try{await press('F9');}finally{await page.keyboard.up('Shift');}
    const result=await (await reply).json();
    assert.equal(result.type,'success');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount &&
        document.activeElement.id==='product-query',{timeout:5000});
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    const [sale]=sales;
    assert.equal(String(sale.branch_id),session.branch);
    assert.equal(sale.sales_total,255);
    assert.deepEqual(sale.items.map(i=>i.item_name),names);
    const logs=await db.collection('stocklogs').find({reference:sale.sales_id}).toArray();
    assert.equal(logs.length,4);
    for(const prior of before){
        const current=await items.findOne({_id:prior._id});
        assert.equal(current.available_quantity,prior.available_quantity-1);
        const log=logs.find(row=>String(row.view_item_id)===String(prior._id));
        assert.ok(log);
        assert.equal(String(log.branch_id),session.branch);
        assert.equal(log.action,'subtract');
        assert.equal(Number(log.opening_balance),prior.available_quantity);
        assert.equal(Number(log.closing_balance),current.available_quantity);
    }
    console.log('STATE verified 255 cash sale, four stock balances and movements, scanner ready');
};
