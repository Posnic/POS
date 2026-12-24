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
    assert.equal(await page.$eval('a:focus',a=>a.getAttribute('href')),'dashboard.html#/sales/new');
    assert.equal(await page.$('#kb-save,#find-return'),null);
    const history='a[href="dashboard.html#/kothistory"]';
    const kitchen='a[href="dashboard.html#/kot"]';
    assert.equal(!!await page.$(history),!writeOnly);
    assert.equal(!!await page.$(kitchen),!writeOnly);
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
    if(!writeOnly){
        await page.keyboard.press('Tab');
        assert.ok(await page.$(kitchen+':focus'));
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
        await page.waitForSelector('#kot',{visible:true,timeout:90000});
        await snap('kitchen');
        console.log('STATE kitchen workspace reached by keyboard');
        await visit('1',409);
        await page.keyboard.press('Tab');
        await page.keyboard.press('Tab');
        assert.ok(await page.$(history+':focus'));
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
        await page.waitForSelector('#kothistory',{visible:true,timeout:90000});
        await snap('table-history');
        console.log('STATE kitchen history reached by keyboard');
    }
    await visit('enable',409);
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    await page.waitForSelector('#sales_new',{visible:true,timeout:90000});
    await snap('dining-sale');
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE new sale reached without posting');
    await visit('unknown',409);
    assert.equal(await page.$('.restaurant-entry,#kb-save'),null);
    for(const value of ['false','disable','0']){
        await visit(value,200);
        await page.waitForSelector('#product-query:focus');
        assert.equal(await page.$('.restaurant-entry'),null);
    }
    console.log('STATE legacy off flags open retail, unknown flag keeps safe fallback');
};
