const assert = require('node:assert/strict');

module.exports = async function themeStart(page,{origin,db}) {
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const branches=db.collection('branches');
    const match={branch_name:'Test Bakery'};
    const shop=await branches.findOne(match);
    assert.equal(await branches.countDocuments(match),1);
    const key='posnic_theme_settings';
    async function open(expected){
        await page.evaluate(k=>localStorage.removeItem(k),key);
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/setting/getThemeSettings' &&
            r.request().method()==='GET',{timeout:45000});
        await page.goto(origin+'/public/dashboard.html',{waitUntil:'domcontentloaded'});
        const result=await response;
        assert.equal(result.status(),200);
        assert.deepEqual((await result.json()).data,{theme_settings:expected});
        await page.waitForFunction(color=>{
            const root=getComputedStyle(document.documentElement);
            const applied=root.getPropertyValue('--theme-primary-color').trim();
            return document.documentElement.dataset.theme==='github' && applied &&
                (!color || applied.toLowerCase()===color);
        },{},expected?.overrides.primaryColor);
        await page.waitForSelector('#v-pills-dashboard',{timeout:45000});
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+
            (expected?'/theme-custom.png':'/theme-default.png')});
        return page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
    }
    const update=value=>branches.updateOne({_id:shop._id},value===undefined?
        {$unset:{theme_settings:1}}:{$set:{theme_settings:value}});
    try {
        await update(undefined);
        assert.equal(await open(null),null);
        assert.equal((await branches.findOne(match)).theme_settings,undefined);
        console.log('STATE existing branch with no choice uses default and stores no preference');
        const saved={preset:'github',overrides:{primaryColor:'#176541'}};
        await update(saved);
        assert.deepEqual(await open(saved),saved);
        assert.deepEqual((await branches.findOne(match)).theme_settings,saved);
        console.log('STATE custom server theme applied and cached');
    } finally {
        await update(shop.theme_settings);
        await page.evaluate(k=>localStorage.removeItem(k),key);
    }
};
