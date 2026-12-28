const assert=require('node:assert/strict');

// Use the authenticated register and sale endpoints with a synthetic unpaid
// receipt. The summary itself is read via the cashier's Alt+G shortcut.
module.exports=async function laterShift(page,db,register,bill,capture,onShift){
    const post=(url,data,method='POST')=>page.evaluate(({url,data,method})=>new Promise((resolve,reject)=>{
        window.PosnicPro.request({method,url,data:JSON.stringify(data),timeout:15000},
            result=>result.type==='success'?resolve(result.data):reject(Error(url+' refused')),
            xhr=>reject(Error(url+' '+xhr.status+' '+(xhr.responseJSON?.message||''))));
    }),{url,data,method});
    const registers=db.collection('cashregister');
    const stock=await db.collection('stocklogs').countDocuments();
    const count=await db.collection('sales').countDocuments();
    const close=async(id,cash)=>{
        await post('registers/registerCountedAmount',{register_row_Id:id,countedAmount:cash,payment_Type:'cash'});
        await post('registers/registerClose',{cash_register_id:id,reviewed_cash:{expected:cash,counted:cash}});
        onShift?.(null);
    };
    await close(String(register._id),175);
    const prior=await registers.findOne({_id:register._id});
    assert.equal(prior.closing_expected,175);
    const next=await post('registers/registerAdd',{register_name:register.register_name,
        register_Id:String(register.register_id),opening_float:50});
    assert.match(next,/^[a-f0-9]{24}$/);
    onShift?.(next);
    assert.notEqual(next,String(prior._id));
    await page.evaluate(id=>localStorage.setItem('cash_register_id',id),next);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('.layout-choice',{visible:true,timeout:30000});
    if(!await page.$('.keyboard-sale'))await page.select('.layout-choice','keyboard');
    await page.waitForSelector('#product-query',{visible:true,timeout:10000});
    await page.keyboard.press('F2');
    await page.waitForSelector('#product-query:focus',{timeout:5000});
    await post('sales/'+bill._id,{
        register_id:next,customer_id:String(bill.customer_id),customer_name:bill.customer_name,
        payment_mode:'Cash',multi_payment:{Cash:40},sales_total:40,unpaid:false,
        items:bill.items.map(row=>({
            item_id:String(row.item_id),item_name:row.item_name,item_price_total:40,item_quantity:1
        }))
    },'PUT');
    const saved=await db.collection('sales').findOne({_id:bill._id});
    assert.equal(saved.payment_status,'Paid');
    assert.equal(saved.payment_pending,0);
    assert.equal(String(saved.cashregister_id),next);
    assert.equal(await db.collection('sales').countDocuments(),count);
    assert.equal(await db.collection('stocklogs').countDocuments(),stock);
    assert.deepEqual(await registers.findOne({_id:register._id}),prior);
    await page.keyboard.down('Alt');
    try{await page.keyboard.press('g');}finally{await page.keyboard.up('Alt');}
    await page.waitForSelector('#shift-details',{visible:true,timeout:10000});
    const figures=await page.$$eval('#shift-summary dd',rows=>Object.fromEntries(
        rows.map(row=>[row.dataset.shift,Number(row.textContent.replace(/[^0-9.-]/g,''))])));
    await capture('later-shift');
    assert.deepEqual(figures,{expected:90,opening:50,received:40,earlier:40,sales:0});
    await page.keyboard.press('Escape');
    await close(next,90);
    const current=await registers.findOne({register_name:register.register_name,register_status:'Closed',
        register_sales:{$elemMatch:{prior_register_total:40}}},{sort:{register_closedate:-1}});
    assert.equal(String(current._id),next);
    assert.equal(current.closing_expected,90);
    assert.equal(current.over_short,0);
    console.log('STATE original shift unchanged, one later collection of 40, zero new sales, drawer closed at 90');
};
