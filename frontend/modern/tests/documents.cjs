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
        assert.match(metrics.total,/47[.]00/);
    };
    const inventory=()=>db.collection('items').find({}).sort({_id:1}).toArray();
    const initial=await inventory();
    const tax=require('./quotation-tax.cjs');
    await tax.seed(db);
    try {
        await page.evaluate(() => { location.hash='/quotes/new'; });
        await visible('#qe_save');
        await fill('#qe_cust_name','Test Bakery');
        await page.click('#quotes_edit_card button[onclick*="edAddCustom"]');
        await fill('.qe-l-name','Cake decoration');
        await fill('.qe-l-qty','2');
        await fill('.qe-l-price','12.50');
        await page.waitForSelector('.qe-l-taxsel option[value="10"]',{timeout:6000});
        const first='#qe_lines tr:first-child .qe-l-taxsel';
        assert.deepEqual(await page.$eval(first,el=>Array.from(el.options,o=>o.value)),['','10']);
        await page.select(first,'10');
        await page.click('#quotes_edit_card button[onclick*="edAddCustom"]');
        const last='#qe_lines tr:last-child ';
        await fill(last+'.qe-l-name','Setup');
        await fill(last+'.qe-l-price','20');
        await page.select(last+'.qe-l-taxsel','10');
        await page.click(last+'.qe-l-taxflip');
        await capture('editor');
        await page.click('#qe_save');
        await visible('#quotes_view_card');
        const action = '#quotes_view_card [onclick*="invoices.fromQuote"]';
        await page.waitForSelector(action,{timeout:5000});
        const quote=await db.collection('quotes').findOne({});
        tax.check(quote,'Classic quotation');
        assert.equal(quote.items[0].item_name,'Cake decoration');
        await inspect('quotes','quotation');
        const footer={layout:['billto','items','charges','notes','custom','payment','terms'],
            custom_blocks:[{title:'Delivery',text:'Collect by noon'}]};
        await db.collection('quotes').updateOne({_id:quote._id},{$set:footer});
        await tax.changeRate(db);
        await page.evaluate(id=>{location.hash='/quotes/'+id+'/edit';},String(quote._id));
        await visible('#qe_save');
        await page.waitForSelector('.qe-l-taxsel option[value="12"]',{timeout:6000});
        for(const choice of await page.$$eval('#qe_lines .qe-l-taxsel',list=>list.map(el=>({
            text:el.selectedOptions[0].textContent,disabled:el.selectedOptions[0].disabled,
            values:Array.from(el.options,o=>o.value),
        })))){
            assert.equal(choice.text,'Local tax 10%');
            assert.equal(choice.disabled,true);
            assert.deepEqual(choice.values,['','saved','12']);
        }
        await capture('historical-tax');
        assert.deepEqual(await db.collection('quotes').findOne({}),{...quote,...footer});
        await page.click('#qe_save');
        await visible('#quotes_view_body .q-grand');
        const reopened=await db.collection('quotes').findOne({});
        tax.check(reopened,'Classic quotation after edit');
        assert.deepEqual(reopened.layout,footer.layout);
        assert.deepEqual(reopened.custom_blocks,footer.custom_blocks);
        console.log('PASS Classic full quotation edit retains custom sections and order');
        console.log('PASS Classic saved 10% stays selected with active 12% after reopening');

        await page.emulateTimezone('America/Los_Angeles');
        const quoteField=name=>'#quotes_view_body .q-edit[data-f="'+name+'"]';
        const typeQuote=async(name,value)=>page.$eval(quoteField(name),(el,v)=>{
            el.textContent=v;el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
        const update=async()=>{
            const pending=page.waitForResponse(r=>r.request().method()==='PUT' && r.url().includes('/quotes/'+quote._id));
            await page.click('#q_save_edits');
            return await pending;
        };
        await typeQuote('valid_until','31/02/2028');
        await page.click('#q_save_edits');
        assert.equal(await page.evaluate(()=>document.activeElement.dataset.f),'valid_until');
        await typeQuote('valid_until','29/02/2028');
        await typeQuote('terms','Pay on collection');
        await typeQuote('customer_email','orders@example.test');
        await typeQuote('customer_phone','+91 90000 00000');
        await typeQuote('customer_address','Market Street, Chennai');
        await typeQuote('customer_gstin','TEST-42');
        await typeQuote('payment_method','Bank transfer');
        await typeQuote('bank_details','Test Bank · reference QUO');
        assert.equal((await update()).status(),200);
        await page.waitForFunction(()=>PosnicPro.quotes._current.terms==='Pay on collection');
        assert.equal(await page.$eval(quoteField('valid_until'),el=>el.textContent),'29/2/2028');
        const saved=await db.collection('quotes').findOne({});
        assert.equal(saved.valid_until.toISOString(),'2028-02-29T00:00:00.000Z');
        assert.deepEqual(saved.items,quote.items);
        await capture('details-saved');
        await typeQuote('terms','Overwritten');
        await db.collection('quotes').updateOne({},{$set:{updated_date:new Date(+saved.updated_date+1),terms:'Other till'}});
        assert.equal((await update()).status(),409);
        assert.equal((await db.collection('quotes').findOne({})).terms,'Other till');
        await capture('details-conflict');
        const decide=async()=>{
            const toggle='#quotes_view_card .btn-group:has([onclick*="invoices.fromQuote"]) .dropdown-toggle';
            const accept='#quotes_view_card [onclick*="setStatus"][onclick*="accept"]';
            await page.click(toggle);
            await visible(accept);
            const reply=page.waitForResponse(r=>r.url().includes('/quotes/'+quote._id+'/transition'));
            await page.click(accept);
            return (await reply).status();
        };
        assert.equal(await decide(),400);
        assert.equal((await db.collection('quotes').findOne({})).status,'open');
        await page.reload();
        await visible('#quotes_view_card');
        await page.waitForSelector(action,{timeout:5000});
        assert.equal(await decide(),200);
        await page.waitForFunction(()=>PosnicPro.quotes._current.status==='accepted',{timeout:6000});
        await visible('#quotes_view_card .q-status');
        await capture('accepted');
        assert.equal((await db.collection('quotes').findOne({})).terms,'Other till');
        console.log('PASS Classic stale acceptance refused and reviewed quote accepted');
        console.log('PASS Classic invalid date refused, leap day and terms saved, stale change refused');
        await page.click('#quotes_view_card .btn-group:has([onclick*="invoices.fromQuote"]) .dropdown-toggle');
        await visible(action);
        await capture('saved');
        await page.click(action);
        await visible('#invoices_view_body .q-doc-title');
        const converted=await db.collection('invoices').findOne({});
        assert.equal(converted.customer_email,'orders@example.test');
        assert.equal(converted.customer_phone,'+91 90000 00000');
        assert.equal(converted.customer_address,'Market Street, Chennai');
        assert.equal(converted.customer_gstin,'TEST-42');
        assert.equal(converted.payment_method,'Bank transfer');
        assert.equal(converted.bank_details,'Test Bank · reference QUO');
        console.log('PASS Classic quote contact and payment instructions carried to invoice');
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
        tax.check(invoice,'Classic invoice');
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
        const substitute={...quote,_id:new quote._id.constructor(),customer_name:'Second quote'};
        await db.collection('quotes').insertOne(substitute);
        const remove='#quotes_view_card [onclick*="quotes.remove"]';
        const openDelete=async()=>{
            await visible('#quotes_view_card .btn-group:has([onclick*="quotes.remove"]) .dropdown-toggle');
            await page.click('#quotes_view_card .btn-group:has([onclick*="quotes.remove"]) .dropdown-toggle');
            await visible(remove);
        };
        await page.evaluate(id=>{location.hash='/quotes/'+id;},String(substitute._id));
        await openDelete();
        await capture('delete-menu');
        // Keep native desktop prompts out of automated runs. Capture the actual text.
        await page.evaluate(()=>{window.confirm=message=>{window.reviewText=message;return !!window.approveDelete;};});
        await page.click(remove);
        assert.match(await page.evaluate(()=>window.reviewText),/permanently/);
        assert.deepEqual(await db.collection('quotes').findOne({_id:substitute._id}),substitute);
        const confirmDeletion=async()=>{
            await openDelete();
            await page.evaluate(()=>{window.approveDelete=true;window.confirm=()=>true;});
            const reply=page.waitForResponse(r=>r.request().method()==='DELETE' &&
                r.url().includes('/quotes/'+substitute._id+'?revision='),{timeout:7000});
            await page.click(remove);
            return (await reply).status();
        };
        await db.collection('quotes').updateOne({_id:substitute._id},{$set:{notes:'Reviewed again'}});
        assert.equal(await confirmDeletion(),409);
        assert.equal((await db.collection('quotes').findOne({_id:substitute._id})).notes,'Reviewed again');
        await page.reload();
        assert.equal(await confirmDeletion(),200);
        assert.equal(await db.collection('quotes').findOne({_id:substitute._id}),null);
        assert.equal(String((await db.collection('quotes').findOne({_id:quote._id})).invoice_id),String(invoice._id));
        assert.deepEqual(await inventory(),initial);
        console.log('PASS Classic delete confirmation simulated, stale refusal, same-number linked quote retained');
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
            // A focused quantity control intentionally keeps the cart open on resize.
            await page.focus('.search input');
            await page.setViewport({width:320,height:768,hasTouch:true});
            await page.waitForSelector('#open-cart',{visible:true});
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
        else if(mode==='--quotation'){
            await page.keyboard.down('Alt');
            await key('s');
            await page.keyboard.up('Alt');
        }else{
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

// Interrupt only the status mirror in this disposable API process. The sale,
// stock reservations and customer ledger all use the real checkout engine.
exports.issue=async ({page,db,capture,errors,interrupted})=>{
    const Repository=require('../../../api/src/repositories/invoice.repository');
    const repo=new Repository();
    await page.emulateTimezone('America/Los_Angeles');
    const item=await db.collection('items').findOne({name:'Croissant'});
    const customer=await db.collection('customers').findOne({});
    const ctx={branchId:item.branch_id,licenseId:item.license,userName:'bakery'};
    const draft=await repo.upsertInvoice({due_date:'2028-02-29',
        customer_id:customer._id,customer_name:customer.name,
        items:[{item_id:item._id,item_name:item.name,qty:2,unit_price:40}],total:80,
    },'',ctx);
    assert.equal(draft.status,true,draft.message);
    const id=draft.data.id;
    const visible=selector=>page.waitForSelector(selector,{visible:true,timeout:10000});
    const mirror=Repository.prototype.applySaleSnapshot;
    const lookup=()=>db.collection('invoices').findOne({});
    let skipped=0;
    try{
        await page.evaluate(id=>{ location.hash='/invoices/'+id; },id);
        const issue='#invoices_view_card [onclick*="invoices.issue()"]';
        await visible(issue);
        const dateField='#invoices_view_body [data-f="due_date"]';
        assert.match(await page.$eval(dateField,el=>el.innerText),/29.0?2.2028/);
        const edit=async date=>{
            await page.$eval(dateField,(el,date)=>{
                el.textContent=date;
                el.dispatchEvent(new Event('input',{bubbles:true}));
            },date);
            await visible('#inv_save_edits');
            const response=page.waitForResponse(r=>r.request().method()==='PUT' && r.url().includes('/invoices/'+id));
            await page.click('#inv_save_edits');
            return (await response).json();
        };
        assert.equal((await edit('12/03/2028')).type,'success');
        await page.waitForFunction(()=>window.jQuery.active===0);
        assert.equal((await lookup()).due_date.toISOString(),'2028-03-12T00:00:00.000Z');
        await db.collection('invoices').updateOne({},{$set:{updated_date:new Date(),reference:'Other register'}});
        assert.equal((await edit('13/03/2028')).type,'error');
        assert.equal((await lookup()).reference,'Other register');
        assert.equal((await lookup()).due_date.toISOString(),'2028-03-12T00:00:00.000Z');
        await capture('conflict');
        await page.reload();
        await visible(issue);
        await capture('before');
        console.log('PASS Classic calendar day and stale edit protection');
        await db.collection('customers').updateOne({_id:customer._id},{$set:{creditLimit:60}});
        page.once('dialog',dialog=>dialog.accept());
        const blocked=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/'+id+'/issue'));
        await page.click(issue);
        const declined=await (await blocked).json();
        assert.match(declined.message,/Credit limit exceeded/i);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal((await lookup()).issue_pending,undefined);
        assert.equal((await db.collection('items').findOne({_id:item._id})).available_quantity,item.available_quantity);
        await page.waitForFunction(()=>window.jQuery.active===0);
        await capture('credit');
        await db.collection('customers').updateOne({_id:customer._id},{$set:{creditLimit:100}});
        console.log('PASS invoice credit cap refused 80 against 60 before stock, cleared pending marker');
        Repository.prototype.applySaleSnapshot=async()=>{skipped++;return {status:false,message:'Simulated outage'};};
        page.once('dialog',dialog=>dialog.accept());
        const posted=()=>page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/'+id+'/issue'),{timeout:12000});
        const response=posted();
        await page.click(issue);
        const r=await response;
        const first=await r.json();
        assert.equal(first.type,'success',first.message);
        assert.equal(first.data.mirrored,false);
        await visible('#invoice-check');
        assert.ok(skipped>0);
        assert.equal(await page.$(issue),null);
        assert.equal(await page.$('#invoices_view_card [onclick*="invoices.cancel"]'),null);
        const pending=await lookup();
        const sales=db.collection('sales');
        const sale=await sales.findOne({});
        assert.equal(String(pending.issue_pending),String(sale._id));
        assert.equal(String(sale.source_invoice_id),id);
        assert.equal(sale.sales_total,80);
        await capture('pending');
        Repository.prototype.applySaleSnapshot=mirror;
        await page.setViewport({width:320,height:768,hasTouch:true});
        await page.reload();
        await visible('#invoice-check');
        await page.waitForFunction(()=>window.jQuery?.isReady && window.jQuery.active===0);
        await page.$eval('#invoice-check',el=>el.scrollIntoView({block:'center'}));
        const contrast=require('./contrast.cjs');
        assert.ok(await contrast(page,'#invoice-check')>=4.5);
        await capture('check');
        const fits=await page.$eval('#invoices_list_card .table-responsive',el=>[el.clientWidth,el.scrollWidth]);
        console.log('Invoice list width',fits);
        assert.ok(fits[1]<=fits[0]+1);
        const checkAmount=async()=>assert.ok(await page.$eval('#invoices_list_card .invoices-row td.text-right',el=>{
            const range=document.createRange();
            range.selectNodeContents(el);
            return el.innerText.includes('80.00') && range.getClientRects().length===1 &&
                el.closest('table').getBoundingClientRect().right<=innerWidth;
        }),'Keep the total together at 320px');
        await checkAmount();
        const answer=posted();
        await page.focus('#invoice-check');
        await page.keyboard.press('Enter');
        const recovered=await (await answer).json();
        assert.equal(recovered.type,'success',recovered.message);
        assert.equal(recovered.data.already,true);
        await page.waitForSelector('#invoice-check',{hidden:true,timeout:7000});
        const saved=await lookup();
        assert.equal(saved.status,'unpaid');
        assert.equal(saved.balance,80);
        assert.equal(saved.issue_pending,undefined);
        assert.equal(String(saved.sale_id),String(sale._id));
        assert.equal(await sales.countDocuments(),1);
        const stock=await db.collection('items').findOne({_id:item._id});
        assert.equal(stock.available_quantity,item.available_quantity-2);
        // The unpaid sale carries the debt. The first payment creates its
        // transaction pair, so issue and recovery must not write any tender.
        assert.equal(sale.payment_pending,80);
        assert.equal(sale.payment_status,'Unpaid');
        assert.equal(await db.collection('transaction').countDocuments(),0);
        const pay='#invoices_view_card [onclick*="invoices.payOpen"]';
        await visible(pay);
        await checkAmount();
        await capture('recovered');
        await page.focus(pay);
        await page.keyboard.press('Enter');
        await visible('#ie_pay_amount');
        const enterAmount=async value=>{
            await page.focus('#ie_pay_amount');
            await page.keyboard.down('Control');
            await page.keyboard.press('a');
            await page.keyboard.up('Control');
            await page.keyboard.type(value);
            assert.equal(await page.$eval('#ie_pay_amount',el=>el.value),value);
        };
        let payments=0;
        page.on('request',r=>{if(new URL(r.url()).pathname.endsWith('/'+id+'/payment'))payments++;});
        await enterAmount('80.0030');
        await page.click('#ie_pay_confirm');
        await visible('#ie_pay_error:not(:empty)');
        await capture('invalid');
        for(const selector of ['#ie_pay_amount','#ie_pay_confirm','#ie_pay_cancel','#ie_pay_error']){
            assert.ok(await contrast(page,selector)>=4.5,selector);
        }
        assert.equal(payments,0);
        assert.equal(await db.collection('transaction').countDocuments(),0);
        await enterAmount('30');
        assert.equal(await page.$eval('#ie_pay_error',el=>el.innerText),'');
        await capture('payment');
        const sent=()=>page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/'+id+'/payment'),{timeout:12000});
        const receipt=sent();
        const record=Repository.prototype.recordPayment;
        let reply;
        try{
            if(interrupted)Repository.prototype.recordPayment=async()=>({status:false,message:'Simulated note outage'});
            await page.click('#ie_pay_confirm');
            reply=await receipt;
        }finally{
            Repository.prototype.recordPayment=record;
        }
        if(interrupted){
            assert.equal(reply.status(),503);
            const original=JSON.parse(reply.request().postData());
            assert.ok(original.request_id);
            assert.equal((await lookup()).pending_receipt.request_id,original.request_id);
            await visible('#invoice-check-payment');
            await page.reload();
            await visible('#invoice-check-payment');
            await page.waitForFunction(()=>window.jQuery?.isReady && window.jQuery.active===0);
            assert.equal(await page.$(pay),null);
            assert.equal(await db.collection('transaction').countDocuments(),2);
            assert.equal(payments,1);
            await page.focus('#invoice-check-payment');
            await capture('pending-payment');
            const checked=sent();
            await page.keyboard.press('Enter');
            reply=await checked;
            assert.deepEqual(JSON.parse(reply.request().postData()),{checkOnly:true,request_id:original.request_id});
            await page.waitForSelector('#invoice-check-payment',{hidden:true,timeout:7000});
            console.log('PASS payment confirmation resumed by keyboard after reload without entering tender again');
        }
        const payment=await reply.json();
        assert.equal(payment.type,'success',payment.message);
        assert.equal(payments,interrupted?2:1);
        const partial=await lookup();
        assert.equal(partial.pending_receipt,undefined);
        assert.equal(partial.payments.length,1);
        assert.equal(partial.status,'partial');
        assert.equal(partial.paid_amount,30);
        assert.equal(partial.balance,50);
        const ledger=await db.collection('transaction').find({}).toArray();
        assert.equal(ledger.length,2);
        assert.equal(ledger.find(l=>l.type==='in').amount,30);
        const debt=ledger.find(l=>l.type==='out');
        assert.equal(debt.amount,30);
        assert.equal(debt.pending,50);
        assert.equal(String(debt.sale_id),String(sale._id));
        assert.equal(await sales.countDocuments(),1);
        assert.equal((await sales.findOne({})).payment_pending,50);
        assert.equal((await db.collection('items').findOne({_id:item._id})).available_quantity,stock.available_quantity);
        await visible('#invoices_view_body [data-status="partial"]');
        await page.$eval('#invoices_view_body .q-grand:last-child',el=>el.scrollIntoView({block:'center'}));
        await capture('balance');
        const copy=await page.evaluate(()=>new Promise(resolve=>PosnicPro.invoices._withDoc(doc=>resolve(doc.output()))));
        for(const value of ['80.00','30.00','50.00'])assert.ok(copy.includes(value),value);
        assert.equal(copy.slice(0,5),'%PDF-');
        const regional=await page.evaluate(async()=>{
            const invoices=PosnicPro.invoices,original=invoices._current;
            try{
                invoices._current={...original,customer_name:'மலர் கடை',customer_address:'سوق النور'};
                return await new Promise(resolve=>invoices._withDoc(doc=>resolve({
                    lines:doc.documentPageText.flat(),unicode:doc.output().includes('/ActualText')
                })));
            }finally{invoices._current=original;}
        });
        assert.ok(regional.unicode && regional.lines.includes('மலர் கடை') && regional.lines.includes('سوق النور'));
        const drafts=await page.evaluate(()=>{
            const invoices=PosnicPro.invoices,original=invoices._current,share=invoices.shareLink,open=window.open;
            const texts=[];
            try{
                window.open=url=>texts.push(new URL(url).searchParams.get('text'));
                invoices.shareLink=done=>done(null);
                invoices.whatsappInvoice();
                invoices._current={...original,status:'cancelled',sale_id:null,cancel_reason:'private reason'};
                invoices.whatsappInvoice();
                invoices._current={...original,payment_check:{amount:10}};
                invoices.whatsappInvoice();
                return texts;
            }finally{invoices._current=original;invoices.shareLink=share;window.open=open;}
        });
        assert.equal(drafts.length,2);
        assert.match(drafts[0],/Balance due.*50\.00/);
        assert.match(drafts[1],/Cancelled/i);
        assert.doesNotMatch(drafts[1],/balance|due|private reason|80\.00/i);
        const invoiceBefore=await lookup();
        const saleBefore=await db.collection('sales').findOne({_id:invoiceBefore.sale_id});
        const ledgerCount=await db.collection('transaction').countDocuments();
        await db.collection('invoices').updateOne({_id:invoiceBefore._id},{$set:{status:'unpaid',paid_amount:0,balance:80}});
        const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/'+id+'/transition'),{timeout:10000});
        await page.evaluate(()=>PosnicPro.invoices.sync());
        assert.equal((await refreshed).status(),200);
        await page.waitForFunction(previous=>PosnicPro.invoices._current.updated_date!==previous &&
            PosnicPro.invoices._current.balance===50,{timeout:9000},invoiceBefore.updated_date.toISOString());
        assert.deepEqual(await db.collection('sales').findOne({_id:invoiceBefore.sale_id}),saleBefore);
        assert.equal(await db.collection('transaction').countDocuments(),ledgerCount);
        await capture('refreshed');
        console.log('PASS Classic refresh after sale settlement restored balance 50, sale and ledger unchanged');
        const files=require('./invoice-link.cjs').intercept();
        try{
            await page.evaluate(()=>{
                window.linkCopies=[];
                window.whatsAppDrafts=[];
                window.open=url=>window.whatsAppDrafts.push(new URL(url).searchParams.get('text'));
                Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
                    async writeText(url){window.linkCopies.push(url);}
                }});
                PosnicPro.invoices.shareLink();
            });
            await page.waitForFunction(()=>window.linkCopies.length===1,{timeout:9000});
            const shared=await lookup();
            assert.equal(shared.share.rev,1);
            assert.equal(shared.balance,50);
            assert.deepEqual(await page.evaluate(()=>window.linkCopies),[shared.share.url]);
            assert.equal(files.uploads.length,1);
            assert.ok(files.uploads[0].body.toString('latin1').includes('50.00'));
            await capture('link');
            files.off=true;
            await page.evaluate(()=>PosnicPro.invoices.whatsappInvoice());
            await page.waitForFunction(()=>window.whatsAppDrafts.length===1,{timeout:9000});
            const draft=await page.evaluate(()=>window.whatsAppDrafts[0]);
            assert.match(draft,/Croissant/);
            assert.doesNotMatch(draft,/https:/);
            assert.equal(files.uploads.length,1);
            assert.deepEqual((await lookup()).share,shared.share);
            console.log('PASS Classic exact link copy, unconfigured storage WhatsApp text fallback, no additional upload');
        }finally{files.restore();}
        const transport=require('../../../api/src/utils/email');
        const originalTransport=transport.resolveShopTransport;
        const jobs=[];
        try{
            transport.resolveShopTransport=branch=>{
                assert.equal(branch.branch_name,'Test Bakery');
                return {from:'test@example.test',transporter:{async sendMail(mail){
                    jobs.push(mail);
                    return {accepted:[mail.to],messageId:'synthetic'};
                }}};
            };
            await page.evaluate(()=>{
                const link=document.querySelector('a[onclick*="invoices.emailInvoice"]');
                if(!link)throw Error('Classic email action unavailable');
                link.click();
            });
            await visible('#report_email_to');
            await page.$eval('#report_email_to',el=>{el.value='classic@example.test';});
            await capture('email');
            const sentMail=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/reports/email'),{timeout:10000});
            await page.click('#report_email_send');
            const reply=await sentMail;
            assert.equal(reply.status(),200);
            assert.equal(jobs.length,1);
            assert.equal(jobs[0].to,'classic@example.test');
            assert.ok(jobs[0].attachments[0].content.toString('latin1').includes('50.00'));
            console.log('PASS Classic invoice email provider accepted one attachment');
        }finally{transport.resolveShopTransport=originalTransport;}
        console.log('PASS Classic simulated WhatsApp partial, cancelled and pending');
        console.log('PASS Classic regional invoice name and address');
        await page.waitForSelector('#report_email_to',{hidden:true,timeout:6000});
        const extra=await repo.upsertInvoice({customer_id:customer._id,customer_name:customer.name,
            items:[{item_id:item._id,item_name:item.name,qty:1,unit_price:40}],total:40},'',ctx);
        assert.ok(extra.status,extra.message);
        await page.evaluate(id=>{location.hash='/invoices/'+id;},extra.data.id);
        await page.waitForFunction(id=>PosnicPro.invoices._current?._id===id,{timeout:7000},extra.data.id);
        await visible(issue);
        const remove=async accept=>{
            const action='#invoices_view_card a[onclick*="invoices.remove"]';
            const more=await page.evaluateHandle(selector=>document.querySelector(selector)
                .closest('.dropdown-menu').previousElementSibling,action);
            await more.evaluate(el=>el.scrollIntoView({block:'center'}));
            await more.asElement().click();
            await visible(action);
            if(!accept)await capture('delete-menu');
            let prompted='';
            page.once('dialog',dialog=>{
                prompted=dialog.message();
                return accept?dialog.accept():dialog.dismiss();
            });
            await page.click(action);
            assert.ok(prompted.includes(extra.data.invoice_id) && prompted.includes('permanently'),prompted);
        };
        await remove(false);
        assert.equal(await db.collection('invoices').countDocuments(),2);
        const deleted=page.waitForResponse(r=>r.request().method()==='DELETE' && r.url().includes('/invoices/'+extra.data.id));
        await remove(true);
        assert.equal((await (await deleted).json()).type,'success');
        assert.equal(await db.collection('invoices').countDocuments(),1);
        assert.equal(String((await lookup())._id),id);
        console.log('PASS Classic dismiss and delete only the reviewed standalone draft');
        console.log('PASS Classic invoice PDF total 80 paid 30 balance 50');
        assert.deepEqual(errors,[]);
        console.log('PASS interrupted invoice issue recovered after reload, one sale, two stock units, 80 unpaid then 30 received and 50 outstanding',skipped);
    }catch(e){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-350)));
        await capture('failure');
        throw e;
    }finally{
        Repository.prototype.applySaleSnapshot=mirror;
    }
};
