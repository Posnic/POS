const assert=require('node:assert/strict');
const path=require('node:path');

module.exports=async function saleLabels(page){
    for(const locale of ['ar','de','ta']){
        const labels=require('../../../languages/'+locale+'.json');
        await page.setViewport({width:1024,height:768});
        await page.evaluate(code=>localStorage.setItem('language_code',code),locale);
        await page.reload();
        await page.waitForSelector('.keyboard-sale');
        await page.keyboard.press('F2');
        await page.keyboard.sendCharacter('Croissant');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#kb-save:enabled',{timeout:10000});
        assert.ok((await page.$eval('#kb-discount',el=>el.textContent)).startsWith(labels.lang_discount_title));
        assert.equal(await page.$eval('#new-customer',el=>el.textContent),labels.lang_new_customer);
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,locale+'.png')});
        assert.equal(await page.evaluate(()=>document.documentElement.dir),locale==='ar'?'rtl':'ltr');
        for(const id of ['#kb-save','#kb-print']){
            const result=await page.$eval(id,el=>{
                const r=el.getBoundingClientRect();
                return {label:el.innerText,visible:r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&r.width>0,
                    clipped:el.scrollWidth>el.clientWidth+1};
            });
            console.log(locale,id,result);
            assert.ok(result.label.startsWith(labels.lang_save_title));
            assert.ok(!result.label.includes(labels.lang_save));
            assert.ok(result.visible&&!result.clipped);
        }
        // Leave no unsaved lines before reloading the next language.
        await page.click('.lines > div > button:first-of-type');
        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount,{timeout:3000});
    }
};
