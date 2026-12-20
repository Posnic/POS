'use strict';

const assert=require('node:assert/strict');

exports.exercise=async ({page,db,capture,key,errors,invoice,limited,touch})=>{
    const quotes=db.collection('quotes');
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const docs=Array.from({length:26},(_,i)=>({
        branch_id,license,quote_id:i<2?'QUO-000008':'QUO-'+String(i+100).padStart(6,'0'),
        created_date:new Date(Date.UTC(2026,1,1+i,9)),valid_until:new Date(Date.UTC(2026,2,1+i)),
        status:i===0?'accepted':'open',customer_name:i===0?'Maple House':i===1?'Willow Cafe':'Bakery '+i,
        items:[{item_name:i===0?'Hazelnut tart':'Croissant',qty:2,unit_price:20+i,line_total:40+i*2}],
        subtotal:40+i*2,total:40+i*2,bank_details:'Private fixture',customer_phone:'Private fixture'
    }));
    await quotes.insertMany(docs);
    const foreign={...docs[0],_id:new branch_id.constructor(),branch_id:new branch_id.constructor()};
    await quotes.insertOne(foreign);
    const sample={...docs[0],_id:new branch_id.constructor(),quote_id:'QUO-DEMO-008'};
    await quotes.insertOne(sample);
    const before=await quotes.find({}).sort({_id:1}).toArray();
    const panel='#quote-browser',input='#quote-query',row=panel+' .qb-rows button';
    const {visible,press,search,rows,evaluateBounds,themes}=require('./document-browser.cjs')({
        page,key,touch,capture,panel,input,row
    });
    try{
        await visible('#saved-quotes');
        await page.click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        if(touch){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
        const active=await cart();
        await press('#saved-quotes');
        if(!touch && !limited && !invoice){
            await visible('#quote-retry');
            await capture('retry');
            await press('#quote-retry');
            await rows(12);
            assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),String(docs[25]._id));
            await key('ArrowUp');
        }
        await rows(12);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-query');
        await evaluateBounds();
        await capture('list');
        if(touch)await themes('list',['h2','summary','label span','input','.qb-rows small','.qb-rows strong']);
        const check=body=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
            url:'sales/modern/quotations',data:JSON.stringify(body),quietStatuses:[404,403]
        },data=>resolve({data}),xhr=>resolve({status:xhr.status}))),body);
        assert.equal((await check({id:String(foreign._id)})).status,404);
        assert.equal((await check({id:String(sample._id)})).status,404);
        assert.equal((await check({search:'QUO-DEMO'})).data.rows.length,0);
        if(limited){
            assert.equal(await page.$eval('#quote-browser label span',el=>el.textContent),'Quote number');
            assert.equal((await check({search:'Maple'})).data.rows.length,0);
            const read=await check({id:String(docs[0]._id)});
            assert.equal(read.data.number,'QUO-000008');
            const open=await check({id:String(docs[1]._id)});
            assert.ok(!Object.hasOwn(open.data,'quoteDetails'));
            for(const section of ['contact','instructions','lines']){
                const result=await check({id:String(docs[1]._id),section,reviewedAt:null});
                assert.equal(result.status,403);
            }
            const status=await page.evaluate(id=>new Promise(resolve=>PosnicPro.post({
                url:'sales/modern/quotation-edit',data:JSON.stringify({id,reviewedAt:null,details:{terms:'blocked'}}),
                quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))),String(docs[1]._id));
            assert.equal(status,403);
            assert.deepEqual(await quotes.find({}).sort({_id:1}).toArray(),before);
            assert.ok(!Object.hasOwn(read.data,'buyer'));
            assert.doesNotMatch(JSON.stringify(read),/Maple House|Private fixture/);
            await search('QUO-000008');
            await rows(2);
            await press(row);
            await visible(panel+' .qb-detail dl');
            assert.doesNotMatch(await page.$eval(panel,el=>el.innerText),/Maple House|Willow Cafe|Private fixture/);
            await capture('limited');
            await press(panel+' .qb-head button:last-child');
            assert.equal(await cart(),active);
            await press('[aria-label="Decrease Croissant"]');
            console.log('PASS restricted cashier sees quotation totals without buyer name, address or buyer search');
            return;
        }
        await key('F1');
        await visible(panel+' .sale-keytip');
        await capture('keys');
        await key('F1');
        await key('ArrowDown');
        assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),String(docs[25]._id));
        await key('ArrowUp');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-query');
        await press(panel+' footer button:last-child');
        await page.waitForFunction(()=>document.querySelector('#quote-browser footer span').textContent.startsWith('2 /'));
        await press(panel+' footer button:last-child');
        await rows(2);
        await capture('last');
        await search('Maple');
        await rows(1);
        await capture('buyer');
        await search('#QUO-000008');
        await rows(2);
        await capture('duplicates');
        const chosen=row+'[data-id="'+docs[0]._id+'"]';
        await page.focus(chosen);
        if(touch)await press(chosen);
        else await key('Enter');
        await visible(panel+' .qb-detail dl');
        assert.equal(await page.$eval(panel+' footer',el=>el.offsetHeight),0);
        const text=await page.$eval(panel,el=>el.innerText);
        assert.match(text,/Maple House/);
        assert.match(text,/Hazelnut tart/);
        assert.doesNotMatch(text,/Private fixture|Willow Cafe/);
        await evaluateBounds();
        await capture('detail');
        assert.equal(await page.$('#edit-quote-details'),null);
        if(invoice){
            const action='#quote-invoice:enabled';
            await visible(action);
            await page.focus(action);
            await evaluateBounds();
            await capture('review');
            const id=docs[0]._id;
            await quotes.updateOne({_id:id},{$set:{'items.0.unit_price':22,'items.0.line_total':44,total:44,subtotal:44}});
            await key('Enter');
            await visible('#quote-retry');
            await capture('stale');
            const drafts=db.collection('invoices');
            assert.equal(await drafts.countDocuments(),0);
            await press('#quote-retry');
            await visible(action);
            assert.match(await page.$eval(panel+' dl',el=>el.innerText),/44/);
            await press(action);
            if(touch){
                await visible('#quote-retry');
                await capture('uncertain');
                await press('#quote-retry');
            }
            await page.waitForFunction(()=>document.querySelector('#quote-browser').innerText.includes('Linked invoice'),{timeout:6000});
            await evaluateBounds();
            await capture('linked');
            const draft=await drafts.findOne({source_quote_id:id});
            assert.equal(draft.total,44);
            assert.equal(draft.status,'draft');
            assert.equal(String((await quotes.findOne({_id:id})).invoice_id),String(draft._id));
            const linked='#linked-invoice';
            const review=async step=>{
                await press(linked);
                await page.waitForFunction(ref=>document.querySelector('#quotes-heading').textContent===ref,
                    {timeout:6000},draft.invoice_id);
                await evaluateBounds();
                await capture(step);
                const text=await page.$eval(panel,el=>el.innerText);
                assert.doesNotMatch(text,/Private fixture/);
                return text;
            };
            const backToQuote=async()=>{
                await key('Escape');
                await visible(linked);
                await page.waitForFunction(()=>document.activeElement.id==='linked-invoice',{timeout:4000});
            };
            assert.match(await review('draft'),/Draft \(proforma\)/);
            if(touch)await themes('invoice',['h2','dt','dd','.qb-head button']);
            await backToQuote();
            await drafts.updateOne({_id:draft._id},{$set:{status:'cancelled'}});
            assert.match(await review('cancelled'),/Cancelled/);
            await backToQuote();
            await drafts.updateOne({_id:draft._id},{$set:{status:'draft',issue_pending:new branch_id.constructor()}});
            assert.match(await review('booking'),/Checking sale status/);
            await backToQuote();
            await quotes.updateOne({_id:id},{$set:{status:'converted'}});
            await drafts.updateOne({_id:draft._id},{$unset:{issue_pending:''},$set:{status:'partial',paid_amount:14,balance:30}});
            const partial=await review('partial');
            assert.match(partial,/Partially paid/);
            assert.match(partial,/30\.00/);
            await backToQuote();
            assert.match(await page.$eval(panel+' .qb-detail',el=>el.innerText),/Converted/i);
            await quotes.updateOne({_id:id},{$set:{status:'invoiced'}});
            await drafts.updateOne({_id:draft._id},{$set:{source_quote_id:foreign._id}});
            await press(linked);
            await visible('#quote-retry');
            assert.match(await page.$eval(panel,el=>el.innerText),/Linked invoice unavailable/);
            await capture('missing');
            await drafts.updateOne({_id:draft._id},{$set:{source_quote_id:id,status:'draft',paid_amount:0,balance:44}});
            await press('#quote-retry');
            await visible(panel+' .qb-detail dl');
            await backToQuote();
            await key('Escape');
            await page.waitForFunction(sel=>document.activeElement.matches(sel),{timeout:6000},chosen);
            assert.match(await page.$eval(chosen,el=>el.innerText),/invoiced/i);
            await press(chosen);
            await visible(panel+' .qb-detail dl');
            assert.equal(await page.$('#quote-invoice'),null);
            assert.ok((await page.$eval(panel,el=>el.innerText)).includes(draft.invoice_id));
            assert.equal(await drafts.countDocuments(),1);
            await key('Escape');
            await rows(2);
            const second=docs[1]._id;
            await db.collection('branches').updateOne({_id:branch_id},{$set:{
                quote_default_payment_method:'Default transfer',quote_default_bank_details:'Default bank'}});
            await press(row+'[data-id="'+second+'"]');
            await visible('#edit-quote-instructions');
            await press('#edit-quote-instructions');
            await visible('#quote-details');
            const set=async(name,value)=>page.$eval('#quote-details [name='+name+']',(el,value)=>{
                el.value=value;
                el.dispatchEvent(new Event('input',{bubbles:true}));
            },value);
            await set('payment_method','Cash on collection');
            await set('bank_details','');
            await press('#invoice-edit-save');
            await page.waitForFunction(()=>document.activeElement?.id==='edit-quote-instructions');
            await press('#edit-quote-contact');
            await visible('#quote-details');
            await set('customer_email','orders@example.test');
            await set('customer_phone','+91 90000 00000');
            await press('#invoice-edit-save');
            await page.waitForFunction(()=>document.activeElement?.id==='edit-quote-contact');
            await press(action);
            await visible(linked);
            const copy=await drafts.findOne({source_quote_id:second});
            assert.equal(copy.bank_details,'');
            assert.equal(copy.payment_method,'Cash on collection');
            assert.equal(copy.customer_email,'orders@example.test');
            assert.equal(copy.customer_phone,'+91 90000 00000');
            assert.equal(copy.total,42);
            assert.equal(await drafts.countDocuments(),2);
            await capture('instructions-linked');
            console.log('PASS converted reviewed quote with changed contact, blank bank and branch default retained only on branch');
            await press(panel+' .qb-head button:last-child');
            assert.equal(await cart(),active);
            await press('[aria-label="Decrease Croissant"]');
            for(const name of ['sales','transaction'])assert.equal(await db.collection(name).countDocuments(),0);
            assert.deepEqual(errors,[]);
            console.log('PASS stale price refused, refreshed 44 linked once, no sale or transaction, cart and list focus restored', {touch,lostReply:touch});
            return;
        }
        assert.equal(await page.$('#quote-invoice'),null);
        if(touch)await themes('detail',['h2','dt','dd','.qb-head button']);
        await key('Escape');
        assert.equal(await page.evaluate(()=>document.activeElement.dataset.id),String(docs[0]._id));
        assert.equal(await page.$eval(input,el=>el.value),'#QUO-000008');
        await search('not-present');
        await visible(panel+' [role=status]:not(:empty)');
        await page.waitForFunction(()=>document.querySelector('#quote-browser [role=status]').textContent.includes('No matching'),{timeout:6000});
        await capture('empty');
        await press(panel+' [type=reset]');
        await rows(12);
        await press(panel+' summary');
        await page.select(panel+' [name=state]','accepted');
        await rows(1);
        await evaluateBounds();
        await capture('filters');
        await page.select(panel+' [name=state]','');
        await rows(12);
        await page.select(panel+' [name=sort]','total_asc');
        await page.waitForFunction(id=>document.querySelector('.qb-rows button')?.dataset.id===id,{timeout:6000},String(docs[0]._id));
        const day=async(name,value)=>page.$eval(panel+' [name='+name+']',(el,v)=>{
            el.value=v;
            el.dispatchEvent(new Event('change',{bubbles:true}));
        },value);
        await day('from','2026-02-15');
        await day('to','2026-02-13');
        await visible(panel+' [role=alert]:not(:empty)');
        await capture('range-error');
        await day('to','2026-02-16');
        await rows(2);
        await press(panel+' summary');
        assert.equal(await page.$eval(row,el=>el.dataset.id),String(docs[14]._id));
        await capture('range');
        await key('Escape');
        assert.equal(await cart(),active);
        assert.deepEqual(await quotes.find({}).sort({_id:1}).toArray(),before);
        await page.emulateTimezone('America/Los_Angeles');
        const chosenQuote=docs[1],id=chosenQuote._id,read=()=>quotes.findOne({_id:id});
        const original=await read();
        await press('#saved-quotes');
        await visible(input);
        await press(panel+' [type=reset]');
        await rows(12);
        await search('Willow');
        await rows(1);
        await press(row);
        const trigger='#edit-quote-details',dialog='#quote-details',save=dialog+' button[type=submit]';
        const field=name=>dialog+' [name='+name+']';
        const edit=async()=>{
            await visible(trigger);
            if(touch)await press(trigger);
            else{await page.focus(trigger);await key('Enter');}
            await visible(dialog);
            assert.equal(await page.evaluate(()=>document.activeElement.name),'valid_until');
        };
        const change=async(name,value)=>page.$eval(field(name),(el,v)=>{
            el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
        await edit();
        assert.equal(await page.$eval(field('valid_until'),el=>el.value),'2026-03-02');
        assert.ok(await page.$eval(save,el=>el.disabled));
        await change('valid_until','2028-02-29');
        await page.focus(field('terms'));
        await page.keyboard.type('Pay on collection');
        await key('Escape');
        await visible('#invoice-edit-keep');
        await capture('unsaved');
        await press('#invoice-edit-keep');
        assert.equal(await page.$eval(field('terms'),el=>el.value),'Pay on collection');
        await change('notes','Pack separately');
        if(touch)await themes('edit',[dialog+' h2',field('terms'),field('valid_until'),save]);
        await evaluateBounds();
        await capture('edit');
        const writes=[];
        page.on('request',r=>{if(r.url().endsWith('/modern/quotation-edit'))writes.push(JSON.parse(r.postData()));});
        await quotes.updateOne({_id:id},{$set:{updated_date:new Date(),terms:'Changed elsewhere'}});
        await press(save);
        await page.waitForFunction(()=>document.querySelector('#quote-details [role=alert]').innerText.includes('quote changed'),{timeout:6000});
        await capture('conflict');
        assert.equal((await read()).terms,'Changed elsewhere');
        assert.equal(await page.$eval(field('notes'),el=>el.value),'Pack separately');
        await key('Escape');
        await press('#invoice-edit-discard');
        await page.waitForFunction(()=>document.querySelector('#quote-browser').innerText.includes('Changed elsewhere'));
        await edit();
        await change('valid_until','2028-02-29');
        await change('notes','Pack separately');
        const Repository=require('../../../api/src/repositories/quote.repository');
        const update=Repository.prototype.editDetails;
        try{
            if(touch)Repository.prototype.editDetails=async function(...args){
                const r=await update.apply(this,args);
                assert.equal(r.status,true);
                return {status:false};
            };
            if(touch){
                await press(save);
                await page.waitForFunction(()=>document.querySelector('#quote-details [role=alert]').innerText.includes('Save not confirmed'),{timeout:6000});
                await capture('uncertain-edit');
                await key('Escape');
                await press('#invoice-edit-discard');
            }else await page.$eval(save,b=>{b.click();b.click();});
            await page.waitForFunction(()=>document.activeElement?.id==='edit-quote-details' &&
                document.querySelector('#quote-browser').innerText.includes('Pack separately'),{timeout:6500});
        }finally{Repository.prototype.editDetails=update;}
        assert.equal(writes.length,2);
        assert.deepEqual(writes[1].details,{valid_until:'2028-02-29',notes:'Pack separately'});
        const after=await read();
        assert.deepEqual(after,{...original,valid_until:new Date('2028-02-29'),terms:'Changed elsewhere',
            notes:'Pack separately',updated_date:after.updated_date,updated_by:'bakery'});
        await capture('saved-edit');
        const customers=await db.collection('customers').find({}).toArray();
        const number=String(id);
        const basic=await check({id:number});
        assert.doesNotMatch(JSON.stringify(basic),/Private fixture/);
        const contact='#edit-quote-contact',instructions='#edit-quote-instructions';
        const openSection=async (selector,first)=>{
            await visible(selector);
            if(touch)await press(selector);
            else{await page.focus(selector);await key('Enter');}
            await visible(dialog);
            assert.equal(await page.evaluate(()=>document.activeElement.name),first);
        };
        const savedSection=async selector=>page.waitForFunction(id=>document.activeElement?.id===id &&
            !document.querySelector('#quote-details'),{timeout:6500},selector.slice(1));
        const requestFields=async section=>(await check({id:number,section,reviewedAt:after.updated_date.toISOString()})).data.fields;
        assert.deepEqual(Object.keys(await requestFields('instructions')).sort(),['bank_details','payment_method']);
        assert.equal((await requestFields('contact')).bank_details,undefined);
        await openSection(contact,'customer_name');
        assert.equal(await page.$eval(field('customer_name'),el=>el.tagName),'INPUT');
        await change('customer_phone','not a phone');
        await press(save);
        await visible('#invoice-error-customer_phone');
        await change('customer_phone','+91 90000 00000');
        await change('customer_email','two@example.test,other@example.test');
        await press(save);
        await visible('#invoice-error-customer_email');
        assert.equal(writes.length,2);
        await capture('contact-error');
        await change('customer_email','orders@example.test');
        await change('customer_address','Market Street, Chennai');
        await change('customer_gstin','TEST-42');
        if(touch)await themes('contact',[field('customer_email'),field('customer_address'),dialog+' .quote-field-hint',save]);
        await evaluateBounds();
        await capture('contact');
        await press(save);
        await savedSection(contact);
        assert.equal(writes[2].section,'contact');
        assert.deepEqual(writes[2].details,{customer_phone:'+91 90000 00000',customer_email:'orders@example.test',
            customer_address:'Market Street, Chennai',customer_gstin:'TEST-42'});
        const withContact=await read();
        assert.deepEqual(withContact,{...after,...writes[2].details,updated_date:withContact.updated_date});
        await quotes.updateOne({_id:id},{$set:{updated_date:new Date(+withContact.updated_date+1),payment_method:'Transfer'}});
        await press(instructions);
        await visible('#quote-retry');
        assert.equal(await page.$(dialog),null);
        await capture('instructions-reload');
        await press('#quote-retry');
        await openSection(instructions,'payment_method');
        assert.equal(await page.$eval(field('payment_method'),el=>el.value),'Transfer');
        await change('bank_details','Test Bank · reference QUO-000008');
        await key('Escape');
        await visible('#invoice-edit-discard');
        await press('#invoice-edit-discard');
        await savedSection(instructions);
        assert.equal((await read()).bank_details,'Private fixture');
        await openSection(instructions,'payment_method');
        await change('payment_method','Bank transfer');
        await change('bank_details','Test Bank · reference QUO-000008');
        if(touch)await themes('instructions',[field('bank_details'),field('payment_method'),dialog+' .quote-field-hint',save]);
        await capture('instructions');
        if(touch)await press(save);
        else await page.$eval(save,b=>{b.click();b.click();});
        await savedSection(instructions);
        assert.equal(writes.length,4);
        assert.equal(writes[3].section,'instructions');
        const final=await read();
        assert.deepEqual(final,{...withContact,payment_method:'Bank transfer',bank_details:'Test Bank · reference QUO-000008',
            updated_date:final.updated_date});
        assert.deepEqual(await db.collection('customers').find({}).toArray(),customers);
        assert.doesNotMatch(await page.$eval(panel,el=>el.innerText),/Test Bank|orders@example/);
        await capture('contact-saved');
        const lines='#edit-quote-lines',review='#invoice-line-review';
        await openSection(lines,'qty0');
        await change('qty0','0');
        await press(save);
        assert.equal(await page.$eval(field('qty0'),el=>el.validity.valid),false);
        await change('qty0','2.5');
        await change('description0','Pack individually');
        await press('#invoice-remove-0');
        await press(save);
        assert.match(await page.$eval(dialog+' [role=alert]',el=>el.textContent),/at least one line/);
        await press('#invoice-remove-0');
        await capture('lines');
        await press(save);
        await visible(review);
        assert.deepEqual(await read(),final);
        assert.match(await page.$eval(review,el=>el.innerText),/52.50/);
        await capture('line-review');
        await change('qty0','3');
        assert.ok(await page.$eval(review,el=>el.hidden));
        await press(save);
        await visible(review);
        await quotes.updateOne({_id:id},{$set:{updated_date:new Date(final.updated_date.getTime()+1),notes:'Newer note'}});
        await press(save);
        await page.waitForFunction(()=>document.querySelector('#quote-details [role=alert]').innerText.includes('changed'),{timeout:5000});
        await capture('line-stale');
        await key('Escape');
        await press('#invoice-edit-discard');
        await savedSection(lines);
        assert.equal((await read()).total,42);
        await openSection(lines,'qty0');
        await page.type('#invoice-product-query','Cinn');
        const match='#invoice-product-matches button';
        await visible(match);
        if(touch)await press(match);
        else{await key('ArrowDown');await key('Enter');}
        await visible(field('qty1'));
        await press(dialog+' fieldset:nth-of-type(2) summary');
        await change('discount1','2');
        await press('#invoice-adjustments summary');
        await press('#invoice-add-charge');
        await change('chargeName0','Delivery');
        await change('chargeValue0','5');
        await capture('delivery');
        await press(save);
        await visible(review);
        assert.match(await page.$eval(review,el=>el.innerText),/105.00/);
        await capture('delivery-review');
        await press(save);
        await savedSection(lines);
        const delivered=await read();
        assert.equal(delivered.total,105);
        assert.equal(delivered.items[1].item_name,'Cinnamon Roll');
        assert.equal(delivered.items[1].discount.computed,2);
        assert.equal(delivered.charges[0].computed,5);
        console.log('PASS reviewed catalogue addition, line discount and delivery charge on quote');
        const newStamp=new Date(delivered.updated_date.getTime()+1);
        await quotes.replaceOne({_id:id},{...final,updated_date:newStamp,notes:'Newer note',pricing_mode:'markup',show_markup:true,
            items:[{...final.items[0],base_unit_price:20,markup:{type:'percent',value:5,computed:2}}]});
        await key('Escape');
        await rows(1);
        await page.waitForFunction(id=>document.activeElement?.dataset.id===id,{timeout:6000},String(id));
        await press(row);
        await openSection(lines,'qty0');
        await press(dialog+' fieldset summary');
        await visible(field('markup0'));
        assert.equal(await page.$(field('discount0')),null);
        await change('markup0','100001');
        await press(save);
        assert.equal(await page.$eval(field('markup0'),el=>el.validity.valid),false);
        await change('markup0','12.5');
        await change('qty0','3');
        await change('description0','Pack individually');
        await capture('markup');
        if(touch)await themes('markup',[field('qty0'),field('markup0'),save]);
        await press(save);
        await visible(review);
        assert.match(await page.$eval(review,el=>el.innerText),/67.50/);
        await capture('markup-review');
        if(touch)await press(save);
        else await page.$eval(save,b=>{b.click();b.click();});
        await savedSection(lines);
        const priced=await read();
        assert.equal(priced.total,67.5);
        assert.equal(priced.items[0].base_unit_price,20);
        assert.equal(priced.items[0].markup.computed,7.5);
        assert.equal(priced.items[0].description,'Pack individually');
        assert.equal(priced.notes,'Newer note');
        assert.equal(priced.bank_details,final.bank_details);
        assert.equal(priced.balance,undefined);
        assert.equal(priced.show_markup,true);
        await capture('lines-saved');
        console.log('PASS quotation lines, stale confirmation, removal and undo, quantity, base and markup, reviewed 67.50, preserved notes and instructions');
        console.log('PASS on-demand quote contact and payment instructions, validation, stale reload, discard, unchanged customer and prices');
        await key('Escape');
        await page.waitForFunction(id=>document.activeElement?.dataset.id===id,{timeout:6000},String(id));
        assert.equal(await page.$eval(input,el=>el.value),'Willow');
        await key('Escape');
        assert.equal(await cart(),active);
        await press('[aria-label="Decrease Croissant"]');
        console.log('PASS quote calendar, unsaved protection, price preservation, stale edit, minimal write, focus and cart',touch);
        for(const name of ['sales','transaction','invoices'])assert.equal(await db.collection(name).countDocuments(),0);
        assert.deepEqual(errors,[]);
        console.log('PASS read-only saved quotes, branch isolation, 3 pages, buyer and number, duplicate selection, focus and active cart preserved');
    }catch(error){
        console.log(await page.evaluate(()=>document.body.innerText.slice(-430)));
        await capture('failure');
        throw error;
    }
};
