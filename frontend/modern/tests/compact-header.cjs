const assert=require('node:assert/strict');

exports.exercise=async(page,session,expectedCaption=session.shop)=>{
    const results=[];
    for(const [locale,width] of [['ta',1366],['ta',390],['ar',320],['de',375],['ja',480],['en',540]]){
        await page.evaluate(locale=>localStorage.setItem('language_code',locale),locale);
        await page.setViewport({width,height:768});
        await page.reload();
        await page.waitForSelector('#new-customer');
        if(width<760)await page.click('#open-cart');
        const result=await page.evaluate(async()=>{
            await document.fonts.ready;
            const header=document.querySelector('.modern-sale > header');
            const title=header.querySelector('strong');
            const bounds=Array.from(header.children).filter(el=>el.getClientRects().length)
                .map(el=>el.getBoundingClientRect());
            const centers=bounds.map(r=>r.y+r.height/2);
            return {
                lang:document.documentElement.lang,dir:document.documentElement.dir,
                caption:title.textContent,customer:document.querySelector('.customer-label').innerText,
                action:document.querySelector('#new-customer').innerText,
                back:document.querySelector('#back-products').textContent,
                discount:document.querySelector('.discount label').firstChild.nodeValue,
                payment:document.querySelector('#review').textContent,
                height:header.offsetHeight,delta:Math.max(...centers)-Math.min(...centers),
                fits:bounds.every(r=>r.left>=0 && r.right<=innerWidth) && document.documentElement.scrollWidth<=innerWidth
            };
        });
        results.push(result);
        console.log(locale,width,JSON.stringify(result));
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+locale+'-'+width+'.png'});
        if(width<760){
            // The add action lives inside the compact customer picker.
            await page.click('#choose-customer');
            await page.waitForSelector('#customer-picker[open] #new-customer',{visible:true});
            await page.click('#new-customer');
            await page.waitForSelector('#new-name',{visible:true});
            const entry=await page.$eval('#customer-entry',dialog=>{
                const box=dialog.getBoundingClientRect();
                return {
                    focus:document.activeElement.id,
                    fits:box.left>=0 && box.right<=innerWidth && dialog.scrollWidth<=dialog.clientWidth,
                    save:dialog.querySelector('#save-customer').innerText,
                    warning:dialog.querySelector('#customer-effect').innerText
                };
            });
            assert.equal(entry.focus,'new-name');
            assert.ok(entry.fits);
            const labels=require('../../../languages/'+(locale==='en'?'_english':locale)+'.json');
            assert.equal(entry.save,labels.lang_save_title);
            assert.equal(entry.warning,labels.lang_modern_customer_saved_now);
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/customer-'+locale+'.png'});
            await page.keyboard.press('Escape');
            await page.waitForSelector('#customer-entry',{hidden:true});
            await page.keyboard.press('Escape');
        }
    }
    for(const row of results){
        assert.equal(row.caption,expectedCaption);
        assert.ok(row.fits && row.delta<=2);
        assert.notEqual(row.customer,row.action);
        if(row.lang!=='en'){
            assert.notEqual(row.back,'Back to products');
            assert.notEqual(row.discount,'Order discount');
            assert.notEqual(row.payment,'Review cash payment');
        }
    }
    assert.equal(results[0].customer,'வாடிக்கையாளர்');
    assert.equal(results[2].dir,'rtl');
    console.log('Distinct customer labels and one aligned header row passed.');
};
