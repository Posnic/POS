const assert=require('node:assert/strict');

module.exports=async function documentFilters(page,kind){
    const invoice=kind==='invoice',root='#'+kind+'-browser ';
    const field='#'+kind+'-query',row=root+'.qb-rows button';
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6500});
    const press=key=>page.keyboard.press(key);
    const shot=name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+kind+'-'+name+'.png'});
    const chip=key=>root+'.qb-applied [data-field="'+key+'"]';
    const original=page.viewport();
    const searchTop=()=>page.$eval(field, input=>input.getBoundingClientRect().top);
    const before=await searchTop();
    await page.focus(field);
    await page.keyboard.sendCharacter('1011');
    await page.waitForFunction(s=>document.querySelector(s)?.innerText.includes('1011'),{},row);
    assert.ok(Math.abs(await searchTop()-before)<=1,'Filtering must not move the search controls');
    await page.click(root+'summary');
    await page.select(root+'select[name=state]',invoice?'overdue':'accepted');
    await page.select(root+'select[name=sort]',invoice?'due_asc':'valid_asc');
    await page.click(root+'summary');
    await page.waitForFunction(s=>document.querySelector(s).innerText.includes('No matching'),{},root+'[role=status]');
    await shot('no-match');
    await wait(chip('state'));
    assert.match(await page.$eval(chip('state'),e=>e.textContent),invoice?/Overdue/:/Accepted/);
    await page.focus(chip('state'));
    await press('Enter');
    await wait(row);
    assert.ok(await page.$eval(row,e=>e.innerText.includes('1011')));
    assert.equal(await page.$eval(field,e=>e.value),'1011');
    assert.ok(await page.$(chip('sort')+':focus'));
    await page.setViewport({width:360,height:740});
    await page.evaluate(()=>document.documentElement.dir='rtl');
    await shot('single-filter');
    assert.ok(await page.$eval(chip('sort'),el=>el.offsetHeight>=44 && el.closest('dialog').scrollWidth<=el.closest('dialog').clientWidth+1));
    await page.tap(chip('sort'));
    await wait(field+':focus');
    await wait(row);
    assert.equal(await page.$eval(field,e=>e.value),'1011');
    assert.equal(await page.$(root+'.qb-applied button'),null);
    await page.evaluate(()=>document.documentElement.dir='ltr');
    await page.setViewport(original);
    await page.click(root+'[type=reset]');
    await page.waitForFunction(s=>document.querySelectorAll(s).length===10,{},row);
    // The fixture branch crosses a daylight-saving boundary on March 8.
    await page.click(root+'summary');
    for(const name of ['from','to']){
        await page.$eval(root+'input[name='+name+']',input=>{
            input.value='2026-03-08';
            input.dispatchEvent(new Event('change',{bubbles:true}));
        });
    }
    await page.click(root+'summary');
    await page.waitForFunction(s=>document.querySelectorAll(s).length===1 &&
        document.querySelector(s).innerText.includes('1000'),{},row);
    for(const name of ['from','to']){
        const label=await page.$eval(chip(name),el=>el.getAttribute('aria-label'));
        assert.match(label,/Mar 8, 2026/);
        assert.match(label,/Remove/);
    }
    await page.click(chip('to'));
    await wait(chip('from')+':focus');
    await page.waitForFunction(s=>document.querySelectorAll(s).length===10,{},row);
    assert.equal(await page.$eval(root+'input[name=from]',el=>el.value),'2026-03-08');
    await page.click(root+'[type=reset]');
    await page.waitForFunction(s=>document.querySelectorAll(s).length===10,{},row);
    console.log('STATE recovered document by clearing one filter',kind);
};
