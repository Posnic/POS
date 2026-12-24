const assert = require('node:assert/strict');

module.exports = async function diningEntry(page,{db,origin}) {
    assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const branch = {branch_name:'Test Bakery'};
    const branches = db.collection('branches');
    const sale = origin+'/public/keyboard-sale.html';
    const writeOnly = process.argv.includes('--write-only');
    const restricted = process.argv.includes('--restricted');
    const desktop = await page.evaluate(()=>!!window.electronAPI);
    const snap = async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    async function visit(flag,status){
        const result = await branches.updateOne(branch,{$set:{table_options:flag}});
        assert.equal(result.matchedCount,1);
        const res = page.waitForResponse(r=>r.request().method()==='GET' &&
            new URL(r.url()).pathname==='/sales/keyboard-preview');
        await page.goto(sale,{waitUntil:'domcontentloaded'});
        const response=await res;
        assert.equal(response.status(),status);
        if(status!==200)await page.waitForSelector('.sale-recovery a:focus');
        return response;
    }
    if(restricted){
        await visit(true,403);
        assert.equal(await page.$('.restaurant-entry,#kb-save,a[href*="sales/new"],a[href*="kothistory"]'),null);
        console.log('STATE restricted role has no restaurant entry');
        return;
    }
    const first=await visit(true,409);
    const reason=await first.json();
    assert.equal(reason.code,'RESTAURANT_WORKSPACE');
    assert.equal(reason.canReadOrders,!writeOnly);
    if(writeOnly){
        assert.equal(await page.$('.restaurant-entry,#kb-save,a[href*="kot"],a[href*="sales/new"]'),null);
        assert.equal(await page.$eval('a:focus',a=>new URL(a.href).pathname),'/public/dashboard.html');
        console.log('STATE write-only role has no read links');
        return;
    }
    assert.equal(await page.$eval('a:focus',a=>a.getAttribute('href')),'dashboard.html#/kot_v2');
    assert.equal(await page.$('#kb-save,#find-return,a[href*="sales/new"]'),null);
    const history='a[href="dashboard.html#/kothistory"]';
    assert.ok(await page.$(history));
    assert.ok(await page.evaluate(()=>{
        const [entry,history,home]=[...document.querySelectorAll('.restaurant-entry a')].map(a=>a.getBoundingClientRect());
        return Math.abs(history.width-home.width)<1 && Math.abs(history.top-home.top)<1 &&
            Math.abs(home.right-entry.right)<1;
    }));
    await snap('dining');
    if(!desktop){
        await page.setViewport({width:320,height:568});
        await page.evaluate(()=>localStorage.setItem('language_code','ar'));
        await visit('true',409);
        assert.equal(await page.evaluate(()=>document.documentElement.dir),'rtl');
        assert.match(await page.$eval('.restaurant-entry',el=>el.textContent),/\p{Script=Arabic}/u);
        assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth &&
            [...document.querySelectorAll('.restaurant-entry a')].every(a=>a.getBoundingClientRect().height>=44)));
        await snap('dining-narrow');
        await page.setViewport({width:1366,height:768});
        await page.evaluate(()=>localStorage.setItem('language_code','en'));
        await visit(1,409);
    }
    await visit(true,409);
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    try{
        await page.waitForSelector('#kot_v2 .kv2-floor',{visible:true,timeout:90000});
    }finally{
        console.log('STATE floor entry',JSON.stringify(await page.evaluate(()=>({
            ready:!!document.querySelector('.kv2-floor'),
            enabled:window.PosnicPro?.local.get('table_options')==='enable',
            panel:!!document.querySelector('#kot_v2'),
            route:location.hash==='#/kot_v2'
        }))));
        await snap('kitchen');
    }
    console.log('STATE kitchen workspace reached by keyboard');
    await visit(true,409);
    await page.keyboard.press('Tab');
    assert.ok(await page.$(history+':focus'));
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    await page.waitForSelector('#kothistory',{visible:true,timeout:90000});
    await snap('table-history');
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE kitchen history reached without posting');
    await visit('unknown',409);
    assert.equal(await page.$('.restaurant-entry,#kb-save'),null);
    for(const value of ['false','disable','0']){
        await visit(value,200);
        await page.waitForSelector('#product-query:focus');
        assert.equal(await page.$('.restaurant-entry'),null);
    }
    console.log('STATE legacy off flags open retail, unknown flag keeps safe fallback');
};
