'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('a growing summary, scans and keyboard focus share one local scroll region',async t=>{
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({hasTouch:true,viewport:{width:1024,height:768}});
    await page.route('https://basket.test/**',route=>{
        if(route.request().url().endsWith('/basket.mjs'))return route.fulfill({
            path:path.join(__dirname,'../frontend/modern/design/basket.mjs'),contentType:'text/javascript'
        });
        return route.fulfill({contentType:'text/html',body:`<!doctype html>
            <style>section{overflow:auto;max-height:var(--ws-list-limit,none)}
            thead{position:sticky;top:0}button{height:46px}footer{height:94px}</style>
            <input aria-label="Scan"><section><table><thead><tr><th>Item</th></tr></thead>
            <tbody></tbody></table></section><aside></aside><footer>Pay</footer>
            <script type=module>
            import {mountBasket} from '/basket.mjs';
            const query=s=>document.querySelector(s);
            const rows=query('tbody');
            for(let i=0;i<20;i++)rows.insertRow().insertCell().innerHTML='<button>'+i+'</button>';
            window.dispose=mountBasket({viewport:query('section'),header:query('thead'),rows,
                summary:query('footer'),changes:[query('aside')],highlighted:r=>r.classList.contains('current')});
            query('input').focus();
            </script>`});
    });
    await page.goto('https://basket.test/');
    const bottom=()=>page.locator('footer').evaluate(el=>el.getBoundingClientRect().bottom);
    await page.waitForFunction(()=>document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight);
    await page.evaluate(()=>document.querySelector('aside').style.height='130px');
    await page.waitForFunction(()=>document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight);
    assert.ok(await bottom()>740);
    await page.evaluate(()=>document.querySelector('tbody tr:last-child').classList.add('current'));
    await page.waitForFunction(()=>document.querySelector('tbody tr:last-child').getBoundingClientRect().bottom<=
        document.querySelector('section').getBoundingClientRect().bottom);
    assert.equal(await page.evaluate(()=>document.activeElement.tagName),'INPUT');
    await page.keyboard.press('Tab');
    await page.waitForFunction(()=>document.activeElement.tagName==='BUTTON' &&
        document.activeElement.getBoundingClientRect().top>=document.querySelector('thead').getBoundingClientRect().bottom);
    assert.equal(await page.evaluate(()=>window.scrollY),0);
    await page.locator('button').first().tap();
    await page.evaluate(()=>{window.dispose();document.querySelector('aside').style.height='50px';});
    await page.setViewportSize({width:1200,height:820});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('section').evaluate(el=>el.style.getPropertyValue('--ws-list-limit')),'');
});
