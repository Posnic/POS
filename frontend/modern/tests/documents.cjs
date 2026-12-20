'use strict';

const assert = require('node:assert/strict');

exports.classic = async ({page,db,capture,key,errors}) => {
    const visible = selector => page.waitForSelector(selector,{visible:true,timeout:8000});
    const fill = async (selector,value) => {
        await page.click(selector,{clickCount:3});
        await page.keyboard.type(value);
        await key('Tab');
    };
    const inspect = async (kind,step) => {
        const selector='#'+kind+'_view_body';
        await visible(selector+' .q-grand');
        await page.evaluate(async()=>{
            await document.fonts.ready;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            await Promise.allSettled(document.getAnimations().filter(a=>
                a.effect.getComputedTiming().endTime<1000 && a.playState==='running'
            ).map(a=>a.finished));
        });
        const metrics=await page.$eval(selector,el=>({
            width:el.clientWidth,scroll:el.scrollWidth,
            table:el.querySelector('.table-responsive').clientWidth,
            paper:el.querySelector('.table-responsive').scrollWidth,
            title:el.querySelector('.q-doc-title').textContent.trim(),
            total:el.querySelector('.q-grand').textContent.trim()
        }));
        console.log(step,metrics);
        await capture(step);
        assert.ok(metrics.width>0 && metrics.scroll<=metrics.width+1,'Clipped '+step);
        assert.ok(metrics.paper<=metrics.table+1,'Clipped items '+step);
        assert.match(metrics.total,/25[.]00/);
    };
    const inventory=()=>db.collection('items').find({}).sort({_id:1}).toArray();
    const initial=await inventory();
    try {
        await page.evaluate(() => { location.hash='/quotes/new'; });
        await visible('#qe_save');
        await fill('#qe_cust_name','Test Bakery');
        await page.click('#quotes_edit_card button[onclick*="edAddCustom"]');
        await fill('.qe-l-name','Cake decoration');
        await fill('.qe-l-qty','2');
        await fill('.qe-l-price','12.50');
        await capture('editor');
        await page.click('#qe_save');
        await visible('#quotes_view_card');
        const action = '#quotes_view_card [onclick*="invoices.fromQuote"]';
        await page.waitForSelector(action,{timeout:5000});
        const quote=await db.collection('quotes').findOne({});
        assert.equal(quote.total,25);
        assert.equal(quote.items[0].item_name,'Cake decoration');
        await inspect('quotes','quotation');
        await page.click('#quotes_view_card .btn-group:has([onclick*="invoices.fromQuote"]) .dropdown-toggle');
        await visible(action);
        await capture('saved');
        await page.click(action);
        await visible('#invoices_view_body .q-doc-title');
        await inspect('invoices','draft');
        await page.click('#invoices_rail_toggle');
        await page.waitForSelector('#invoices_list_card',{hidden:true});
        await inspect('invoices','expanded');
        await page.setViewport({width:390,height:844,hasTouch:true});
        await inspect('invoices','narrow');
        await page.setViewport({width:320,height:768,hasTouch:true});
        await inspect('invoices','phone');
        const toast=await page.$eval('.jq-toast-wrap',el=>{
            const box=el.getBoundingClientRect();
            return [box.left,box.right,innerWidth];
        });
        console.log('Toast bounds',toast);
        assert.ok(toast[0]>=0 && toast[1]<=toast[2]);
        await page.$eval('#invoices_view_body .q-grand',el=>el.scrollIntoView({block:'center'}));
        await capture('total');
        const invoice=await db.collection('invoices').findOne({});
        assert.equal(invoice.total,25);
        assert.equal(invoice.status,'draft');
        assert.equal(String(invoice.source_quote_id),String(quote._id));
        assert.equal(String((await db.collection('quotes').findOne({})).invoice_id),String(invoice._id));
        assert.equal(await db.collection('invoices').countDocuments(),1);
        const cancel='#invoices_view_card [onclick*="invoices.cancel"]';
        const more='#invoices_view_card .btn-group:has([onclick*="invoices.cancel"]) .dropdown-toggle';
        assert.equal(await page.$('#invoices_view_card [onclick*="invoices.remove"]'),null);
        async function openCancel(){
            await page.click(more);
            await visible(cancel);
            await page.click(cancel);
            await visible('#invoice-cancel');
            assert.ok(await page.$eval('#invoice-cancel',el=>el.scrollWidth<=el.clientWidth+1 &&
                el.querySelector('button')===document.activeElement && el.innerText.includes('linked')));
        }
        await openCancel();
        await capture('keep');
        const contrast=require('./contrast.cjs');
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...presets,'custom']){
            await page.evaluate(async preset=>{
                document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                    ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
            },preset);
            for(const selector of ['h4','p','label','input','button','button:last-child']){
                const ratio=await contrast(page,'#invoice-cancel '+selector);
                assert.ok(ratio>=4.5,preset+' '+selector+' '+ratio);
            }
            assert.ok(await page.$eval('#invoice-cancel',el=>el.scrollWidth<=el.clientWidth+1 &&
                [...el.querySelectorAll('input,button')].every(b=>b.getBoundingClientRect().height>=44)),preset);
            if(['dark','default','custom'].includes(preset))await capture('keep-'+preset);
        }
        console.log('PASS cancellation contrast, target height and width',presets.length,'themes plus custom RTL');
        await page.evaluate(()=>{document.documentElement.dir='ltr';PosnicPro.themeManager.applyTheme({preset:'default',overrides:{}});});
        await key('Escape');
        await page.waitForSelector('#invoice-cancel',{hidden:true});
        assert.equal((await db.collection('invoices').findOne({})).status,'draft');
        await openCancel();
        await page.type('#invoice-cancel-reason','Buyer withdrew');
        await capture('cancel');
        await page.click('#invoice-cancel button:last-child');
        await visible('#invoices_view_body [data-status="cancelled"]');
        await capture('cancelled');
        const after=await db.collection('invoices').findOne({_id:invoice._id});
        assert.equal(after.cancel_reason,'Buyer withdrew');
        assert.equal(after.status,'cancelled');
        assert.equal(String((await db.collection('quotes').findOne({})).invoice_id),String(invoice._id));
        console.log('PASS Escape kept linked draft, cancellation retained reason and quote reference');
        assert.deepEqual(await inventory(),initial);
        assert.equal(await db.collection('transaction').countDocuments(),0);
        assert.equal(await db.collection('sales').countDocuments(),0);
        console.log('PASS Classic quote to draft invoice',quote.quote_id,invoice.invoice_id,invoice.total);
        assert.deepEqual(errors,[]);
    } catch (e) {
        console.log(await page.evaluate(()=>[location.hash,document.body.innerText.slice(-450)]));
        await capture('failure');
        throw e;
    }
};

