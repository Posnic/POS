'use strict';
const assert=require('node:assert/strict');

// Exercise the actual dropdown and Bootstrap keyboard handlers. Limit the
// translated fixture to the picker so the sale can continue in its own locale.
module.exports=async function checkoutThemeKeys(page,capture){
    const session=await page.createCDPSession();
    const root='#dropdown-theme';
    const writer=process.env.CHECK_THEME_KEYS==='1';
    assert.equal(await page.evaluate(()=>PosnicPro.checkAccess('branch','write')),writer);
    assert.equal(!!await page.$('#dropdown-theme [data-theme-custom]'),writer);
    assert.equal(!!await page.$('#manage_sec_theme'),writer);
    const original=await page.$eval(root,el=>({
        lang:document.documentElement.lang,dir:document.documentElement.dir,
        label:el.querySelector('#themelink').getAttribute('aria-label'),
        words:[...el.querySelectorAll('lang')].map(n=>n.textContent),
        local:PosnicPro.themeManager.getFromLocal(),
        start:document.documentElement.getAttribute('data-theme')
    }));
    try{
        await session.send('Emulation.setDeviceMetricsOverride',{
            width:1024,height:600,screenWidth:1024,screenHeight:600,deviceScaleFactor:1,mobile:false
        });
        const contrast=require('./contrast.cjs');
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...presets,'custom']){
            await page.evaluate(preset=>{
                PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                PosnicPro.themeManager.markActiveThemeItem();
            },preset);
            const header=await contrast(page,root+' .dropdown-header');
            const description=await contrast(page,root+' .theme-item:not(.theme-active) small');
            console.log('Picker contrast',preset,header,description);
            assert.ok(header>=4.5 && description>=4.5);
        }
        for(const lang of ['uk','ta','ar']){
            const pack=require('../../../languages/'+lang+'.json');
            const count=await page.$eval(root,(el,{lang,pack})=>{
                document.documentElement.lang=lang;
                document.documentElement.dir=lang==='ar'?'rtl':'ltr';
                const decoder=document.createElement('textarea');
                PosnicPro.themeManager.applyTheme(lang==='ar'?
                    {preset:'custom',overrides:{primaryColor:'#006455',bodyBg:'#edf5f1'}}:
                    {preset:lang==='ta'?'dark':'default',overrides:{}});
                for(const n of el.querySelectorAll('lang')){
                    decoder.innerHTML=pack[n.className]||n.textContent;
                    n.textContent=decoder.value;
                }
                el.querySelector('#themelink').setAttribute('aria-label',pack.lang_theme);
                return el.querySelectorAll('.dropdown-item').length;
            },{lang,pack});
            await page.focus('#themelink');
            await page.keyboard.press('Enter');
            await page.waitForFunction(()=>{
                const menu=document.querySelector('#dropdown-theme .dropdown-menu.show');
                return menu && getComputedStyle(menu).opacity==='1';
            },{timeout:4000});
            await page.evaluate(()=>document.fonts.ready);
            const current=await page.$$eval(root+' [aria-current="true"]',els=>els.map(el=>el.dataset.preset||'custom'));
            assert.deepEqual(current,lang==='ar'?(writer?['custom']:[]):[lang==='ta'?'dark':'github']);
            const rows=[];
            for(let index=0;index<count;index++){
                await page.keyboard.press('ArrowDown');
                rows.push(await page.$eval(root,(el,index)=>{
                    const a=el.querySelectorAll('.dropdown-item')[index];
                    const box=a.getBoundingClientRect();
                    const menu=a.parentElement.getBoundingClientRect();
                    const css=getComputedStyle(a);
                    return {focus:a===document.activeElement,ring:parseFloat(css.outlineWidth),
                        fits:box.top>=Math.max(0,menu.top)-1 && box.bottom<=Math.min(innerHeight,menu.bottom)+1 &&
                            box.left>=0 && box.right<=innerWidth && a.scrollWidth<=a.clientWidth+1,
                        hit:a.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2))};
                },index));
            }
            await capture('picker-'+lang);
            console.log('Keyboard menu',lang,rows.length,'options',JSON.stringify(rows.filter(row=>
                !row.focus || row.ring<2 || !row.fits || !row.hit)));
            if(writer) assert.equal(await page.evaluate(()=>document.activeElement.textContent.trim()),pack.lang_custom_colours);
            assert.equal(await page.$('.tooltip.show'),null,'No tooltip obscures an open menu');
            assert.ok(rows.every(row=>row.focus && row.ring>=2 && row.fits && row.hit),'Every option is reachable and visible');
            await page.keyboard.press('Escape');
            await page.waitForSelector(root+' .dropdown-menu',{hidden:true,timeout:4000});
            assert.equal(await page.evaluate(()=>document.activeElement.id),'themelink');
            assert.deepEqual(await page.evaluate(()=>PosnicPro.themeManager.getFromLocal()),original.local);
        }
    } finally {
        await page.$eval(root,(el,original)=>{
            PosnicPro.themeManager.applyTheme(original.local||{preset:original.start||'default',overrides:{}});
            document.documentElement.dir=original.dir;
            document.documentElement.lang=original.lang;
            el.querySelector('#themelink').setAttribute('aria-label',original.label);
            [...el.querySelectorAll('lang')].forEach((n,i)=>{n.textContent=original.words[i];});
        },original);
        await session.detach();
    }
};

module.exports.search=async function search(page,capture,db,sale){
    const writer=process.env.CHECK_THEME_KEYS==='1';
    const before=await db.collection('branches').findOne({_id:sale.branch_id});
    await page.waitForFunction(()=>!window.jQuery.active && !window.jQuery(':animated').length,{timeout:10000});
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('#cmdk-input',{visible:true,timeout:5000});
    await page.type('#cmdk-input','Custom colours');
    const labels=await page.$$eval('#cmdk-list .cmdk-item span:first-child',els=>els.map(el=>el.textContent));
    console.log('Custom colours search',JSON.stringify(labels));
    await capture('theme-search');
    if(writer){
        assert.equal(labels[0],'Themes');
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>location.hash==='#/settings/theme' &&
            document.querySelector('#v-pills-theme')?.offsetWidth>0,{timeout:10000});
        await capture('theme-settings');
    }else{
        assert.ok(!labels.includes('Themes'));
        await page.keyboard.press('Escape');
    }
    assert.deepEqual(await db.collection('branches').findOne({_id:sale.branch_id}),before);
};
