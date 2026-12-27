const assert=require('node:assert/strict');

// Signed-in isolated fixture only. Never post a payment or change a real hold.
module.exports=async(page,{db})=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const sales=db.collection('sales');
    assert.equal(await sales.countDocuments(),0);
    const id=()=>new branch._id.constructor();
    const items=[];
    for(const [name,qty] of [['Croissant',2],[/^Danish pastry$/i,1]]){
        const item=await db.collection('items').findOne({name});
        assert.ok(item);
        const price=Number(item.selling_price);
        items.push({item_id:item._id,item_name:item.name,item_quantity:qty,item_price:price,
            sale_inline_item_price:price,barcode_id:item.itemid,item_status:'regular',item_unit:'Pc',
            item_available_quantity:200,track_inventory:true,category_id:item.category_id,category_name:'Food',
            tax:0,tax_type:'exclusive',item_discount:0,item_discount_percentage:0,company_price_total:0,
            total_amount:price*qty});
    }
    const total=items.reduce((sum,item)=>sum+item.total_amount,0);
    const sample={branch_id:branch._id,license:branch.license,sale_process:'Hold',
        customer_name:'Lea + Co.',sales_id:'H-9012',items,sales_total:total,items_total:total,number_of_items:2,payment_status:"Unpaid",sales_description:"Collect at counter",date:new Date(),updated_date:new Date(),created_date:new Date()};
    const chosen=id(),cleared=id();
    await sales.insertMany([
        {...sample,_id:chosen},
        {...sample,_id:cleared},
        {...sample,branch_id:id()},
        {...sample,license:id()},
        {...sample,sale_process:'Add'},
        ...Array.from({length:24},(_,i)=>({...sample,customer_name:'Guest '+i,sales_id:'T-'+i}))
    ]);
    await db.collection('settings').insertOne({_id:'parked-clear:'+cleared,kind:'parked_sale_clearance',license:branch.license});
    const collection=db.collection('items');
    const template=await collection.findOne({_id:items[0].item_id});
    delete template._id;
    await collection.insertMany([{item_status:'inactive'},{item_status:'draft'},{item_status:'deleted'},
        {is_active:false},{is_deleted:true}].map((override,i)=>({...template,...override,
        name:'Unavailable-'+i,item_name:'Unavailable-'+i,itemid:'BLOCK-'+i,barcodes:['BLOCK-'+i]})));
    const stock=async()=>collection.find({},{projection:{available_quantity:1,quantity:1}}).sort({_id:1}).toArray();
    const stockBefore=await stock();
    const before=await sales.find().sort({_id:1}).toArray();
    await page.setViewport({width:1366,height:768});
    await page.goto(origin+'/public/keyboard-sale.html',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#parked',{visible:true});
    const row='#parked-list > div > button', box='#parked-list input';
    const waitCount=n=>page.waitForFunction((sel,count)=>document.querySelectorAll(sel).length===count,{timeout:12000},row,n);
    const press=key=>page.keyboard.press(key);
    const snap=name=>process.env.BOARD&&page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    try{
        const chord=async key=>{
            await page.keyboard.down('Alt');
            await press(key);
            await page.keyboard.up('Alt');
        };
        await press('F2');
        await page.keyboard.sendCharacter('Croissant');
        await press('Enter');
        await page.waitForSelector('#kb-save:enabled');
        assert.equal(await page.$eval('#parked',el=>el.disabled),true);
        await chord('p');
        assert.equal(await page.$('#parked-list[open]'),null);
        assert.equal(await page.$$eval('.lines>div',lines=>lines.length),1);
        await page.click('.lines>div>button:first-of-type');
        await page.waitForSelector('#parked:enabled');
        await chord('p');
        await waitCount(20);
        await press('Escape');
        await page.click('#open-guide');
        await page.click('#edit-keys');
        await page.click('#key-action');
        const options='#key-action-options [role=option]';
        assert.ok(await page.$$eval(options,items=>items.length)>10);
        await snap('actions');
        await press('ArrowDown');
        await press('Escape');
        assert.equal(await page.$eval('#key-action',el=>el.textContent),'Search products');
        await page.click('#key-action');
        await page.keyboard.type('ARke');
        assert.equal(await page.$$eval(options,items=>items.length),1);
        await press('ArrowDown');
        await press('Enter');
        assert.equal(await page.$eval('#key-action',el=>el.textContent),'Parked');
        await page.focus('#key-choice');
        await chord('j');
        await page.click('#key-save');
        await press('Escape');
        await chord('j');
        await waitCount(20);
        await press('Escape');
        console.log('STATE custom shortcut passed');
        for(const layout of ['keyboard','grid','modern']){
            await page.setViewport(layout==='grid'?{width:1024,height:768}:{width:1366,height:768});
            await page.select('.layout-choice',layout);
            await page.click('#parked');
            await waitCount(20);
            assert.ok(await page.$eval(box,e=>e===document.activeElement));
            await press('ArrowDown');
            await press('ArrowDown');
            assert.ok(await page.$eval(row,e=>e.nextElementSibling===document.activeElement));
            await press('ArrowUp');
            await press('ArrowUp');
            assert.ok(await page.$eval(box,e=>e===document.activeElement));
            await snap('first-'+layout);
            await page.keyboard.type('Guest');
            await waitCount(20);
            await page.waitForSelector('#more-parked:enabled',{visible:true});
            await page.waitForFunction(sel=>[...document.querySelectorAll(sel)].every(el=>el.innerText.includes('Guest')),{},row);
            await page.evaluate(sel=>document.querySelectorAll(sel)[19].focus(),row);
            await press('ArrowDown');
            assert.equal(await page.evaluate(()=>document.activeElement.id),'more-parked');
            if(layout==='keyboard'){
                await page.setOfflineMode(true);
                try{
                    await press('Enter');
                    await page.waitForSelector('#more-parked:not([aria-disabled])',{visible:true});
                    assert.equal(await page.evaluate(()=>document.activeElement.id),'more-parked');
                    await waitCount(20);
                }finally{await page.setOfflineMode(false);}
            }
            if(layout==='grid')await page.click('#more-parked');
            else await press('Enter');
            await waitCount(24);
            assert.ok(await page.$$eval(row,els=>els[20]===document.activeElement && new Set(els.map(el=>el.innerText)).size===24));
            assert.ok(await page.$eval('#more-parked',el=>el.hidden));
            await snap('older-'+layout);
            await page.focus(box);
            await page.keyboard.down('Control');
            await press('a');
            await page.keyboard.up('Control');
            await page.keyboard.type('EA + c');
            await waitCount(1);
            assert.match(await page.$eval(row,e=>e.innerText),/H-9012/);
            await snap('parked-'+layout);
            await press('Escape');
            if(await page.$('#parked-list[open]'))await press('Escape');
            await page.waitForSelector('#parked-list[open]',{hidden:true});
            console.log('STATE branch matches',layout);
        }
        await page.click('#parked');
        await waitCount(20);
        await page.keyboard.type('9012');
        await waitCount(1);
        await press('Enter');
        assert.ok(await page.$eval(row,e=>e===document.activeElement));
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:60000}),press('Enter')]);
        assert.equal(new URL(page.url()).hash,'#/sales/'+chosen+'/hold');
        await page.waitForFunction(()=>document.querySelectorAll('[id^=touchsale_item_qty]').length===2,{timeout:60000});
        await page.waitForFunction(()=>document.querySelector('.sale-tile-grid')?.innerText.includes('Croissant'),{timeout:45000});
        const restored=await page.evaluate(async()=>{
            const value=selector=>document.querySelector(selector)?.value;
            const suggestion=await new Promise((resolve,reject)=>PosnicPro.get({
                url:'items/getOnlineItemsAjaxList',data:{query:'',type:'normal'},timeout:15000
            },resolve,()=>reject(Error('Suggestion lookup failed'))));
            return {
                customer:value('#sales_new_customer_name'),note:value('#sales_description'),total:Number(value('#grand_total')),
                quantities:Object.fromEntries(Array.from(document.querySelectorAll('[id^=touchsale_item_qty]'),
                    el=>[el.id.slice('touchsale_item_qty'.length),Number(el.value)])),
                tiles:document.querySelector('.sale-tile-grid').innerText,
                suggestions:JSON.stringify(suggestion.suggestions)
            };
        });
        assert.equal(restored.customer,sample.customer_name);
        assert.equal(restored.note,sample.sales_description);
        assert.equal(restored.total,total);
        assert.deepEqual(restored.quantities,Object.fromEntries(items.map(item=>[String(item.item_id),item.item_quantity])));
        for(const source of [restored.tiles,restored.suggestions]){
            assert.match(source,/Croissant/i);
            assert.doesNotMatch(source,/Unavailable/);
        }
        console.log('STATE hydrated',total,restored.quantities);
        assert.deepEqual(await stock(),stockBefore);
        await snap('reopened');
        assert.deepEqual(await sales.find().sort({_id:1}).toArray(),before);
        console.log('Parked search passed');
    }catch(error){
        console.log('STATE issue',await page.evaluate(()=>[location.hash,document.activeElement.id,document.body.innerText.slice(-280)]));
        await snap('parked-issue');
        throw error;
    }
};
