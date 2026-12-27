const assert=require('node:assert/strict');
const path=require('node:path');
module.exports=async(page,{db})=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(await db.collection('branches').countDocuments({branch_name:'Test Bakery'}),1);
    const sales=db.collection('sales'), before=await sales.countDocuments();
    const snap=(p,name)=>process.env.BOARD && p.screenshot({path:path.join(process.env.BOARD,name+'.png')});
    await page.setViewport({width:1366,height:768});
    await page.waitForFunction(()=>document.documentElement.dataset.receiptDemo==='true' &&
        window.PosnicPro?.userACL?.sales?.write && window.PosnicPro.palette);
    const dashboard=page.url();
    const read=p=>p.evaluate(()=>Object.entries(localStorage).filter(([key])=>key.startsWith('posnic.sale.layout.v1.')));
    const stored=await read(page);
    const search=async query=>{
        await page.keyboard.down('Control');
        await page.keyboard.press('k');
        await page.keyboard.up('Control');
        await page.waitForSelector('#cmdk-input:focus',{visible:true});
        await page.keyboard.type(query);
        await page.waitForFunction(()=>document.querySelector('#cmdk-list [role=option] span')?.textContent.includes('Sale layout'));
    };
    let searches=0;
    page.on('request',req=>{if(new URL(req.url()).pathname==='/search')searches++;});
    await search('sale layout');
    await page.waitForFunction(()=>[...document.querySelectorAll('#cmdk-list [role=option] span:first-child')]
        .filter(el=>el.textContent.includes('Sale layout')).length===3);
    const beforeIdle=searches;
    await new Promise(resolve=>setTimeout(resolve,350));
    assert.equal(searches,beforeIdle);
    await snap(page,'choices');
    await page.click('#cmdk-close');
    await page.waitForSelector('#cmdk-overlay[open]',{hidden:true});
    const url=origin+'/public/keyboard-sale.html';
    let theme;
    for(const [query,value,view] of [['modern till','modern','modern'],['keyboard till','keyboard','keyboard'],['touch till','grid','touch']]){
        console.log('STATE looking up',query);
        await search(query);
        const dest=url+'#layout='+value;
        const opened=page.browser().waitForTarget(target=>target.url()===dest,{timeout:12000});
        await page.keyboard.press('Enter');
        const till=await (await opened).page();
        try{
            await till.setViewport({width:1366,height:768});
            await till.waitForSelector('#product-query:focus',{visible:true});
            assert.equal(await till.$eval('.layout-choice',el=>el.value),value);
            assert.equal(await till.$eval('.modern-sale',el=>el.dataset.view),view);
            assert.deepEqual(await read(till),stored);
            const current=await till.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--theme-primary-color').trim());
            assert.ok(current);
            theme??=current;
            assert.equal(current,theme);
            await snap(till,view);
            assert.equal(page.url(),dashboard);
            console.log('STATE launched layout',view);
        }finally{await till.close();await page.bringToFront();}
    }
    await page.goto(url+'#layout=modern');
    await page.waitForSelector('.layout-choice',{visible:true});
    await page.select('.layout-choice','grid');
    assert.equal(page.url(),url);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('.layout-choice');
    assert.equal(await page.$eval('.layout-choice',el=>el.value),'grid');
    await page.goto('about:blank');
    await page.goto(url+'#layout=invalid');
    await page.waitForSelector('.layout-choice');
    assert.equal(await page.$eval('.layout-choice',el=>el.value),'grid');
    assert.equal(await sales.countDocuments(),before);
    console.log('STATE explicit choice restored, unknown layout ignored and zero sales');
};
