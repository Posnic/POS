const assert=require('node:assert/strict');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));
module.exports=async function recipient(page,{db}){
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch);
    const records=db.collection('sales');
    assert.equal(await records.countDocuments(),0);
    const fixture={branch_id:branch._id,license:branch.license,sales_id:'T-0304',number_of_items:2,
        customer_name:'Lea + Co.',payment_mode:'Cash',sales_total:180,sales_sub_total:200,discount:20,
        payment_status:'Paid',sale_process:'Add',date:new Date(),tax:0,partial_balance:0,payment_pending:0,
        items:[{item_name:'Croissant',item_quantity:2,item_price:40},{item_name:'Café latte · 350 ml',item_quantity:1,item_price:120}].map(item=>({...item,tax:0,tax_type:'exclusive'}))};
    await db.collection('branches').updateOne({_id:branch._id},{$set:{currency_type:'₹',store_address:'12 Market Street',store_email:'test@example.invalid',store_telephone:'0000',time_zone:'Asia/Kolkata',logo:'store.png'}});
    const {insertedId}=await records.insertOne(fixture);
    const id=api('./src/utils/encryption').generateEncryptedId(String(insertedId));
    assert.ok(id);
    const start=origin+'/public/customersMailPrint.html';
    await page.setViewport({width:390,height:844});
    const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/getCustomerPrint',{timeout:15000}).then(r=>r.status(),()=>0);
    await page.goto(start+'?id='+encodeURIComponent(id),{waitUntil:'domcontentloaded'});
    console.log('STATE synthetic receipt HTTP',await result);
    await page.waitForSelector('#customer_item_list tbody tr',{timeout:6000}).catch(()=>{});
    console.log('STATE receipt view',await page.evaluate(()=>JSON.stringify({total:document.querySelector('.customer_total_view')?.textContent,rows:document.querySelectorAll('#customer_item_list tbody tr').length,overflow:document.body.scrollWidth-innerWidth,button:document.querySelector('#downloadPDF')?.innerText})));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/receipt.png',fullPage:true});
    assert.equal(await records.countDocuments(),1);
};