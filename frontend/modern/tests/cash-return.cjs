// Only return items from the new sale in this isolated shop.
const assert=require('node:assert/strict');
module.exports=async function cashReturn(page,{db},session){
    assert.match(page.url(),/^http:\/\/(localhost|127\.0\.0\.1):\d+\//);
    const capture=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const key=name=>page.keyboard.press(name);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:10000});
    await wait('#product-query');
    if(process.argv.includes('--write-only')){
        assert.equal(session.canReturn,false);
        assert.equal(await page.$('#find-return'),null);
        return;
    }
    assert.equal(session.canReturn,true);
    const sales=db.collection('sales');
    const stock=async()=> (await db.collection('items').findOne({name:'Croissant'})).available_quantity;
    const before=await stock();
    assert.equal(await sales.countDocuments(),0);
    if(session.salesTeamEnabled){
        await page.focus('#product-query');
        await page.keyboard.type('PNSELL1-00000000-0000-4000-8000-000000000154');
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('.seller-trigger')?.textContent.includes('Meena'));
    }
    for(let i=1;i<=3;i++){
        await page.focus('#product-query');
        await page.keyboard.type('Cro');
        await key('Enter');
        await page.waitForFunction(count=>document.querySelector('#kb-save:enabled') &&
            document.querySelector('#product-query').value==='' &&
            document.querySelector('.lines').textContent.includes(String(40*count)),{},i);
    }
    await page.keyboard.down('Shift');
    await key('F9');
    await page.keyboard.up('Shift');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount);
    const sale=await sales.findOne({});
    if(session.salesTeamEnabled)assert.equal(sale.salesperson_credit.id,'000000000000000000000154');
    assert.equal(sale.sales_total,120);
    assert.equal(await stock(),before-3);
    console.log('STATE cash bill',sale.currencyCode,sale.currencyDigits,!!sale.customer_id,sale.items.length);
    const attempts=[];
    page.on('request',request=>{
        if(new URL(request.url()).pathname==='/sales/keyboard-return')
            attempts.push(JSON.parse(request.postData()));
    });
    for(let i=0;i<2;i++){
        await wait('#find-return');
        await page.focus('#find-return');
        await key('Enter');
        await wait('#refund-number');
        await page.keyboard.type(sale.sales_id);
        await key('Enter');
        await wait('#refund .refund-line input');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('.refund-line input')),true);
        await key('ArrowUp');
        await capture('quantity'+i);
        await key('Enter');
        await page.waitForFunction(()=>!document.querySelector('#refund input') &&
            document.querySelector('#refund section').textContent.includes('40'),{timeout:10000});
        await capture('review'+i);
        assert.equal(await stock(),before-3+i);
        assert.equal(await page.evaluate(()=>document.activeElement.matches('#refund footer button[type=button]')),true);
        await key('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('#refund .primary')),true);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund .primary').hidden &&
            document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:10000});
        assert.equal(attempts.length,i*2+1);
        const replay=await page.evaluate(data=>new Promise(resolve=>window.PosnicPro.post({
            url:'sales/keyboard-return',data:JSON.stringify(data),quietStatuses:[409]
        },()=>resolve(200),xhr=>resolve(xhr.status))),attempts.at(-1));
        assert.equal(replay,409);
        const current=await sales.findOne({_id:sale._id});
        assert.equal(current.items_return.length,i+1);
        assert.equal(current.items_return_total,40*(i+1));
        assert.equal(await stock(),before-2+i);
        assert.equal(await db.collection('stocklogs').countDocuments(),2+i);
        assert.equal(current.return_refund_transactions.length,i+1);
        assert.equal(new Set(current.return_refund_transactions.map(r=>r.return_id)).size,i+1);
        console.log('STATE confirmed refund',i+1,current.items_return_total);
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#refund').open);
        assert.equal(await page.$('.sandbox-preview'),null);
        await capture('outcome'+i);
    }
};
