const assert=require('node:assert/strict');

// Signed-in isolated fixture only. Never post a payment or change a real hold.
module.exports=async(page,{db})=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const sales=db.collection('sales');
    assert.equal(await sales.countDocuments(),0);
    const id=()=>new branch._id.constructor();
    const sample={branch_id:branch._id,license:branch.license,sale_process:'Hold',
        customer_name:'Lea + Co.',sales_id:'H-9012',sales_total:125,created_date:new Date()};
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
        await chord('p');
        await waitCount(20);
        await press('Escape');
        await page.click('#open-guide');
        await page.click('#edit-keys');
        await page.click('#key-action');
        const options='#shortcut-actions div button';
        assert.ok(await page.$$eval(options,items=>items.length)>10);
        await snap('actions');
        await press('ArrowDown');
        await press('Escape');
        assert.equal(await page.$eval('#key-action',el=>el.value),'F2');
        await page.click('#key-action');
        await page.keyboard.type('ARke');
        assert.equal(await page.$$eval(options,items=>items.length),1);
        await press('ArrowDown');
        await press('Enter');
        assert.equal(await page.$eval('#key-action',el=>el.value),'page:keyboard-sale.parked');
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
        await press('Enter');
        await page.waitForFunction(hash=>location.hash===hash,{timeout:12000},'#/sales/'+chosen+'/hold');
        assert.deepEqual(await sales.find().sort({_id:1}).toArray(),before);
        console.log('Parked search passed');
    }catch(error){
        console.log('STATE issue',await page.evaluate(()=>[location.hash,document.activeElement.id,document.body.innerText.slice(-280)]));
        await snap('parked-issue');
        throw error;
    }
};
