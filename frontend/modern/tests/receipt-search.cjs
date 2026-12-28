'use strict';

const assert = require('node:assert/strict');

module.exports = async function receiptSearch(page, snap) {
    const wait = selector => page.waitForSelector(selector, {visible:true,timeout:8000});
    const press = key => page.keyboard.press(key);
    const receipt = '#receipt-picker';
    const number = receipt+' input[name=number]';
    const row = receipt+' li > button';
    const queries = [];
    const fieldTop = () => page.$eval(number, el => el.getBoundingClientRect().top);
    const pause = () => new Promise(resolve => setTimeout(resolve,480));
    const watch = request => {
        const url = new URL(request.url());
        if (url.pathname === '/sales' && url.searchParams.has('receipt_picker')) queries.push(url.searchParams);
    };
    page.on('request', watch);
    try {
        await press('F2');
        await wait('#product-query:focus');
        await page.keyboard.down('Alt');await press('a');await page.keyboard.up('Alt');
        await wait('.kb-extra[open] button:focus');
        for(let i=0;i<40 && !(await page.$('#browse-receipts:focus'));i++)await press('Tab');
        await wait('#browse-receipts:focus');
        await press('Enter');
        await wait(number+':focus');
        await wait(receipt+' li:nth-child(10)');
        const top = await fieldTop();
        await page.keyboard.type('QA3966-');
        await page.waitForFunction(() => document.querySelectorAll('#receipt-picker li').length === 10 &&
            document.querySelector('#receipt-picker ol').textContent.includes('QA3966-'), {timeout:4000});
        await wait(number+':focus');
        await snap('live-number');
        await press('Enter');
        await wait(row+':focus');
        assert.equal(queries.filter(q => q.get('sales_id')==='QA3966-' && q.get('page')==='1').length,1);
        await press('End');
        await wait(receipt+' li:nth-child(10) > button:focus');
        await press('Home');
        await wait(receipt+' li:first-child > button:focus');
        await press('End');
        await press('ArrowDown');
        await wait(receipt+' li:only-child > button:focus');
        await press('PageUp');
        await wait(receipt+' li:nth-child(10)');
        await wait(receipt+' li:first-child > button:focus');
        await press('PageDown');
        await wait(receipt+' li:only-child > button:focus');
        await press('ArrowUp');
        await wait(number+':focus');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.type('QA3874-AddC');
        await press('Enter');
        await wait(receipt+' li:only-child > button:focus');
        assert.match(await page.$eval(row, el=>el.textContent),/QA3874-AddC/);
        await press('ArrowUp');
        await press('Tab');
        await wait(receipt+' input[name=customer]:focus');
        await page.keyboard.type('iLLo');
        await wait(receipt+' li:only-child > button');
        await wait(receipt+' input[name=customer]:focus');
        assert.ok(Math.abs(top-await fieldTop())<=1);
        await snap('live-customer');
        await press('Tab');await press('Enter');await press('Tab');
        await wait(receipt+' input[name=product]:focus');
        await page.keyboard.type('0012390814259');
        await press('Enter');
        await wait(receipt+' li:only-child > button:focus');
        await press('Enter');
        await wait(receipt+' .receipt-lines [data-match]');
        await snap('live-product');
        assert.equal(queries.filter(q=>[...q.values()].includes('0012390814259') && !q.has('receipt_id')).length,1);
        await press('Escape');
        await page.waitForSelector(receipt,{hidden:true});
        await press('F2');
        await wait('#product-query:focus');
        for(const layout of ['grid','modern']){
            await page.select('.layout-choice',layout);
            const menu=await page.$eval('#browse-receipts',b=>b.closest('details').className);
            await page.click('.'+menu+' summary');
            await page.click('#browse-receipts');
            await wait(receipt+' li:nth-child(10)');
            const before = await fieldTop();
            await page.type(number,'QA3874-AddC');
            await wait(receipt+' li:only-child > button');
            assert.ok(Math.abs(before-await fieldTop())<=1);
            await wait(number+':focus');
            await snap('live-'+layout);
            await page.keyboard.type('x');
            await press('Escape');
            await page.waitForSelector(receipt,{hidden:true});
            await pause();
            assert.equal(queries.some(q=>q.get('sales_id')==='QA3874-AddCx'),false);
        }
        console.log('STATE receipt search, pagination, customer, keyboard barcode and one query per submitted filter passed');
    } finally {
        page.off('request',watch);
    }
};
