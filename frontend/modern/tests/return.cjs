const assert=require('node:assert/strict');

module.exports=async({page,db,sale,capture,compact,resize,mode})=>{
    assert.equal(mode,'classic');
    if(compact)await resize(390,844);
    const path='sales/'+sale._id+'/return';
    await page.evaluate(path=>hasher.setHash(path),path);
    await page.waitForSelector('#return_button',{visible:true,timeout:7000});
    await page.waitForSelector('#sales_new_items_table [data-product-id]',{timeout:7000});
    await capture('return-start');
    await page.click('#return_button');
    await page.waitForFunction(()=>document.querySelector('#refund_grand_total').textContent.includes('72'),{timeout:5000});
    await page.$eval('#refund_grand_total',el=>el.scrollIntoView({block:'center'}));
    assert.equal(await page.$eval('#extraDisc', el => Number(el.textContent)),8);
    for(const selector of ['#sales_coupon_row','#sale_add_discount','#rupeeIcon','#percentIcon']){
        assert.equal(await page.$eval(selector, el => el.getClientRects().length),0,selector);
    }
    await capture('return-all');
    const cells=await page.$$eval('#paymentdisplay td',els=>els.filter(el=>el.getClientRects().length).map(el=>{
        const {left,right,top,bottom}=el.getBoundingClientRect();
        return {name:el.id||el.className,left,right,top,bottom};
    }));
    for(const [i,a] of cells.entries())for(const b of cells.slice(i+1)){
        assert.ok(a.right<=b.left+1 || b.right<=a.left+1 || a.bottom<=b.top+1 || b.bottom<=a.top+1,
            'Overlapping refund cells '+JSON.stringify([a,b]));
    }
    for(const selector of ['#refund_grand_total','#check_button']){
        const visible=await page.$eval(selector,el=>{
            const r=el.getBoundingClientRect();
            return r.width>0 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight;
        });
        assert.ok(visible,selector+' must stay visible at review');
    }
    const reply=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/sales/returnSales',{timeout:7000});
    await page.click('#check_button');
    const response=await reply;
    assert.equal(response.status(),200);
    const reviewed=JSON.parse(response.request().postData());
    assert.equal(reviewed.refund_preview,72);
    assert.equal(reviewed.refund_discount_amount,8);
    const result=await response.json();
    assert.equal(result.type,'success');
    assert.equal(result.data.return_amount,72);
    assert.ok(!result.data.review_required);
    const saved=await db.collection('sales').findOne({_id:sale._id});
    assert.equal(saved.sale_process,'FullReturn');
    assert.equal(saved.items_return_total,72);
    assert.equal(saved.return_refund_transactions.length,1);
    assert.equal((await db.collection('items').findOne({name:'Croissant'})).available_quantity,100);
    assert.equal(await db.collection('stocklogs').countDocuments({process:'Return Sale'}),1);
    await capture('returned');
    console.log('PASS Classic original 72, one full refund 72, two units restored once');
};
