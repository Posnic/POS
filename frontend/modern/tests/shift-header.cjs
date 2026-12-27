const assert=require('node:assert/strict');
module.exports=async(page,origin,db,capture)=>{
    const store='Test Bakery · International Departures · Terminal 4';
    const result=await db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{branch_name:store}});
    assert.equal(result.matchedCount,1);
    const press=k=>page.keyboard.press(k);
    for(const lang of ['ta','ar','de']){
        await page.evaluate(code=>localStorage.setItem('language_code',code),lang);
        if(lang!=='ta')page.once('dialog',async dialog=>{
            assert.equal(dialog.type(),'beforeunload');
            await dialog.accept();
        });
        await page.goto(origin+'/public/keyboard-sale.html');
        await page.waitForSelector('#review-shift:enabled');
        await page.select('.layout-choice','grid');
        await page.focus('#product-query');
        await page.keyboard.type('Cro');await press('Enter');
        await page.waitForSelector('#kb-save:enabled');
        for(const width of [960,1024,1366]){
            await page.setViewport({width,height:768});
            await page.hover('#review-shift');
            const view=await page.evaluate(()=>{
                const button=document.querySelector('#review-shift'),header=button.closest('header');
                const branch=header.querySelector('.shift-shop'),label=button.querySelector('bdi');
                const {color,backgroundColor}=getComputedStyle(button);
                const box=button.getBoundingClientRect();
                return {height:header.offsetHeight,shop:branch.clientWidth,name:label.clientWidth,cut:label.scrollWidth-label.clientWidth,
                    color,backgroundColor,overflow:header.scrollWidth-header.clientWidth,
                    hit:button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))};
            });
            console.log('STATE header',lang,width,JSON.stringify(view));
            await capture('shift-'+lang+'-'+width);
            assert.ok(view.hit && view.cut<=1 && view.shop>50 && view.overflow<=1 && view.height<=64);
            assert.notEqual(view.color,view.backgroundColor);
        }
        await page.click('#review-shift');
        await page.waitForSelector('#shift-summary[open] dl:not([hidden])',{visible:true,timeout:12000});
        assert.ok((await page.$eval('#shift-summary',el=>el.textContent)).includes(store));
        await capture('summary-'+lang);
        await press('Escape');
        await page.waitForSelector('#shift-summary:not([open])',{timeout:5000});
        console.log('STATE shift focus',lang,await page.evaluate(()=>document.activeElement.id));
        await page.waitForSelector('#review-shift:focus',{timeout:5000});
        assert.equal(await page.$$eval('.lines>div',lines=>lines.length),1);
    }
};
