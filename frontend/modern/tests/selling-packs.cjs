const assert=require('node:assert/strict');
const code='8123000002186';
const packs=factor=>[{unit:'Box',factor,price:210,whole_units:true}];
exports.seed=async db=>{
    assert.equal((await db.collection('items').updateOne({name:'Croissant'},{$set:{
        unit:'Pc',available_quantity:8,quantity:8,barcodes:[code],selling_units:packs(6)
    }})).matchedCount,1);
};
exports.exercise=async(page,db,session)=>{
    const selected=session.catalog.find(item=>item.name==='Croissant');
    const preview=lines=>page.evaluate((items,register_id)=>new Promise(resolve=>window.PosnicPro.post({
        url:'sales/keyboard-preview',quietStatuses:[422],
        data:JSON.stringify({register_id,items,extra_discount:0,extra_discount_type:'price',customer_id:''})
    },()=>resolve(200),xhr=>resolve(xhr.status))),lines,session.registerId);
    const box={item_id:selected.id,item_unit:'Box',item_quantity:1,line_id:'pack_a',counter_pack:{base:'Pc',factor:6}};
    const piece={...box,item_unit:'Pc',line_id:'pack_b',counter_pack:{base:'Pc',factor:1}};
    assert.equal(await preview([piece,box]),200);
    for(const invalid of [[box,{...piece,line_id:'pack_a'}],[box,{...box,line_id:'pack_c'}],
        [{...box,item_quantity:.5}],[{...box,counter_pack:{base:'Pc',factor:5}}],
        [{...piece,item_unit:'Case'}],[{...box,line_id:undefined}]])assert.equal(await preview(invalid),422);
    const press=k=>page.keyboard.press(k);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6000});
    const capture=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    const scan=async()=>{
        await page.focus('#product-query');
        await page.keyboard.sendCharacter(code);
        await press('Enter');
        await wait('#unit-picker[open]');
    };
    const save=async()=>{
        await page.keyboard.down('Shift');
        await press('F9');
        await page.keyboard.up('Shift');
    };
    const stock=async()=> (await db.collection('items').findOne({name:'Croissant'})).available_quantity;
    await page.setViewport({width:1024,height:768});
    await scan();
    await capture('choose');
    await press('Escape');
    await wait('#product-query:focus');
    assert.equal(await page.$('.lines>div'),null);
    await scan();
    await press('ArrowDown');
    await wait('#unit-options button:nth-child(2):focus');
    await press('Enter');
    await wait('#kb-save:enabled');
    assert.match(await page.$eval('.lines',el=>el.innerText),/Box/);
    await scan();
    assert.ok(await page.$('#unit-options button:nth-child(2):disabled'));
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2 &&
        !document.querySelector('#kb-save').disabled,{timeout:6000});
    assert.equal(await page.$eval('#sale-cart .total output',el=>el.innerText.trim()),'₹250.00');
    await capture('basket');
    const items=db.collection('items');
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(5)}});
    await save();
    await wait('.measurement-review');
    await capture('changed');
    assert.equal(await stock(),8);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(6)}});
    await page.click('.measurement-review button');
    await wait('#kb-save:enabled');
    assert.equal(await page.$$eval('.lines>div',els=>els.length),1);
    assert.doesNotMatch(await page.$eval('.lines',el=>el.innerText),/Box/);
    await scan();
    await press('ArrowDown');
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2 &&
        !document.querySelector('#kb-save').disabled,{timeout:6000});
    await items.updateOne({name:'Croissant'},{$set:{selling_units:[]}});
    await save();
    await wait('.measurement-review');
    assert.match(await page.$eval('.measurement-review',el=>el.innerText),/Box/);
    assert.equal(await stock(),8);
    await items.updateOne({name:'Croissant'},{$set:{selling_units:packs(6)}});
    await page.click('.measurement-review button');
    await wait('#kb-save:enabled');
    assert.doesNotMatch(await page.$eval('.lines',el=>el.innerText),/Box/);
    await scan();
    await press('ArrowDown');
    await press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.lines>div').length===2 &&
        !document.querySelector('#kb-save').disabled,{timeout:6000});
    await save();
    await page.waitForFunction(()=>!document.querySelector('.lines>div') && document.activeElement.id==='product-query',{timeout:8500});
    const sales=await db.collection('sales').find({}).toArray();
    assert.equal(sales.length,1);
    assert.equal(Number(sales[0].sales_total),250);
    assert.deepEqual(sales[0].items.map(i=>[i.item_unit,i.item_quantity,i.unit_conversion.factor]),[['Pc',1,1],['Box',1,6]]);
    assert.ok(sales[0].items.every(i=>i.line_id?.startsWith('pack_')));
    assert.equal(new Set(sales[0].items.map(i=>i.line_id)).size,2);
    assert.equal(await db.collection('stocklogs').countDocuments(),2);
    assert.equal(await stock(),1);
    console.log('STATE pack and piece saved once, stock 8 to 1, stale conversion refused');
};
