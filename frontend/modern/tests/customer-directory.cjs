const assert=require('node:assert/strict');

// Runs only in the sandbox's disposable database.
module.exports=async function directory(page,db,session){
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.equal(String(branch._id),session.branch);
    const people=db.collection('customers');
    const sales=await db.collection('sales').countDocuments();
    const rows=Array.from({length:10000},(_,i)=>({
        name:'Test Directory '+String(i).padStart(5,'0'),phone:'+1202555'+String(i).padStart(4,'0'),
        license:branch.license,branch_id:branch._id,status:'active',demo_pack:'training'
    }));
    const created=await people.insertMany(rows);
    assert.equal(created.insertedCount,rows.length);
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{timeout:5000});
    const input='#customer-picker input';
    const first='#customer-picker .customer-result';
    const focus=()=>page.$eval(':focus',el=>el.textContent.trim());
    const selected=()=>page.$eval('#choose-customer',el=>el.previousElementSibling.value);
    await press('F2');
    await page.keyboard.type('Cro');
    await press('Enter');
    await wait('#kb-save:enabled');
    const original=await selected();
    const basket=await page.$eval('.lines',el=>el.innerText);
    async function open(){
        await page.keyboard.down('Alt');
        try{await press('c');}finally{await page.keyboard.up('Alt');}
        await wait(input+':focus');
    }
    const matches=[];
    page.on('request',r=>{
        const url=new URL(r.url());
        if(url.pathname==='/customers/getCustomersAjaxList')matches.push(url.searchParams.get('query'));
    });
    for(const query of ['Test Directory 09999','+١ (٢٠٢) ٥٥٥-٩٩٩٩']){
        await open();
        const start=performance.now();
        await page.keyboard.sendCharacter(query);
        await press('Enter');
        await wait('#product-query:focus');
        assert.equal(await selected(),String(created.insertedIds[9999]));
        console.log('elapsed unique ms',Math.round(performance.now()-start));
    }
    await open();
    const start=performance.now();
    await page.keyboard.sendCharacter('Test Directory');
    await press('ArrowDown');
    await wait(first);
    console.log('elapsed directory ms',Math.round(performance.now()-start));
    assert.ok(await page.$(first+':focus'),'Down pressed while searching should focus the first result');
    assert.ok((await focus()).includes(rows[0].name));
    assert.equal(await page.$$eval(first,els=>els.length),12);
    await press('PageDown');
    await page.waitForFunction(name=>document.activeElement.textContent.includes(name),{timeout:5000},rows[12].name);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/directory.png'});
    await press('ArrowDown');
    assert.ok((await focus()).includes(rows[13].name));
    await press('Enter');
    await wait('#product-query:focus');
    assert.notEqual(await selected(),original);
    assert.equal(await selected(),String(created.insertedIds[13]));
    assert.equal(matches.filter(q=>q==='Test Directory').length,2);
    assert.equal(await page.$eval('.lines',el=>el.innerText),basket);
    assert.equal(await db.collection('sales').countDocuments(),sales);
    console.log('STATE 10000 customers, page two selected by ID, scan ready, no sale');
};
