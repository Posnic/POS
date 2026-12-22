'use strict';

const assert=require('node:assert/strict');

exports.exercise=async ({page,db,capture,key,errors,invoice,limited,touch,quoteLanguage,remove})=>{
    const quotes=db.collection('quotes');
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const docs=Array.from({length:26},(_,i)=>({
        branch_id,license,quote_id:i<2?'QUO-000008':'QUO-'+String(i+100).padStart(6,'0'),
        created_date:new Date(Date.UTC(2026,1,1+i,9)),valid_until:new Date(Date.UTC(2026,2,1+i)),
        status:i===0?'accepted':'open',customer_name:i===0?'Maple House':i===1?'Willow Cafe':'Bakery '+i,
        items:[{item_name:i===0?'Hazelnut tart':'Croissant',qty:2,unit_price:20+i,line_total:40+i*2}],
        subtotal:40+i*2,total:40+i*2,bank_details:'Private fixture',customer_phone:'Private fixture'
    }));
    if(invoice)Object.assign(docs[1],{
        layout:['billto','items','charges','custom','payment','terms','notes'],
        custom_blocks:[{title:'Delivery',text:'Leave at reception'},{title:'Collect by noon',text:''}]
    });
    docs[2].status='sent';
    docs[3].status='draft';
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
        if(quoteLanguage){
            const pack=require('../../../languages/'+quoteLanguage+'.json');
            assert.deepEqual(await page.evaluate(()=>[document.documentElement.lang,document.documentElement.dir]),
                [quoteLanguage,touch?'rtl':'ltr']);
            if(touch)await page.setViewport({width:320,height:768,hasTouch:true});
            if(touch && await page.$('#open-cart'))await press('#open-cart');
            await press('#saved-quotes');
            await rows(12);
            await press(row);
            await visible('#quote-decline');
            await press('#quote-decline');
            assert.equal(await page.$eval('#quote-decision-effect',el=>el.textContent),pack.lang_quote_decline_effect);
            assert.equal(await page.$eval('#quote-confirm',el=>el.textContent),pack.lang_quote_decline);
            await evaluateBounds();
            await page.evaluate(async()=>{
                await document.fonts.ready;
                await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
            });
            assert.ok(await page.$eval('#quote-decision',el=>{
                const confirm=el.querySelector('#quote-confirm').getBoundingClientRect();
                return el.scrollWidth<=el.clientWidth+1 && confirm.bottom<=innerHeight &&
                    document.elementFromPoint(confirm.left+10,confirm.bottom-6)?.id==='quote-confirm';
            }));
            // Wait for Chromium's transient touch feedback on the underlying trigger to fade.
            if(touch)await new Promise(done=>setTimeout(done,450));
            await capture('localized');
            await press('#quote-confirm');
            await page.waitForFunction(label=>document.querySelector('#quote-browser .qb-detail:not([hidden]) > strong')
                ?.textContent.includes(label),{timeout:6500},pack.lang_declined);
            assert.equal((await quotes.findOne({_id:docs[25]._id})).status,'declined');
            await capture('declined');
            assert.deepEqual(errors,[]);
            console.log('PASS translated decision, decline and readback',quoteLanguage);
            return;
        }
        await page.click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        if(touch){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
        const active=await cart();
        await press('#saved-quotes');
        if(!touch && !limited && !invoice && !remove){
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
            const id=String(docs[0]._id);
            assert.equal((await check({id})).data.saleRevision,undefined);
            const result=await page.evaluate(id=>new Promise(resolve=>PosnicPro.post({
                url:'sales/modern/total',data:JSON.stringify({fromQuotation:{id,revision:'old'}}),quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))),id);
            assert.equal(result,403);
            console.log('PASS restricted cashier cannot start quotation sale');
        }
        const erase=(id,revision)=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
            url:'sales/modern/quotation-delete',data:JSON.stringify(body),quietStatuses:[403,409,422]
        },()=>resolve(200),xhr=>resolve(xhr.status))),{id:String(id),revision});
        if(remove){
            const target=docs[1],id=String(target._id);
            const chosen=row+'[data-id="'+id+'"]';
            const detail=async()=>{await press(chosen);await visible('#quote-delete');};
            const read=()=>quotes.findOne({_id:target._id});
            const snapshot=(await check({id})).data;
            assert.ok(snapshot.canDelete);
            assert.equal(await erase(sample._id,snapshot.decisionRevision),409);
            assert.equal(await erase(foreign._id,snapshot.decisionRevision),409);
            assert.equal(await erase(id),422);
            assert.equal((await check({id:String(docs[0]._id)})).data.canDelete,undefined);
            await search(target.quote_id);
            await rows(2);
            await detail();
            const review=async()=>{
                if(touch)await press('#quote-delete');
                else{await page.focus('#quote-delete');await key('Enter');}
                await visible('#quote-confirm');
                assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-keep');
                assert.match(await page.$eval('#quote-decision-info',el=>el.textContent),/Willow Cafe/);
                assert.match(await page.$eval('#quote-decision-effect',el=>el.textContent),/permanently/);
            };
            await review();
            await capture('review-delete');
            if(touch){
                const languages=require('../../public/languages/index.json');
                const { direction }=await import('../language.mjs');
                const labels=['delete','delete_effect','keep','delete_confirm','delete_reload','delete_done'];
                for(const {code} of languages){
                    if(code==='en')continue;
                    const pack=require('../../public/languages/'+code+'.json');
                    const values=labels.map(key=>pack['lang_quote_'+key]);
                    assert.ok(values.every(value=>value?.trim()),code);
                    assert.equal(await page.evaluate(async(code,dir,values)=>{
                        const el=document.querySelector('#quote-decision');
                        const ids=['#quote-decision-title','#quote-decision-effect','#quote-keep','#quote-confirm'];
                        const fields=ids.map(id=>el.querySelector(id));
                        const prior=fields.map(field=>field.textContent);
                        el.lang=code;
                        el.dir=dir;
                        try{
                            fields.forEach((field,i)=>{field.textContent=values[i];});
                            await document.fonts.ready;
                            return [el,...fields].every(node=>node.scrollWidth<=node.clientWidth+1 &&
                                node.scrollHeight<=node.clientHeight+1) &&
                                fields.slice(2).every(button=>button.offsetHeight>=44);
                        }finally{
                            fields.forEach((field,i)=>{field.textContent=prior[i];});
                            el.removeAttribute('lang');
                            el.removeAttribute('dir');
                        }
                    },code,direction(code),values),true,code+' deletion dialog clipped');
                }
                console.log('PASS deletion dialog geometry and built strings',languages.length,'locales');
            }
            if(touch)await themes('delete',['#quote-decision-title','#quote-decision-info','#quote-decision-effect','#quote-keep','#quote-confirm']);
            await key('Escape');
            assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-delete');
            await review();
            await press('#quote-keep');
            assert.deepEqual(await read(),target);
            await review();
            await quotes.updateOne({_id:target._id},{$set:{notes:'New agreement',updated_date:new Date()}});
            await press('#quote-confirm');
            await visible('#quote-retry');
            assert.equal((await read()).notes,'New agreement');
            await capture('stale-delete');
            await press('#quote-retry');
            await visible(chosen);
            await detail();
            await review();
            const reverse={branch_id,license,source_quote_id:id};
            await db.collection('invoices').insertOne(reverse);
            await press('#quote-confirm');
            await visible('#quote-retry');
            assert.equal((await check({id})).data.canDelete,undefined);
            assert.equal((await read()).notes,'New agreement');
            await db.collection('invoices').deleteOne({_id:reverse._id});
            await press('#quote-retry');
            await visible(chosen);
            await detail();
            await review();
            const repo=require('../../../api/src/repositories/quote.repository').prototype;
            const original=repo.deleteQuote;
            let calls=0;
            try{
                repo.deleteQuote=async function(...args){
                    ++calls;
                    const result=await original.apply(this,args);
                    return touch?{status:false,uncertain:true}:result;
                };
                await page.$eval('#quote-confirm',b=>{b.click();b.click();});
                if(touch){
                    await visible('#quote-retry');
                    await capture('lost-delete');
                    await press('#quote-retry');
                }
                await visible(input);
                await rows(1);
                assert.equal(calls,1);
            }finally{repo.deleteQuote=original;}
            assert.equal(await read(),null);
            assert.deepEqual(await quotes.findOne({_id:docs[0]._id}),docs[0]);
            assert.equal(await page.$eval(input,el=>el.value),target.quote_id);
            assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-query');
            await capture('deleted');
            await key('Escape');
            assert.equal(await cart(),active);
            for(const name of ['sales','transaction','invoices'])assert.equal(await db.collection(name).countDocuments(),0);
            assert.deepEqual(errors,[]);
            await press('[aria-label="Decrease Croissant"]');
            console.log('PASS permanent deletion, Escape, keep, stale and reverse links, duplicate number, filter, focus and cart',{lostReply:touch});
            return;
        }
        assert.equal(await erase(docs[1]._id,'no-permission'),403);
        assert.equal((await check({id:String(docs[1]._id)})).data.canDelete,undefined);
        const decide=(id,revision,decision)=>page.evaluate(body=>new Promise(resolve=>PosnicPro.post({
            url:'sales/modern/quotation-decision',data:JSON.stringify(body),quietStatuses:[403,404,409,422]
        },()=>resolve(200),xhr=>resolve(xhr.status))),{id:String(id),revision,decision});
        if(limited){
            assert.equal(await decide(docs[1]._id,'missing','accept'),403);
            for(const kind of ['email','link']){
                const result=await page.evaluate(({kind,id})=>new Promise(resolve=>PosnicPro.post({
                    url:'sales/modern/quotation-'+kind,data:JSON.stringify({id,paperRevision:'old'}),quietStatuses:[403]
                },()=>resolve(200),xhr=>resolve(xhr.status))),{kind,id:String(docs[1]._id)});
                assert.equal(result,403);
            }
            console.log('PASS restricted quotation email and link denied');
            assert.equal(await page.$eval('#quote-browser label span',el=>el.textContent),'Quote number');
            assert.equal((await check({search:'Maple'})).data.rows.length,0);
            const read=await check({id:String(docs[0]._id)});
            assert.equal(read.data.number,'QUO-000008');
            const open=await check({id:String(docs[1]._id)});
            assert.ok(!Object.hasOwn(open.data,'decisionRevision'));
            assert.ok(!Object.hasOwn(open.data,'quoteDetails'));
            assert.ok(!Object.hasOwn(open.data,'paperRevision'));
            assert.equal((await check({id:String(docs[1]._id),paperRevision:'unavailable'})).status,403);
            for(const section of ['contact','instructions','lines','pricing','layout']){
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
            const tax=require('./quotation-tax.cjs');
            const rate=await tax.seed(db);
            const inventory=()=>db.collection('items').find({}).sort({_id:1}).toArray();
            const initial=await inventory();
            await press('#edit-quote-lines');
            await visible('#invoice-remove-0');
            await press('#invoice-remove-0');
            for(const [i,name,price,qty] of [[1,'Cake decoration','12.50','2'],[2,'Setup','20','1']]){
                await press('#invoice-add-custom');
                await set('customName'+i,name);
                await set('customPrice'+i,price);
                await set('qty'+i,qty);
                const field='[name=customTax'+i+']';
                assert.deepEqual(await page.$eval(field,el=>Array.from(el.options,o=>o.value)),['',rate]);
                await page.select(field,rate);
                const mode='[name=customMode'+i+']';
                await visible(mode);
                assert.equal(await page.$eval(mode,el=>el.value),'inclusive');
                if(i===2)await page.select(mode,'exclusive');
            }
            const submit='#invoice-edit-save',taxReview='#invoice-line-review';
            if(touch)await themes('quote-tax',['[name=customTax2]','[name=customMode2]',submit]);
            await page.$eval('[name=customName2]',el=>el.closest('fieldset').scrollIntoView({block:'start'}));
            await capture('quote-tax');
            await press(submit);
            await visible(taxReview);
            const recap=await page.$eval(taxReview,el=>el.innerText);
            for(const label of ['Tax included · ₹2.27','Tax added · ₹2.00','47.00'])assert.ok(recap.includes(label),recap);
            assert.equal((await quotes.findOne({_id:second})).total,42);
            await capture('quote-tax-review');
            await press(submit);
            await page.waitForFunction(()=>document.activeElement?.id==='edit-quote-lines',{timeout:6000});
            tax.check(await quotes.findOne({_id:second}),'Modern quotation');
            await capture('quote-tax-saved');
            const snapshot=await quotes.findOne({_id:second});
            await tax.changeRate(db);
            await press('#edit-quote-lines');
            await visible('#saved-tax-warning-0');
            for(const [i,mode] of [[0,'inclusive'],[1,'exclusive']]){
                const selector='[name=customTax'+i+']';
                assert.equal(await page.$eval(selector,el=>el.value),'unavailable');
                assert.match(await page.$eval(selector,el=>el.selectedOptions[0].textContent),/Local tax · 10%/);
                assert.match(await page.$eval(selector,el=>el.options[1].textContent),/Local tax · 12%/);
                assert.equal(await page.$eval('[name=customMode'+i+']',el=>el.value),mode);
            }
            await page.$eval('[name=customTax0]',el=>el.scrollIntoView({block:'center'}));
            await capture('historical-tax');
            await page.select('[name=customTax0]',rate);
            assert.equal(await page.$eval('#saved-tax-warning-0',el=>el.hidden),true);
            await press(submit);
            await visible(taxReview);
            assert.match(await page.$eval(taxReview,el=>el.innerText),/Tax included · ₹2.68/);
            await capture('current-tax');
            await key('Escape');
            await visible('#invoice-edit-discard');
            await press('#invoice-edit-discard');
            await page.waitForFunction(()=>document.activeElement?.id==='edit-quote-lines',{timeout:6000});
            assert.deepEqual(await quotes.findOne({_id:second}),snapshot);
            console.log('PASS Modern retained saved 10% and both tax modes, previewed 12%, discarded without writes');
            await press(action);
            await visible(linked);
            const copy=await drafts.findOne({source_quote_id:second});
            assert.deepEqual(copy.layout,docs[1].layout);
            assert.deepEqual(copy.custom_blocks,docs[1].custom_blocks);
            assert.equal(copy.bank_details,'');
            assert.equal(copy.payment_method,'Cash on collection');
            assert.equal(copy.customer_email,'orders@example.test');
            assert.equal(copy.customer_phone,'+91 90000 00000');
            tax.check(copy,'Modern invoice');
            assert.deepEqual(await inventory(),initial);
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
        const paperButton='#quote-preview-pdf',canvas='#invoice-paper canvas';
        assert.equal(await page.evaluate(()=>!!PosnicPro.documentPdf),false);
        await page.evaluate(()=>{
            const create=URL.createObjectURL.bind(URL);
            window.fileClicks=[];
            const append=Element.prototype.append;
            Element.prototype.append=function(...nodes){
                const result=append.apply(this,nodes);
                for(const child of nodes)if(child.tagName==='IFRAME' && this.id==='invoice-paper'){
                    child.contentWindow.print=()=>{window.printPages=child.contentDocument.querySelectorAll('canvas').length;};
                }
                return result;
            };
            HTMLAnchorElement.prototype.click=function(){window.fileClicks.push([this.href,this.download]);};
            URL.createObjectURL=blob=>{
                const url=create(blob);
                if(blob.type==='application/pdf')window.previewBytes=blob.arrayBuffer();
                return url;
            };
        });
        const checkPaper=async visibleMarkup=>{
            const summary=(await check({id:number})).data;
            assert.ok(summary.paperRevision && !summary.paper);
            const payload=(await check({id:number,paperRevision:summary.paperRevision})).data.paper;
            assert.equal(payload.show_markup,visibleMarkup);
            assert.equal(Object.hasOwn(payload.items[0],'base_unit_price'),visibleMarkup);
            assert.equal(Object.hasOwn(payload.items[0],'markup'),visibleMarkup);
            for(const key of ['_id','branch_id','license','updated_by','invoice_id','customer_id'])
                assert.ok(!Object.hasOwn(payload,key));
            await press(paperButton);
            await visible(canvas);
            assert.equal(await page.$('#invoice-email,#invoice-link'),null);
            const text=await page.$eval(canvas,el=>el.getAttribute('aria-label'));
            assert.match(text,/QUO-000008/);
            assert.match(text,/67[.]50/);
            assert.match(text,/22[.]50/);
            if(visibleMarkup)assert.match(text,/20[.]00.*12[.]5%.*7[.]50/);
            else assert.doesNotMatch(text,/markup|20[.]00|12[.]5%/i);
            const bytes=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await window.previewBytes))));
            assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
            if(!visibleMarkup)assert.doesNotMatch(bytes.toString('latin1'),/markup|12[.]5%/i);
            const step=visibleMarkup?'pdf-shown':'pdf-hidden';
            if(process.env.PROOF)require('node:fs').writeFileSync(require('node:path').join(process.env.PROOF,(touch?'electron-':'chrome-')+step+'.pdf'),bytes);
            await capture(step);
            await press('#invoice-download');
            await page.waitForFunction(count=>window.fileClicks.length===count,{timeout:6000},visibleMarkup?1:2);
            assert.equal(await page.evaluate(()=>window.fileClicks.at(-1)[1]),'QUO-000008.pdf');
            if(!visibleMarkup){
                await page.select('#invoice-paper select','200');
                await page.waitForFunction(()=>{
                    const el=document.querySelector('#invoice-paper canvas');
                    return Math.abs(el.clientWidth-el.parentElement.clientWidth*2)<=2;
                },{timeout:3000});
                await capture('pdf-zoom');
                await page.select('#invoice-paper select','100');
                const print='#invoice-print';
                await press(print);
                await visible(print+':enabled');
                if(touch){
                    assert.match(await page.$eval('#invoice-paper [role=status]',el=>el.textContent),/Check the printer before retrying/);
                    await capture('pdf-offline');
                    await press(print);
                    await visible(print+':enabled');
                    const job={kind:'quotation',paperSize:'a5',bytes:bytes.length};
                    assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-print-jobs')),[job,job]);
                    assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[]);
                    assert.match(await page.$eval('#invoice-paper [role=status]',el=>el.textContent),/Sent to printer/);
                    console.log('PASS isolated A5 quote queue failure and retry, no drawer pulse');
                }else{
                    assert.equal(await page.evaluate(()=>window.printPages),1);
                    console.log('PASS A4 print frame contains only one quotation page');
                }
                await capture('pdf-output');
                await quotes.updateOne({_id:id},{$set:{notes:'Concurrent edit'}});
                await press('#invoice-download');
                await page.waitForFunction(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('Quotation changed'),{timeout:6000});
                assert.ok(await page.$eval('#invoice-print',b=>b.disabled));
                assert.equal(await page.evaluate(()=>window.fileClicks.length),2);
                assert.equal(await page.$(canvas),null);
                await capture('pdf-stale');
                await quotes.updateOne({_id:id},{$set:{notes:priced.notes}});
            }
            await key('Escape');
            await page.waitForFunction(()=>!document.querySelector('#invoice-paper') && document.activeElement?.id==='quote-preview-pdf',{timeout:6000});
            assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-preview-pdf');
        };
        await checkPaper(true);
        const pricing='#edit-quote-pricing',mode=field('pricingMode'),show=field('showMarkup');
        const openPricing=()=>openSection(pricing,'pricingMode');
        const reviewPrice=async()=>{
            await press(save);
            await visible(review);
            return page.$eval(review,el=>el.innerText);
        };
        const acceptPrice=async()=>{
            if(touch)await press(save);
            else await page.$eval(save,b=>{b.click();b.click();});
            await savedSection(pricing);
            return read();
        };
        await openPricing();
        assert.equal(await page.$eval(mode,el=>el.value),'markup');
        assert.ok(await page.$eval(show,el=>el.checked));
        assert.ok(await page.$eval(save,el=>el.disabled));
        if(touch)await themes('pricing',[mode,'.quote-disclosure span','#quote-display-hint']);
        await capture('pricing');
        if(touch)await press('.quote-disclosure');
        else{await key('Tab');await key('Space');}
        assert.ok(!await page.$eval(show,el=>el.checked));
        const hidden=await reviewPrice();
        assert.doesNotMatch(hidden,/20[.]00|12[.]5%/);
        assert.match(hidden,/67[.]50/);
        await capture('hidden');
        const masked=await acceptPrice();
        assert.deepEqual(masked,{...priced,updated_date:masked.updated_date,show_markup:false});
        await checkPaper(false);
        console.log('PASS quote PDF lazy local rendering, opt-in markup, hidden fields omitted, stale download refused, print disabled and focus restored');
        await openPricing();
        await press('.quote-disclosure');
        const published=await reviewPrice();
        assert.match(published,/20[.]00.*12[.]5%.*7[.]50/);
        await capture('visible');
        assert.deepEqual(await read(),masked);
        await page.select(mode,'discount');
        assert.ok(await page.$eval(review,el=>el.hidden));
        await visible('#quote-mode-notice');
        assert.equal(await page.$eval(show,el=>el.offsetWidth),0);
        await capture('switch');
        const changedPrice=await reviewPrice();
        assert.match(changedPrice,/60[.]00/);
        assert.match(changedPrice,/67[.]50/);
        assert.deepEqual(await read(),masked);
        await capture('price-review');
        await key('Escape');
        await visible('#invoice-edit-discard');
        await press('#invoice-edit-discard');
        await savedSection(pricing);
        assert.deepEqual(await read(),masked);
        await openPricing();
        await page.select(mode,'discount');
        await reviewPrice();
        const base=await acceptPrice();
        assert.equal(base.pricing_mode,'discount');
        assert.equal(base.total,60);
        assert.equal(base.items[0].unit_price,20);
        assert.equal(base.items[0].markup,undefined);
        assert.equal(base.show_markup,false);
        await openSection(lines,'qty0');
        await press(dialog+' fieldset summary');
        await change('discount0','5');
        await reviewPrice();
        await press(save);
        await savedSection(lines);
        assert.equal((await read()).total,55);
        await openPricing();
        await page.select(mode,'markup');
        assert.equal(await page.$eval(show,el=>el.checked),false);
        const resetPrice=await reviewPrice();
        assert.match(resetPrice,/55[.]00/);
        assert.match(resetPrice,/60[.]00/);
        await capture('clear-discount');
        const reverted=await acceptPrice();
        assert.equal(reverted.total,60);
        assert.equal(reverted.items[0].markup.value,0);
        assert.equal(reverted.items[0].discount,null);
        assert.equal(reverted.items[0].base_unit_price,20);
        assert.equal(reverted.show_markup,false);
        await openPricing();
        await press('.quote-disclosure');
        await reviewPrice();
        await quotes.updateOne({_id:id},{$set:{updated_date:new Date(+reverted.updated_date+1),notes:'New agreement'}});
        await press(save);
        await page.waitForFunction(()=>document.querySelector('#quote-details [role=alert]').innerText.includes('changed'),{timeout:6000});
        await capture('pricing-conflict');
        await key('Escape');
        await press('#invoice-edit-discard');
        await savedSection(pricing);
        assert.equal((await read()).show_markup,false);
        assert.equal((await read()).notes,'New agreement');
        console.log('PASS reviewed disclosure only, stale refusal, markup to discount and back, undo, base 20, totals 67.50 / 60 / 55 / 60');
        const layout='#edit-quote-layout',up='.quote-order [data-key=custom] [data-step="-1"]';
        const beforeLayout=await read();
        const footer=(await check({id:number,section:'layout',reviewedAt:beforeLayout.updated_date.toISOString()})).data.fields;
        assert.deepEqual(Object.keys(footer).sort(),['blocks','defaults','order']);
        await openSection(layout,'');
        await press(up);
        await press('.quote-order + button');
        assert.equal(await page.$eval(save,el=>el.disabled),true);
        await press('#quote-add-section');
        await key('Escape');
        await press('#invoice-edit-discard');
        await savedSection(layout);
        assert.deepEqual(await read(),beforeLayout);
        await openSection(layout,'');
        if(touch){await press(up);await press(up);}
        else{await page.focus(up);await key('Enter');await key('Enter');}
        assert.equal(await page.$eval(up,el=>el.getAttribute('aria-disabled')),'true');
        await press('#quote-add-section');
        await press(save);
        assert.ok(await page.$eval('.quote-blocks input',el=>el.validity.customError));
        const heading='Saturday delivery instructions for the bakery reception and storage ENDMARK';
        const content='Leave at reception\nCall before arrival';
        const fillBlock=(part,value)=>page.$$eval('.quote-blocks '+part,(items,value)=>{
            const el=items.at(-1);
            el.value=value;
            el.dispatchEvent(new Event('input',{bubbles:true}));
        },value);
        await fillBlock('input',heading);
        await fillBlock('textarea',content);
        await press('#quote-add-section');
        await fillBlock('input','Collect by noon');
        await press('.quote-blocks fieldset:last-child [data-step="-1"]');
        await press('.quote-blocks [data-remove]');
        await press('#quote-undo-section');
        assert.equal(await page.$eval('.quote-blocks input',el=>el.value),'Collect by noon');
        assert.equal(await page.$eval('.quote-move small',el=>{
            const parent=el.parentElement;
            const original=parent.dir;
            try{
                parent.dir='rtl';
                const [used,max]=el.querySelectorAll('bdi > bdi');
                return used.textContent==='2' && max.textContent==='10' &&
                    used.getBoundingClientRect().right<=max.getBoundingClientRect().left;
            }finally{parent.dir=original;}
        }),true);
        await capture('layout');
        if(touch)await themes('layout',['.quote-order span','.quote-blocks input','.quote-blocks textarea','#quote-add-section']);
        await press(save);
        await savedSection(layout);
        const arranged=await read();
        assert.deepEqual(arranged,{...beforeLayout,updated_date:arranged.updated_date,
            layout:['billto','items','charges','custom','payment','terms','notes'],
            custom_blocks:[{title:'Collect by noon',text:''},{title:heading,text:content}]});
        await press(paperButton);
        await visible(canvas);
        const paperText=await page.$eval(canvas,el=>el.getAttribute('aria-label'));
        assert.match(paperText,/COLLECT BY NOON.*ENDMARK.*Leave at reception.*Call before arrival.*PAYMENT DETAILS/is);
        const layoutBytes=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await window.previewBytes))));
        if(process.env.PROOF)require('node:fs').writeFileSync(require('node:path').join(process.env.PROOF,
            (touch?'electron-':'chrome-')+'layout.pdf'),layoutBytes);
        await capture('layout-pdf');
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#invoice-paper') && document.activeElement?.id==='quote-preview-pdf',{timeout:6000});
        const shown=async state=>page.waitForFunction(expected=>{
            const info=document.querySelector('#quote-browser .qb-detail:not([hidden]) > strong');
            return info?.textContent.includes(expected) && !document.querySelector('#quote-accept');
        },{timeout:6500},state);
        const revision=(await check({id:number})).data.decisionRevision;
        assert.ok(revision);
        assert.equal(await decide(foreign._id,revision,'decline'),404);
        assert.equal(await decide(sample._id,revision,'cancel'),404);
        assert.equal(await decide(id,revision,'convert'),422);
        await press('#quote-cancel');
        await visible('#quote-keep');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-keep');
        await key('Escape');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'quote-cancel');
        assert.deepEqual(await read(),arranged);
        await press('#quote-decline');
        await press('#quote-keep');
        await press('#quote-accept');
        assert.match(await page.$eval('#quote-decision-info',el=>el.textContent),/QUO-000008.*60/);
        await capture('decision');
        if(touch)await themes('decision',['#quote-decision-title','#quote-decision-info','#quote-decision-effect','#quote-keep','#quote-confirm']);
        await quotes.updateOne({_id:id},{$set:{terms:'Delivery before noon',updated_date:new Date(+arranged.updated_date+1)}});
        await press('#quote-confirm');
        await visible('#quote-retry');
        assert.equal((await read()).status,'open');
        assert.match(await page.$eval(panel+' [role=alert]',el=>el.textContent),/changed/);
        await capture('decision-stale');
        await press('#quote-retry');
        await visible('#quote-accept');
        const latest=await read();
        const transition=Repository.prototype.transition;
        let attempts=0;
        try{
            Repository.prototype.transition=async function(...args){
                ++attempts;
                const result=await transition.apply(this,args);
                return touch?{status:false,uncertain:true}:result;
            };
            await press('#quote-accept');
            await page.$eval('#quote-confirm',button=>{button.click();button.click();});
            if(touch){
                await visible('#quote-retry');
                await capture('decision-unknown');
                await press('#quote-retry');
            }
            await shown('Accepted');
            assert.equal(attempts,1);
        }finally{Repository.prototype.transition=transition;}
        const approved=await read();
        assert.deepEqual(approved,{...latest,status:'accepted',accepted_date:approved.updated_date,updated_date:approved.updated_date});
        assert.equal(await decide(id,revision,'decline'),409);
        assert.equal(await page.$('#edit-quote-details'),null);
        await capture('accepted');
        console.log('PASS quotation section order, reset, discard, blank validation, undo, long title, title only and multiline PDF');
        console.log('PASS quotation lines, stale confirmation, removal and undo, quantity, base and markup, reviewed 67.50, preserved notes and instructions');
        console.log('PASS on-demand quote contact and payment instructions, validation, stale reload, discard, unchanged customer and prices');
        await key('Escape');
        await page.waitForFunction(id=>document.activeElement?.dataset.id===id,{timeout:6000},String(id));
        assert.equal(await page.$eval(input,el=>el.value),'Willow');
        for(const [i,decision,state] of [[2,'decline','Declined'],[3,'cancel','Cancelled']]){
            const record=docs[i];
            await search(record.quote_id);
            await page.waitForFunction(id=>document.querySelector('#quote-browser .qb-rows button')?.dataset.id===id,
                {timeout:6500},String(record._id));
            await press(row);
            await visible('#quote-'+decision);
            await press('#quote-'+decision);
            assert.match(await page.$eval('#quote-decision-info',el=>el.textContent),i===2?/Sent/:/Draft quotation/);
            await capture(decision+'-review');
            await press('#quote-confirm');
            await shown(state);
            const changed=await quotes.findOne({_id:record._id});
            assert.equal(changed.status,state.toLowerCase());
            assert.equal(changed.total,record.total);
            assert.equal(await page.$('#edit-quote-details,#quote-invoice'),null);
            await capture(decision);
            await key('Escape');
            await visible(input);
        }
        const repair=docs[4], expected=new branch_id.constructor();
        await quotes.updateOne({_id:repair._id},{$set:{sale_pending:expected}});
        await search(repair.quote_id);
        await page.waitForFunction(id=>document.querySelector('#quote-browser .qb-rows button')?.dataset.id===id,
            {timeout:6500},String(repair._id));
        await press(row);
        await visible('#quote-check-sale');
        assert.equal(await page.$('#quote-delete,#quote-accept,#edit-quote-details,#quote-invoice'),null);
        await press('#quote-check-sale');
        await page.waitForFunction(()=>document.querySelector('#quote-browser [role=alert]').innerText.includes('Do not collect'),
            {timeout:6000});
        assert.equal(await page.$eval(panel,el=>el.innerText.split('Do not collect again.').length),2);
        if(touch)await themes('sale-pending',['#quote-check-sale','[role=alert]']);
        await capture('sale-pending');
        assert.deepEqual((await quotes.findOne({_id:repair._id})).sale_pending,expected);
        const actual={_id:expected,license,branch_id,source_quote_id:repair._id,sales_total:repair.total};
        await db.collection('sales').insertOne(actual);
        await press('#quote-check-sale');
        await shown('Converted');
        await capture('sale-recovered');
        assert.deepEqual((await quotes.findOne({_id:repair._id})).converted_sale_id,expected);
        assert.deepEqual(await db.collection('sales').find({}).toArray(),[actual]);
        await db.collection('sales').deleteOne({_id:expected});
        await key('Escape');
        await visible(input);
        console.log('PASS unresolved quotation blocks actions and exact sale recovery leaves one record');
        console.log('PASS reviewed decisions, no duplicate command, stale refusal, Escape, accept, decline and cancel', {lostReply:touch});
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
