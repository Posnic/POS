const assert=require('node:assert/strict');

module.exports=async function tender({page,capture,db,writes}){
    const field='#tendered_amount';
    async function type(value){
        await page.focus(field);
        await page.keyboard.down('Control');
        await page.keyboard.press('a');
        await page.keyboard.up('Control');
        await page.keyboard.type(value,{delay:65});
    }
    async function view(name){
        await page.evaluate(async()=>{
            await document.fonts.ready;
            await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
        });
        const report=await page.$eval('.sale-entry-grid',grid=>{
            const targets=Array.from(grid.querySelectorAll('#save_btn,.infobar-tender-close,#tendered_amount,#Partial_amount,#render_amount button'))
                .filter(el=>el.offsetWidth).map(el=>{
                    const r=el.getBoundingClientRect();
                    return [el.id||el.innerText,Math.round(r.left),Math.round(r.right),Math.round(r.height),Math.round(r.bottom)];
                });
            return {width:innerWidth,overflow:grid.scrollWidth-grid.clientWidth,targets};
        });
        console.log('Tender',name,JSON.stringify(report));
        await capture(name);
        assert.ok(report.overflow<=1 && report.targets.length>=6);
        assert.ok(report.targets.every(([,l,r,h])=>l>=0 && r<=report.width && h>=44));
    }
    await page.waitForFunction(()=>document.querySelector('#tendered_payment').innerText==='25.00' &&
        document.querySelector('#payment_id .payment_mode:checked') && !window.jQuery(':animated').length);
    await view('allocated');
    await type('20');
    await page.waitForSelector('#tender_status.is-short',{visible:true,timeout:3000});
    assert.match(await page.$eval('#tender_status',el=>el.innerText),/5\.00/);
    await page.click('#save_btn');
    await page.waitForSelector('#tendered_amount[aria-invalid=true]',{timeout:3000});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'tendered_amount');
    await view('refused');
    assert.equal(writes(),0);
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    await type('25');
    await page.waitForSelector('#tender_status.is-exact',{visible:true});
    await view('exact');
    await type('30');
    await page.waitForSelector('#tender_status.is-over',{visible:true});
    assert.equal(await page.$eval('#tendered_balance',el=>el.innerText),'5.00');
    await view('change');
    const minus='#controls-10 button:first-child';
    const plus='#controls-10 button:last-child';
    assert.match(await page.$eval(minus,el=>el.getAttribute('aria-label')),/Decrease.*10/);
    await page.click(minus);
    await page.waitForFunction(()=>Number(document.querySelector('#tendered_amount').value)===20,{timeout:3500});
    assert.equal(await page.$eval('#tendered_balance',el=>el.innerText),'0.00');
    await page.click('#denom-btn-10');
    await page.waitForFunction(()=>Number(document.querySelector('#tendered_amount').value)===30,{timeout:3500});
    assert.match(await page.$eval(plus,el=>el.getAttribute('aria-label')),/Increase.*10/);
    assert.equal(await page.$eval('#tendered_balance',el=>el.innerText),'5.00');
    console.log('PASS note removal and replacement');
    if(process.env.DONE_PHONE==='1'){
        const size=page.viewport();
        const contrast=require('./contrast.cjs');
        const original=await page.evaluate(()=>({
            dir:document.documentElement.dir,
            settings:PosnicPro.themeManager.getFromLocal()||{preset:document.documentElement.dataset.theme}
        }));
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...presets,'custom']){
            await page.evaluate(preset=>{
                const rtl=preset==='custom';
                document.documentElement.dir=rtl?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset,overrides:rtl?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            },preset);
            await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            await page.waitForFunction(()=>!document.querySelector('.sale-entry-grid')
                .getAnimations({subtree:true}).some(a=>a instanceof CSSTransition && a.playState==='running'));
            const ratios=[];
            for(const selector of ['#save_btn','#tendered_amount','#Partial_amount','#denom-btn-5']){
                ratios.push(await contrast(page,'.sale-entry-grid '+selector));
            }
            console.log('Tender contrast',preset,Math.min(...ratios),JSON.stringify(ratios));
            if(['dark','custom'].includes(preset)) await view('pay-'+preset);
            assert.ok(Math.min(...ratios)>=4.5,preset);
        }
        await page.evaluate(({dir,settings})=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(settings);
        },original);
        for(const width of [1366,768,390,320]){
            await page.setViewport({...size,width,height:800});
            await view('change-'+width);
            if(width===320){
                await page.$eval('#save_btn',el=>el.scrollIntoView({block:'center'}));
                await view('pay-320');
            }
        }
        await page.setViewport(size);
    }
    console.log('PASS short refused without write, exact and change');
};
