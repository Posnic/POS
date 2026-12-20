'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,db,capture,key,errors,desktop,limited}){
    const panel='#receipt-editor';
    const {press,visible,themes}=require('./document-browser.cjs')({page,key,capture,touch:desktop,panel});
    const read=async()=> (await db.collection('branches').findOne({})).receipt_designs;
    const wait=async text=>page.waitForFunction(text=>document.querySelector('#receipt-editor [role=status]').textContent.includes(text),{timeout:7000},text);
    const input=async value=>{
        await page.focus('#re-heading');
        await page.keyboard.down('Control');
        await key('a');
        await page.keyboard.up('Control');
        await page.keyboard.type(value);
    };
    try{
        if(desktop){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        await press('#find-receipt');
        await visible('#receipt-query');
        if(limited){
            assert.equal(await page.$('#edit-receipts'),null);
            for(const method of ['get','post']){
                const code=await page.evaluate(method=>new Promise(resolve=>PosnicPro[method]({
                    url:'sales/modern/receipt-design',data:method==='get'?{}:'{}',quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))),method);
                assert.equal(code,403);
            }
            await capture('restricted');
            console.log('PASS cashier with receipt access cannot see, read or save layouts');
            return;
        }
        await press('#edit-receipts');
        await visible('#re-refresh');
        await capture('unavailable');
        assert.equal(await page.$('#receipt-editor iframe'),null);
        await press('#re-refresh');
        await visible('#re-paper');
        assert.equal(await page.$eval('#re-paper',el=>el.value),'58');
        await capture('initial');
        for(const paper of ['58','80','112','a4','a5','letter']){
            await page.select('#re-paper',paper);
            const frame=await (await page.$('#receipt-editor iframe')).contentFrame();
            await frame.waitForSelector('[data-receipt-design="'+paper+'"]',{timeout:5000});
            assert.match(await frame.evaluate(()=>document.body.innerText),/Everyday notebook/);
            assert.ok(await page.$eval('#re-save',el=>el.disabled));
        }
        const wholeMedia=await require('./receipt-view.cjs')({page,press,capture,key,themes});
        await page.select('#re-paper','112');
        await press('#re-default');
        await press('#re-undo');
        assert.ok(await page.$eval('#re-save',el=>el.disabled));
        const reset=await require('./receipt-sample.cjs')({page,press,desktop,capture,themes,db,input,read,wait});
        await page.select('#re-paper','112');
        await press('#re-default');
        await page.select('#re-size','16');
        await input('Bread & butter');
        await key('Escape');
        await visible('#re-discard');
        await capture('discard');
        await key('Escape');
        assert.equal(await read(),undefined);
        await themes('edit',['h2','#re-size','#re-save','[role=status]']);
        await page.$eval('#re-save',button=>{button.click();button.click();});
        await wait('All designs saved');
        const saved=await reset(await read());
        assert.equal(saved.defaultFormat,'112');
        assert.equal(saved.layouts['112'].fontSize,16);
        assert.equal(saved.layouts['80'].fontSize,12);
        assert.equal(saved.customHeading,'Bread & butter');
        await capture('saved');
        await input('Unsent title');
        await db.collection('branches').updateOne({},{$set:{'receipt_designs.customHeading':'Other till'}});
        await press('#re-save');
        await wait('draft changed');
        await capture('conflict');
        assert.equal((await read()).customHeading,'Other till');
        assert.equal(await page.$eval('#re-heading',el=>el.value),'Unsent title');
        await press('#re-refresh');
        await press('#re-discard');
        await page.waitForFunction(()=>document.querySelector('#re-heading').value==='Other till');
        await capture('reloaded');
        await input('Morning market');
        await require('./receipt-advanced.cjs')({page,press,themes,capture});
        await require('./receipt-blocks.cjs')({page,press,themes,capture,key});
        const verifyMedia=await require('./receipt-media.cjs')({page,press,capture,key,desktop});
        await wholeMedia();
        const quote=await require('./receipt-quotes.cjs')({page,press,themes,capture});
        await press('#re-save');
        await wait('All designs saved');
        const policy=(await read()).quoteFooter;
        assert.equal(policy.source,'custom');
        assert.equal(policy.order,'random');
        assert.equal(policy.qrSizeMm,18);
        assert.deepEqual(policy.quotes,[quote.replace('<','&lt;').replace('>','&gt;')]);
        await press('#re-quotes summary');
        for(const source of ['thirukkural','none','custom']){
            await page.select('#rq-source',source);
            await press('#re-save');
            await wait('All designs saved');
            const persisted=(await read()).quoteFooter;
            assert.equal(persisted.source,source);
            assert.deepEqual(persisted.quotes,policy.quotes);
            assert.equal(persisted.showQr,true);
        }
        assert.equal(await page.$eval('#rq-list',el=>el.value),quote);
        await capture('quote-restored');
        await press('#re-quotes summary');
        const layouts=(await read()).layouts;
        for(const id of ['58','80','a4','a5','letter'])assert.deepEqual(layouts[id],saved.layouts[id]);
        const blocks=layouts['112'].blocks;
        const note=blocks.find(b=>b.text==='Welcome &lt;daily&gt; & thanks');
        assert.ok(note?.bold);
        assert.equal(note.fontSize,18);
        assert.equal(note.align,'center');
        assert.ok(blocks.indexOf(note)<blocks.findIndex(b=>b.type==='totals'));
        assert.equal(blocks.find(b=>b.type==='divider').lineStyle,'solid');
        assert.equal(blocks.find(b=>b.type==='divider').width,65);
        assert.ok(blocks.find(b=>b.type==='items').showRowNumbers);
        await press('#re-close');
        await key('Escape');
        if(desktop)await page.setViewport({width:1024,height:768,hasTouch:true});
        await visible('[aria-label^="Croissant "]');
        await press('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        await key('F9');
        await visible('#cash[open] #confirm');
        await press('#confirm');
        const trigger='#sale-cart > [role=status] button[aria-haspopup=dialog]';
        await visible(trigger);
        const sale=await db.collection('sales').findOne({});
        assert.equal(sale.receipt_quote?.source,'custom');
        await db.collection('branches').updateOne({},{$set:{'receipt_designs.quoteFooter.source':'none'}});
        await press(trigger);
        await visible('#saved-receipt iframe');
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="112"]');
        const content=await frame.evaluate(()=>document.body.innerText);
        await verifyMedia(blocks,frame);
        assert.equal(await frame.$eval('.rd-quote',el=>el.textContent),quote);
        assert.equal(await frame.$('bread'),null);
        await frame.$eval('.rd-quote',el=>el.scrollIntoView({block:'center'}));
        await capture('quote-sale');
        await frame.evaluate(()=>window.scrollTo(0,0));
        console.log('PASS custom quote survived disabling branch library and reprint, Tamil QR matched bundled pixels');
        assert.match(content,/Bakery & Cafe/);
        assert.match(content,/Market & Co/);
        assert.doesNotMatch(content,/47[.]25|Everyday notebook/);
        assert.equal(blocks.find(b=>b.type==='transaction').timeFormat,'none');
        assert.equal(blocks.find(b=>b.type==='totals').taxDisplay,'total');
        console.log('PASS store, footer, date, tax display and sample isolation');
        assert.match(content,/Morning market/);
        assert.ok(content.includes('Welcome <daily> & thanks'),content);
        assert.equal(await frame.$('daily'),null);
        console.log('PASS block edits, literal text, unrelated formats preserved and required order protected');
        assert.match(content,/40[.]00/);
        assert.equal(await frame.$eval('.rd-document',el=>getComputedStyle(el).fontSize),'16px');
        await capture('sale');
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.deepEqual(errors,[]);
        console.log('PASS Modern edit six previews, undo, discard protection, save, conflict recovery and one saved sale 112 mm at 16 px');
    }catch(error){
        await capture('error');
        throw error;
    }
};