exports.modern = async ({page,db,capture,key,errors,mode}) => {
    const inventory=()=>db.collection('items').find({}).sort({_id:1}).toArray();
    const initial=await inventory();
    const button='#save-quotation', panel='#cart-quotation';
    const seen=[];
    page.on('request',request=>{
        if(new URL(request.url()).pathname==='/sales/modern/quotation'){
            seen.push(JSON.parse(request.postData()));
        }
    });
    try{
        await page.waitForSelector(button,{timeout:5000});
        await page.click('[aria-label^="Croissant "]');
        await page.click('[aria-label="Increase Croissant"]');
        const priced=()=>page.waitForSelector(button+':enabled',{timeout:5000});
        await priced();
        if(mode==='--quotation-touch'){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await page.tap('#open-cart');
            await page.$eval(button,b=>b.scrollIntoView({block:'center'}));
        }
        if(mode==='--quotation-discount'){
            await page.click('.discount input');
            await page.keyboard.type('5');
            await priced();
        }
        await capture('cart');
        if(mode==='--quotation-stale'){
            await db.collection('items').updateOne({name:'Croissant'},{$set:{selling_price:45}});
        }
        if(mode==='--quotation-touch')await page.tap(button);
        else{
            await page.focus(button);
            await key('Enter');
        }
        if(mode==='--quotation-stale'){
            await page.waitForFunction(()=>document.querySelector('#cart-quotation [role=alert]').textContent.length);
            assert.equal(await db.collection('quotes').countDocuments(),0);
            await capture('reprice');
            await key('Escape');
            await priced();
            await page.click(button);
        }
        if(['--quotation-retry','--quotation-reload'].includes(mode)){
            await page.waitForSelector(panel+' .primary:not([hidden]):enabled',{timeout:5000});
            await capture('interrupted');
            assert.equal(await db.collection('quotes').countDocuments(),1);
            if(mode==='--quotation-retry'){
                await key('Escape');
                await page.click(panel+' .primary');
            }else{
                if(!process.argv.includes('--electron'))page.once('dialog',d=>d.accept());
                await page.reload();
            }
        }
        await page.waitForFunction(()=>document.querySelector('#cart-quotation [role=status] bdi')?.textContent,{timeout:6000});
        await capture('saved');
        const quote=await db.collection('quotes').findOne({});
        assert.equal(await db.collection('quotes').countDocuments(),1);
        assert.equal(quote.total,mode==='--quotation-stale'?90:mode==='--quotation-discount'?75:80);
        if(mode==='--quotation-discount')assert.equal(quote.discount.computed,5);
        assert.ok(await page.$eval(panel,p=>p.scrollWidth<=p.clientWidth+1 && p.getBoundingClientRect().right<=innerWidth));
        assert.equal(quote.items[0].qty,2);
        assert.equal(quote.items[0].item_name,'Croissant');
        assert.equal(quote.status,'open');
        assert.equal(await page.$eval(panel+' bdi',el=>el.textContent),quote.quote_id);
        if(mode==='--quotation-touch'){
            const contrast=require('./contrast.cjs');
            const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
            for(const preset of [...presets,'custom']){
                await page.evaluate(async preset=>{
                    document.documentElement.dir=preset==='custom'?'rtl':'ltr';
                    PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                        ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                    await document.fonts.ready;
                },preset);
                for(const selector of ['h2','[role=status]','dt','dd','footer button'])
                    assert.ok(await contrast(page,panel+' '+selector)>=4.5,preset+' '+selector);
                assert.ok(await page.$eval(panel,p=>p.scrollWidth<=p.clientWidth+1 &&
                    p.querySelector('footer button').getBoundingClientRect().height>=44),preset);
                if(['dark','default','custom'].includes(preset))await capture('saved-'+preset);
            }
            console.log('PASS narrow quote preview contrast, width and target height',presets.length,'themes plus custom RTL');
        }
        if(mode.includes('retry')||mode.includes('reload')){
            assert.equal(seen.length,2);
            assert.equal(seen[0].key,seen[1].key);
            assert.equal(seen[1].checkOnly,mode.includes('reload'));
        }
        await key('Escape');
        await page.waitForSelector(button+':disabled');
        if(mode!=='--quotation-stale')assert.deepEqual(await inventory(),initial);
        for(const name of ['transaction','sales','invoices'])assert.equal(await db.collection(name).countDocuments(),0);
        assert.deepEqual(errors,[]);
        console.log('PASS Modern',mode,quote.quote_id,quote.total,'requests',seen.length);
    }catch(e){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-460)));
        await capture('failure');
        throw e;
    }
};
