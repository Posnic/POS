'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,db,capture,key,errors}){
    const visible=selector=>page.waitForSelector(selector,{visible:true,timeout:8000});
    const click=async selector=>{await visible(selector);await page.click(selector);};
    async function preview(size){
        await visible('#saved-receipt iframe');
        assert.equal(await page.$eval('#saved-receipt label select',el=>el.value),size);
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="'+size+'"]',{timeout:4000});
        assert.match(await frame.evaluate(()=>document.body.innerText),/Croissant/i);
        return frame;
    }
    try{
        await click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        await key('F9');
        await click('#cash[open] #confirm');
        await click('#sale-cart > [role=status] button[aria-haspopup=dialog]');
        await preview('58');
        await capture('initial');
        const sale=await db.collection('sales').findOne({});
        await key('Escape');
        await click('#classic:enabled');
        await visible('#sales_new_item_name');
        await click('#posnic-header-search');
        await page.type('#cmdk-input','receipt font size');
        await capture('search');
        await key('Enter');
        await visible('#rd-text-size');
        await page.waitForFunction(()=>document.activeElement.id==='rd-text-size',{timeout:8000});
        const before=await page.$$eval('.rd-block-card',els=>els.length);
        await click('#posnic-header-search');
        await page.type('#cmdk-input','add receipt text');
        await key('Enter');
        await page.waitForFunction(()=>document.activeElement.id==='rd-add-text',{timeout:8000});
        assert.equal(await page.$$eval('.rd-block-card',els=>els.length),before);
        await capture('classic');
        await click('[data-format="112"]');
        await page.select('#rd-text-size','16');
        await click('[data-default-format="112"]');
        assert.ok(await page.$eval('[data-format="112"]',el=>el.clientWidth>=96 && el.scrollWidth<=el.clientWidth));
        assert.ok(await page.$eval('#receipt-designer [data-action=save]',button=>{
            const box=button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
        }),'Save must clear the fixed header after navigating from search');
        await capture('edit');
        const response=page.waitForResponse(r=>r.url().includes('/setting/updateCommonSettings') && r.request().method()==='PUT');
        await click('#receipt-designer [data-action=save]');
        assert.equal((await response).status(),200);
        await page.waitForFunction(()=>!window.jQuery.active);
        const saved=(await db.collection('branches').findOne({})).receipt_designs;
        assert.equal(saved.defaultFormat,'112');
        assert.equal(saved.layouts['112'].fontSize,16);
        assert.equal(saved.layouts['80'].fontSize,12);
        await capture('saved');
        await page.evaluate(()=>{location.hash='#/sales/new';});
        await click('#modern-checkout');
        await click('#find-receipt');
        await page.type('#receipt-query',String(sale.sales_id));
        await key('Enter');
        const frame=await preview('112');
        assert.equal(await frame.$eval('.rd-document',el=>getComputedStyle(el).fontSize),'16px');
        await capture('reprint');
        assert.deepEqual(await db.collection('sales').find().toArray(),[sale]);
        assert.deepEqual(errors,[]);
        console.log('PASS 58mm import, Classic 112mm edit and save, Modern reprint, unchanged sale and 80mm size');
    }catch(error){
        await capture('error');
        throw error;
    }
};
