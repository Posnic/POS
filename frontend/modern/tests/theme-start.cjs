const assert = require('node:assert/strict');

module.exports = async function themeStart(page,{origin,db}) {
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const branches=db.collection('branches');
    const match={branch_name:'Test Bakery'};
    const shop=await branches.findOne(match);
    assert.equal(await branches.countDocuments(match),1);
    const key='posnic_theme_settings';
    let verifiedETag;
    async function open(expected,warm=false){
        // The signed-in dashboard may already have cached this branch's response.
        // Force a fresh body for the API assertion, then revalidate with the browser cache.
        await page.setCacheEnabled(warm);
        await page.evaluate(k=>localStorage.removeItem(k),key);
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/setting/getThemeSettings' &&
            r.request().method()==='GET',{timeout:45000});
        await page.goto(origin+'/public/dashboard.html',{waitUntil:'domcontentloaded'});
        const result=await response;
        if(warm && result.status()===304){
            assert.ok(verifiedETag,'a cached response needs a previously verified representation');
            assert.equal(result.headers().etag,verifiedETag);
        }else{
            assert.equal(result.status(),200);
            assert.deepEqual((await result.json()).data,{theme_settings:expected});
            verifiedETag=result.headers().etag;
        }
        console.log('STATE theme response',warm?'warm':'cold',result.status());
        await page.waitForFunction(color=>{
            const root=getComputedStyle(document.documentElement);
            const applied=root.getPropertyValue('--theme-primary-color').trim();
            return document.documentElement.dataset.theme==='github' && applied &&
                (!color || applied.toLowerCase()===color);
        },{},expected?.overrides.primaryColor);
        await page.waitForSelector('#v-pills-dashboard',{timeout:45000});
        await page.waitForSelector('#dashboard_greeting',{visible:true});
        if(expected){
            const colors=await page.evaluate(()=>{
                const greeting=document.querySelector('#dashboard_greeting');
                const style=getComputedStyle(greeting);
                return [style.getPropertyValue('--theme-primary-color').trim().toLowerCase(),
                    getComputedStyle(greeting.closest('.card')).backgroundColor,
                    getComputedStyle(greeting.closest('.card-body')).backgroundColor];
            });
            assert.deepEqual(colors,['#176541','rgb(236, 248, 239)','rgb(236, 248, 239)']);
        }
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+
            (expected?'/theme-custom.png':'/theme-default.png')});
        return page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
    }
    const update=value=>branches.updateOne({_id:shop._id},value===undefined?
        {$unset:{theme_settings:1}}:{$set:{theme_settings:value}});
    try {
        await update(undefined);
        assert.equal(await open(null),null);
        assert.equal(await open(null,true),null);
        assert.equal((await branches.findOne(match)).theme_settings,undefined);
        console.log('STATE existing branch with no choice uses default and stores no preference');
        const saved={preset:'github',overrides:{primaryColor:'#176541',cardBg:'#ecf8ef'}};
        await update(saved);
        assert.deepEqual(await open(saved),saved);
        assert.deepEqual(await open(saved,true),saved);
        assert.deepEqual((await branches.findOne(match)).theme_settings,saved);
        console.log('STATE custom server theme applied and cached');
        const checked=await page.evaluate(()=>{
            const manager=window.PosnicPro.themeManager;
            const presets=Object.keys(manager.presets);
            const token=()=>getComputedStyle(document.querySelector('#dashboard_greeting'))
                .getPropertyValue('--theme-primary-color').trim().toLowerCase();
            for(const preset of presets){
                manager.applyTheme({preset,overrides:{}});
                const original=token();
                manager.applyTheme({preset,overrides:{primaryColor:'#176541'}});
                if(token()!=='#176541')throw Error('Override missing '+preset);
                manager.applyTheme({preset,overrides:{}});
                if(!original || token()!==original)throw Error('Reset failed '+preset);
            }
            manager.applyTheme(manager.getFromLocal());
            return presets;
        });
        assert.ok(checked.length>=11);
        console.log('STATE override and reset',checked.join(','));
        assert.deepEqual(await page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key),saved);
    } finally {
        await page.setCacheEnabled(true);
        await update(shop.theme_settings);
        await page.evaluate(k=>localStorage.removeItem(k),key);
    }
};
