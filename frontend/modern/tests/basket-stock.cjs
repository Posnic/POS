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
