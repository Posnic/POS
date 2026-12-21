const assert=require('node:assert/strict');

module.exports=async function touchMenu(page,capture,session){
    const icon='#themelink';
    const menu='#dropdown-theme .dropdown-menu';
    const resize=height=>session.send('Emulation.setDeviceMetricsOverride',{
        width:1024,height,screenWidth:1024,screenHeight:height,deviceScaleFactor:1,mobile:false
    });
    try{
        for(const height of [768,600]){
            await resize(height);
            await page.tap(icon);
            await page.waitForSelector(menu+'.show',{visible:true,timeout:4000});
            await page.waitForFunction(selector=>getComputedStyle(document.querySelector(selector)).opacity==='1',
                {timeout:4000},menu);
            const state=await page.$eval(menu,el=>{
                const r=el.getBoundingClientRect();
                const button=document.querySelector('#themelink');
                const labels=[...el.querySelectorAll('.dropdown-item')];
                const supported=Object.keys(PosnicPro.themeManager.presets).map(k=>k==='default'?'github':k);
                return {height:innerHeight,top:r.top,bottom:r.bottom,left:r.left,right:r.right,
                    trigger:Math.min(button.offsetWidth,button.offsetHeight),expanded:button.getAttribute('aria-expanded'),
                    smallest:Math.min(...labels.map(a=>a.offsetHeight)),scrollable:el.scrollHeight>el.clientHeight,
                    missing:[...new Set(supported)].filter(key=>!labels.some(a=>a.dataset.preset===key))};
            });
            console.log('Touch theme menu',JSON.stringify(state));
            await capture('touch-menu-'+height);
            assert.equal(state.expanded,'true');
            assert.deepEqual(state.missing,[]);
            assert.ok(state.height===height && state.top>=0 && state.bottom<=height && state.left>=0 && state.right<=1024,
                'Theme menu fits the viewport');
            assert.ok(state.trigger>=44 && state.smallest>=44,'Theme touch targets are at least 44px');
            const last=menu+' .dropdown-item:last-child';
            if(state.scrollable){
                const x=Math.round((state.left+state.right)/2);
                const y=Math.round(state.bottom-20);
                await page.$eval(menu,el=>{
                    delete el.dataset.finished;
                    el.addEventListener('scrollend',()=>{el.dataset.finished='true';},{once:true});
                });
                await page.touchscreen.touchStart(x,y);
                for(let step=1;step<=10;step++) await page.touchscreen.touchMove(x,y-40*step);
                await page.touchscreen.touchEnd();
                await page.waitForSelector(menu+'[data-finished="true"]',{timeout:4000});
            }
            await page.waitForFunction(selector=>{
                const el=document.querySelector(selector),box=el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
            },{timeout:4000},last);
            await capture('touch-end-'+height);
            assert.ok(await page.$eval(icon,el=>{
                const r=el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
            }),'Theme button remains reachable after scrolling');
            await page.tap(icon);
            await page.waitForSelector(menu,{hidden:true,timeout:4000});
            assert.equal(await page.$eval(icon,el=>el.getAttribute('aria-expanded')),'false');
        }
    } finally {
        await resize(768);
    }
};
