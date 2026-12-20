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
