const assert = require('node:assert/strict');

module.exports = async page => {
    const origin = new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    for(const [code,lang,width] of [['404','en',1366],['500','en',320],['email','ar',320],['500','ta',320],['404','de',320]]) {
        await page.evaluate(language=>{
            localStorage.setItem('language_code',language);
            localStorage.setItem('posnic_theme_settings',JSON.stringify({preset:language==='ar'?'dark':'github',overrides:{}}));
        },lang);
        await page.setViewport({width,height:width===320?568:768});
        const response = await page.goto(origin+'/public/error-'+code+'.html');
        assert.equal(response.status(),200);
        await page.waitForFunction(language=>document.documentElement.lang===language && window.PosnicPro?.themeManager, {timeout:7000},lang);
        const state = await page.evaluate(()=>({
            width:document.documentElement.scrollWidth,
            theme:document.documentElement.dataset.theme,
            rtl:getComputedStyle(document.body).direction==='rtl',
            href:document.querySelector('main a').getAttribute('href'),
            home:document.querySelector('main a span').textContent,
            height:document.querySelector('main a').offsetHeight
        }));
        assert.equal(state.width,width);
        assert.equal(state.theme,lang==='ar'?'dark':'github');
        assert.equal(state.rtl,lang==='ar');
        assert.equal(state.href,'index.html');
        assert.equal(state.home==='Open Posnic',lang==='en');
        assert.ok(state.height>=44);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('main a')),true);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+code+'-'+lang+'.png',fullPage:true});
        console.log('STATE recovery',code,lang,width,state.theme);
    }
    await page.setJavaScriptEnabled(false);
    try {
        await page.goto(origin+'/public/error-email.html');
        await page.keyboard.press('Tab');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
        assert.equal(new URL(page.url()).pathname,'/public/index.html');
    } finally {
        await page.setJavaScriptEnabled(true);
    }
    assert.deepEqual(errors,[]);
    console.log('STATE recovery works without JavaScript');
};
