const assert = require('node:assert/strict');

module.exports = async page => {
    const origin = new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    // Leave the dashboard before seeding preferences. Its startup request can
    // finish while the first test is writing the saved theme.
    await page.goto(origin+'/public/error-404.html');
    const errors = [];
    page.on('pageerror',err=>errors.push(err.message));
    for(const [code,lang,width] of [['404','en',1366],['500','en',320],['email','ar',320],['500','ta',320],['404','de',320],['email','zh-CN',320],['500','ur',320]]) {
        await page.evaluate(language=>{
            localStorage.setItem('language_code',language);
            localStorage.setItem('posnic_theme_settings',JSON.stringify({preset:['ar','ur'].includes(language)?'dark':'github',overrides:{}}));
        },lang);
        await page.setViewport({width,height:width===320?568:768});
        const response = await page.goto(origin+'/public/error-'+code+'.html');
        assert.ok([200,304].includes(response.status()));
        await page.waitForFunction(language=>document.documentElement.lang===language && window.PosnicPro?.themeManager, {timeout:7000},lang);
        const state = await page.evaluate(()=>({
            width:document.documentElement.scrollWidth,
            inside:[...document.querySelectorAll('main,main *')].every(element=>{
                const box=element.getBoundingClientRect();
                return box.left>=0 && box.right<=innerWidth;
            }),
            theme:document.documentElement.dataset.theme,
            rtl:getComputedStyle(document.body).direction==='rtl',
            href:document.querySelector('main a').getAttribute('href'),
            home:document.querySelector('main a span').textContent,
            height:document.querySelector('main a').offsetHeight
        }));
        assert.equal(state.width,width);
        assert.ok(state.inside);
        assert.equal(state.theme,['ar','ur'].includes(lang)?'dark':'github');
        assert.equal(state.rtl,['ar','ur'].includes(lang));
        assert.equal(state.href,'index.html');
        assert.equal(state.home==='Open Posnic',lang==='en');
        assert.ok(state.height>=44);
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.matches('main a')),true);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+code+'-'+lang+'.png',captureBeyondViewport:false});
        console.log('STATE recovery',code,lang,width,state.theme);
    }
    const samples=await page.evaluate(async ()=>{
        const manager=window.PosnicPro.themeManager;
        const lum=value=>{
            const [r,g,b]=value.match(/\d+/g).map(channel=>{
                const v=Number(channel)/255;
                return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;
            });
            return 0.2126*r+0.7152*g+0.0722*b;
        };
        const samples=[];
        for(const preset of [...Object.keys(manager.presets),'custom']){
            const overrides=preset==='custom'?{bodyBg:'#fffaee',textPrimary:'#243932'}:{};
            manager.applyTheme({preset,overrides});
            const link=getComputedStyle(document.querySelector('main a'));
            const fg=lum(link.color),bg=lum(link.backgroundColor);
            samples.push([preset,(Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05)]);
        }
        return samples;
    });
    assert.deepEqual(samples.filter(([,contrast])=>!(contrast>=4.5)),[]);
    console.log('STATE recovery link contrast samples',samples.length);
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
