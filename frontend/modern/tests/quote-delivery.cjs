'use strict';

const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,desktop,classic})=>{
    const quotes=db.collection('quotes');
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const sample={branch_id,license,quote_id:'QUO-0062',status:'open',created_date:new Date(),updated_date:new Date(),
        customer_name:'Maple Corner',customer_email:'bakery@example.test',customer_address:'Bay 4',
        valid_until:new Date('2028-02-29'),notes:'Leave on tray',bank_details:'Synthetic bank',
        items:[{item_name:'Croissant',qty:2,unit_price:40,line_total:80}],
        discount:{type:'amount',value:8,computed:8},subtotal:80,total:72,internal:'Internal fixture'};
    await quotes.insertOne(sample);
    const read=()=>quotes.findOne({_id:sample._id});
    const change=fields=>quotes.updateOne({_id:sample._id},{$set:{...fields,updated_date:new Date()}});
    const files=require('./invoice-link.cjs').intercept();
    const transport=require('../../../api/src/utils/email');
    const original=transport.resolveShopTransport;
    let duringSend,accepted=true;
    const mails=[];
    transport.resolveShopTransport=()=>({from:'sender@example.test',transporter:{async sendMail(mail){
        mails.push(mail);
        await duringSend?.();
        return accepted?{accepted:[mail.to]}:{rejected:[mail.to]};
    }}});
    const panel='#quote-browser',row=panel+' .qb-rows button';
    const {visible,press,rows,themes}=require('./document-browser.cjs')({page,key,touch:desktop,capture,panel,row});
    const wait=fn=>page.waitForFunction(fn,{timeout:7000});
    const pdf='#quote-preview-pdf',text='#quote-preview-message',msg='#invoice-message',canvas='#invoice-paper canvas';
    const link='#invoice-link',publish='#invoice-publish',copy='#invoice-copy-link';
    const email='#invoice-email',recipient='#invoice-recipient',send='#invoice-send';
    const review='#invoice-email-review footer button:last-child';
    const open=async()=>{
        await press(pdf);
        await visible(canvas);
        return Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await window.previewBytes))));
    };
    const back=async()=>{
        await key('Escape');
        await wait(()=>!document.querySelector('#invoice-paper') && document.activeElement.id==='quote-preview-pdf');
    };
    const compose=async()=>{
        await press(email);
        await visible(recipient);
        await press(review);
        await visible(send);
    };
    try{
        await page.evaluate(()=>{
            window.copied=[];
            window.opened=[];
            window.open=url=>window.opened.push(url);
            Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async writeText(value){window.copied.push(value);}}});
            const create=URL.createObjectURL.bind(URL);
            URL.createObjectURL=blob=>{
                if(blob.type==='application/pdf')window.previewBytes=blob.arrayBuffer();
                return create(blob);
            };
        });
        if(classic){
            await page.evaluate(id=>{location.hash='/quotes/'+id;},String(sample._id));
            await wait(()=>!!PosnicPro.quotes._current?.shareRevision);
            await page.evaluate(()=>PosnicPro.quotes.emailQuote());
            await visible('#report_email_to');
            await capture('email');
            const emailed=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/transition'),{timeout:8000});
            await page.click('#report_email_send');
            assert.equal((await emailed).status(),200);
            await wait(()=>PosnicPro.quotes._current?.status==='sent' && window.jQuery.active===0);
            assert.equal(mails.length,1);
            assert.equal(mails[0].to,'bakery@example.test');
            assert.ok(mails[0].attachments[0].content.toString('latin1').includes(sample.quote_id));
            await page.evaluate(()=>PosnicPro.quotes.shareLink());
            await wait(()=>window.copied.length===1);
            const sent=await read();
            assert.equal(sent.share.rev,1);
            assert.equal(sent.status,'sent');
            assert.equal(files.uploads.length,1);
            assert.ok(files.uploads[0].body.toString('latin1').includes(sample.quote_id));
            assert.deepEqual(await page.evaluate(()=>window.copied),[sent.share.url]);
            await wait(()=>window.jQuery.active===0);
            await capture('link');
            await change({terms:'Changed in another window'});
            const stale=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/share'),{timeout:8000});
            await page.evaluate(()=>PosnicPro.quotes.shareLink());
            assert.equal((await stale).status(),409);
            assert.equal(files.uploads.length,1);
            assert.deepEqual((await read()).share,sent.share);
            await capture('stale');
            console.log('PASS Classic email once, sent transition, copy link, stale PDF stopped before upload');
            return;
        }
        await page.click('[aria-label^="Croissant "]');
        await visible('#review:enabled');
        if(desktop){
            await page.setViewport({width:320,height:768,hasTouch:true});
            await press('#open-cart');
        }
        const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
        const before=await cart();
        await press('#saved-quotes');
        await rows(1);
        await press(row);
        await visible(text);
        if(!desktop){
            await page.setOfflineMode(true);
            try{
                await page.focus(text);
                await key('Enter');
                await visible(msg+' > button:nth-last-child(2)');
                await capture('offline');
                assert.equal(files.uploads.length+mails.length,0);
            }finally{await page.setOfflineMode(false);}
            await key('Enter');
        }else await press(text);
        await visible(msg+' textarea');
        const body=await page.$eval(msg+' textarea',el=>el.value);
        for(const value of ['Test Bakery','Quotation QUO-0062','INR 72.00','2028-02-29','Croissant','INR 8.00'])assert.ok(body.includes(value),value);
        assert.doesNotMatch(body,/example.test|Bay 4|bank|tray|Internal|Maple Corner/);
        assert.deepEqual(await read(),sample);
        assert.deepEqual(await page.evaluate(()=>[window.opened,window.copied]),[[],[]]);
        await capture('message');
        if(desktop)await themes('message',['#invoice-message h2','#invoice-message textarea','#invoice-whatsapp']);
        if(!desktop)await key('Enter');
        else await press(msg+' > button:last-child');
        await wait(()=>window.copied.length===1);
        assert.equal(await page.evaluate(()=>window.copied[0]),body);
        await press('#invoice-whatsapp');
        await wait(()=>window.opened.length===1);
        const target=new URL(await page.evaluate(()=>window.opened[0]));
        assert.equal(target.origin,'https://wa.me');
        assert.equal(target.searchParams.get('text'),body);
        await key('Escape');
        await wait(()=>document.activeElement.id==='quote-preview-message');
        const bytes=await open();
        assert.ok(bytes.toString('latin1').includes('QUO-0062'));
        assert.ok(!bytes.toString('latin1').includes('Internal fixture'));
        await capture('paper');
        await press(email);
        await visible(recipient);
        assert.equal(await page.$eval(recipient,el=>el.value),'bakery@example.test');
        await page.$eval(recipient,el=>{el.value='bad';});
        await press(review);
        await visible(recipient+'[aria-invalid=true]');
        await page.$eval(recipient,el=>{el.value='reviewed@example.test';});
        await press(review);
        await visible(send);
        await capture('email');
        if(desktop)await themes('email',['#invoice-paper-title','#invoice-email-review p','#invoice-send']);
        await key('Escape');
        await visible(recipient);
        assert.equal(mails.length+files.uploads.length,0);
        await press(review);
        await visible(send);
        await page.$eval(send,el=>{el.click();el.click();});
        await wait(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('accepted'));
        assert.equal(mails.length,1);
        assert.equal(mails[0].to,'reviewed@example.test');
        assert.equal(mails[0].subject,'Quotation QUO-0062 - Test Bakery');
        assert.equal(mails[0].attachments[0].content.equals(bytes),true);
        assert.equal((await read()).status,'sent');
        await capture('accepted');
        await back();
        await change({status:'draft'});
        await press(pdf);
        await wait(()=>document.querySelector('#quote-browser [role=alert]').textContent.includes('changed'));
        assert.equal(files.uploads.length,0);
        await press(panel+' .qb-head button:first-child');
        await rows(1);
        await press(row);
        await visible(pdf);
        const draft=await open();
        await press(link);
        await visible(publish);
        await capture('warning');
        await key('Escape');
        assert.equal(files.uploads.length,0);
        await press(link);
        await visible(publish);
        await page.$eval(publish,el=>{el.click();el.click();});
        await visible(copy);
        assert.equal(files.uploads.length,1);
        assert.equal(files.uploads[0].body.equals(draft),true);
        const saved=await read();
        assert.equal(saved.status,'sent');
        assert.equal(saved.share.rev,1);
        assert.match(saved.share.key,/q\/[a-zA-Z0-9_-]{12}$/);
        const linked=await page.$eval(msg+' textarea',el=>el.value);
        assert.ok(linked.includes(saved.share.url));
        assert.doesNotMatch(linked,/Croissant|bakery@example|bank|Internal/);
        await capture('link');
        if(desktop)await themes('link',['#invoice-message textarea',copy,'#invoice-whatsapp']);
        await press(copy);
        await wait(()=>window.copied.length===2);
        assert.equal(await page.evaluate(()=>window.copied[1]),saved.share.url);
        await key('Escape');
        await wait(()=>document.activeElement.id==='invoice-link');
        await back();
        await open();
        files.duringUpload=()=>change({notes:'Updated by another till'});
        await press(link);
        await visible(publish);
        await press(publish);
        await page.waitForSelector(canvas,{hidden:true,timeout:6000});
        await capture('conflict');
        assert.deepEqual(files.removed,[files.uploads[1].key]);
        assert.deepEqual((await read()).share,saved.share);
        await back();
        await open();
        accepted=false;
        await compose();
        await press(send);
        await wait(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('unconfirmed'));
        await capture('unknown');
        assert.equal(mails.length,2);
        await back();
        // Acceptance and the status write are separate outcomes. An edit
        // during transport must not mark the replacement document sent.
        await change({status:'open'});
        await press(panel+' .qb-head button:first-child');
        await rows(1);
        await press(row);
        await visible(pdf);
        await open();
        accepted=true;
        duringSend=()=>change({terms:'New terms during email'});
        await compose();
        await press(send);
        await wait(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('Check status'));
        assert.equal(mails.length,3);
        assert.equal((await read()).status,'open');
        await capture('changed');
        await back();
        await press(text);
        await visible(msg+' textarea');
        await change({total:71});
        await press(msg+' > button:last-child');
        await wait(()=>document.querySelector('#invoice-message textarea').hidden);
        assert.equal(await page.$eval(msg+' textarea',el=>el.value),'');
        assert.equal(await page.evaluate(()=>window.copied.length),2);
        await capture('stale-message');
        await key('Escape');
        await press(panel+' .qb-head button:last-child');
        assert.equal(await cart(),before);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await db.collection('stocklogs').countDocuments(),0);
        assert.deepEqual(errors,[]);
        console.log('PASS quote message privacy, intercepted WhatsApp, exact reviewed PDF mail and link, one upload, conflict cleanup, unknown email, cart unchanged');
    }catch(error){
        console.log('Review',await page.evaluate(()=>[...document.querySelectorAll('dialog[open]')].map(d=>[d.id,d.innerText.slice(-180)])));
        await capture('failure');
        throw error;
    }finally{
        files.restore();
        transport.resolveShopTransport=original;
    }
};
