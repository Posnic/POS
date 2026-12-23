const assert=require('node:assert/strict');

// Run on the disposable large catalogue only. Simulate an older server by
// stripping the optional firstUnit hint while retaining the real lookup.
module.exports=async function firstScan(page,db){
    const items=db.collection('items');
    const code='8123000000000';
    const product=await items.findOne({barcode_id:code});
    assert.equal(product.itemid,'SKU0000');
    const press=k=>page.keyboard.press(k);
    let old=false;
    const calls=[];
    await page.setRequestInterception(true);
    page.on('request',req=>{
        const url=new URL(req.url());
        if(url.pathname==='/sales/keyboard-preview'){
            if(req.method()==='POST')calls.push('price');
            if(url.searchParams.get('kind')==='barcode'){
                calls.push(url.searchParams.has('firstUnit')?'first':'lookup');
                if(old){
                    url.searchParams.delete('firstUnit');
                    return req.continue({url:url.href});
                }
            }
        }
        return req.continue();
    });
    const priced=async expected=>page.waitForFunction(amount=>
        document.querySelector('#kb-save:enabled') &&
        document.querySelector('.kb-amount')?.textContent.includes(amount),{timeout:8000},expected);
    const scan=async amount=>{
        await press('F2');
        await page.keyboard.sendCharacter(code);
        await press('Enter');
        await priced(amount);
    };
    await scan('40.00');
    assert.deepEqual(calls.splice(0),['first']);
    await items.updateOne({_id:product._id},{$set:{selling_price:47,price:47}});
    await scan('94.00');
    assert.deepEqual(calls.splice(0),['lookup','price']);
    await page.click('.lines>div>button:first-of-type');
    await priced('47.00');
    assert.deepEqual(calls.splice(0),['price']);
    await page.click('.lines>div>button:first-of-type');
    await page.waitForFunction(()=>!document.querySelector('.lines>div'));
    old=true;
    await scan('47.00');
    assert.deepEqual(calls,['first','price']);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal((await items.findOne({_id:product._id})).available_quantity,product.available_quantity);
    console.log('First scan, changed price, rescan, edit and older server fallback passed');
};
