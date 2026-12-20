'use strict';
const assert=require('node:assert/strict');

module.exports=async function receiptLanguage({page,capture,key,touch,pack}){
    const viewport=page.viewport();
    const activate=async selector=>{
        await page.waitForSelector(selector,{visible:true});
        if(touch)return page.tap(selector);
        await page.focus(selector);
        await key('Enter');
    };
    const check=async (selector,label)=>{
        assert.ok(pack[label],label);
        assert.equal(await page.$eval(selector,el=>el.textContent.trim()),pack[label]);
    };
    const fit=async selector=>{
        const overflow=await page.$eval(selector,dialog=>[dialog,...dialog.querySelectorAll('h2, button, label, [role=alert], [role=status]')]
            .filter(el=>el.offsetWidth && (el.scrollWidth>el.clientWidth+1 || el.getBoundingClientRect().right>innerWidth+1 ||
                el.getBoundingClientRect().left<0)).map(el=>el.id || el.tagName));
        assert.deepEqual(overflow,[]);
    };
    const close=async selector=>{
        await key('Escape');
        await page.waitForSelector(selector+':not([open])');
    };
    if(touch){
        await page.setViewport({...viewport,width:360,height:740});
        await activate('#open-cart');
    }
    await capture('localized-cart');
    await check('#find-receipt','lang_modern_receipts');
    await check('#find-return','lang_modern_returns');
    await fit('.cart-heading');
    await activate('#find-receipt');
    await check('#receipt-search-title','lang_modern_find_receipt');
    await check('#browse-receipts','lang_browse_receipts');
    await page.type('#receipt-query','999999');
    await key('Enter');
    await page.waitForSelector('#receipt-lookup [role=alert]:not(:empty)');
    await capture('localized-missing');
    await check('#receipt-lookup [role=alert]','lang_receipt_lookup_missing');
    await fit('#receipt-lookup');
    await activate('#browse-receipts');
    await page.waitForFunction(text=>document.querySelector('#receipt-picker [role=status]').textContent===text,{},pack.lang_receipt_no_matches);
    await capture('localized-browse');
    await fit('#receipt-picker');
    await close('#receipt-picker');
    assert.equal(await page.$eval('#receipt-query',el=>el.value),'999999');
    await close('#receipt-lookup');
    await activate('#find-return');
    await check('#refund-title','lang_modern_return_items');
    await page.type('#refund-number','999999');
    await key('Enter');
    await page.waitForSelector('#refund [role=alert]:not(:empty)');
    await capture('localized-return');
    await check('#refund [role=alert]','lang_modern_return_missing');
    await fit('#refund');
    await close('#refund');
    assert.equal(await page.$eval('#review',el=>el.disabled),true);
    if(touch){
        await activate('#back-products');
        await page.setViewport(viewport);
    }
    await page.focus('#product-query');
    console.log('PASS localized receipts, no result, retained number, return lookup and cart');
};
