'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('Modern rail works without a dashboard, hidden links or global shortcuts',async t=>{
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({hasTouch:true,viewport:{width:1024,height:768}});
    await page.route('https://rail.test/**',route=>{
        const file=new URL(route.request().url()).pathname.slice(1);
        if(['rail.mjs','rail.css'].includes(file))return route.fulfill({
            path:path.join(__dirname,'../frontend/modern/design',file),
            contentType:file.endsWith('.css')?'text/css':'text/javascript'
        });
        return route.fulfill({contentType:'text/html',body:`<!doctype html>
          <meta charset="utf-8"><link rel="stylesheet" href="/rail.css">
          <style>nav{display:grid;width:84px;grid-template-columns:minmax(0,1fr);
           --ws-ink:#18283c;--ws-surface:white;background:var(--ws-ink)}</style>
          <nav role="tablist" aria-orientation="vertical" class="ws-rail-till">
           <button role="tab" id="one" title="First">1</button>
           <button role="tab" id="two" hidden>2</button>
           <button role="tab" id="three" disabled>3</button>
           <button role="tab" id="four">4</button>
          </nav><input id="scan">`});
    });
    await page.goto('https://rail.test/');
    await page.evaluate(async()=>{
        const {mountRail}=await import('/rail.mjs');
        const root=document.querySelector('nav');
        window.original=root.innerHTML;
        window.labels=['Bestandsverwaltung','Hidden','Unavailable','الطلبات'];
        window.activations=[];
        root.addEventListener('click',event=>activations.push(event.target.closest('button').id));
        window.mount=()=>mountRail(root,Array.from(root.children,(control,i)=>({
            control,key:'item'+i,label:()=>labels[i],icon:'data:,'
        })));
        window.rail=mount();
    });
    const focused=()=>page.evaluate(()=>document.activeElement.id);
    await page.getByRole('tab',{name:'Bestandsverwaltung'}).focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(),'four');
    await page.keyboard.press('Control+ArrowUp');
    assert.equal(await focused(),'four');
    await page.keyboard.press('Space');
    assert.deepEqual(await page.evaluate(()=>activations),['four']);
    await page.evaluate(()=>{
        document.documentElement.dir='rtl';
        window.labels=['விற்பனை','Hidden','Unavailable','商品一覧'];
        rail.refresh();
    });
    await page.getByRole('tab',{name:'விற்பனை'}).tap();
    await page.getByRole('tab',{name:'商品一覧'}).tap();
    assert.deepEqual(await page.evaluate(()=>activations),['four','one','four']);
    assert.ok(await page.evaluate(()=>Array.from(document.querySelectorAll('nav button'))
        .every(el=>!el.offsetWidth||(el.offsetHeight>=44 && el.scrollWidth<=el.clientWidth+1))));
    await page.focus('#scan');
    await page.keyboard.press('Home');
    assert.equal(await focused(),'scan');
    assert.ok(await page.evaluate(()=>{
        rail.dispose();
        rail.dispose();
        return document.querySelector('nav').innerHTML===original;
    }));
    await page.focus('#one');
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(),'one');
    await page.evaluate(()=>{window.rail=mount();document.querySelector('#two').hidden=false;});
    await page.keyboard.press('ArrowDown');
    assert.equal(await focused(),'two');
    assert.equal(await page.locator('.workspace-module').count(),4);
});
