'use strict';
const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,desktop})=>{
    const files=require('./invoice-link.cjs').intercept();
    const invoices=db.collection('invoices');
    const transport=require('../../../api/src/utils/email');
    const resolveShopTransport=transport.resolveShopTransport;
    const mails=[];
    let accepted=true,configured=true;
    transport.resolveShopTransport=branch=>{
        assert.equal(branch.branch_name,'Test Bakery');
        return {from:'test@example.test',transporter:{options:{jsonTransport:!configured},async sendMail(mail){
            mails.push(mail);
            return accepted?{accepted:[mail.to],messageId:'synthetic'}:{rejected:[mail.to]};
        }}};
    };
    const {_id:branch_id,license}=await db.collection('branches').findOne({});
    const created_date=new Date('2026-12-19T09:30:00.000Z');
    const sample={branch_id,license,invoice_id:'INV-0098',status:'partial',created_date,updated_date:created_date,
        sale_id:new branch_id.constructor(),sale_number:'S-110',customer_name:'Maple Corner',
        customer_email:'orders@example.test',customer_address:'Bay 4',reference:'PO-301',
        due_date:new Date('2028-02-29T00:00:00.000Z'),terms:'Net 10',bank_details:'Test office',
        items:[{item_name:'Croissant',qty:2,unit_price:40,line_total:80}],
        subtotal:80,total:80,sale_total:80,paid_amount:30,balance:50,internal:'PRIVATE TEST VALUE'};
    await invoices.insertOne(sample);
    const panel='#invoice-browser',input='#invoice-query',row=panel+' .qb-rows button';
    const {visible,press,rows,themes}=require('./document-browser.cjs')({page,key,touch:desktop,capture,panel,input,row});
    await page.click('[aria-label^="Croissant "]');
    await visible('#review:enabled');
    if(desktop){
        await page.setViewport({width:320,height:768,hasTouch:true});
        await press('#open-cart');
    }
    const cart=()=>page.$eval('#sale-cart',el=>el.innerText);
    const active=await cart();
    const open='#invoice-preview-pdf',frame='#invoice-paper canvas';
    try{
        await press('#saved-invoices');
        await rows(1);
        await press(row);
        await visible(open);
        assert.equal(await page.evaluate(()=>!!PosnicPro.documentPdf),false);
        await page.evaluate(()=>{
            const create=URL.createObjectURL.bind(URL);
            window.fileClicks=[];
            HTMLAnchorElement.prototype.click=function(){window.fileClicks.push([this.href,this.download]);};
            const append=Element.prototype.append;
            Element.prototype.append=function(...nodes){
                const result=append.apply(this,nodes);
                for(const child of nodes)if(child.tagName==='IFRAME' && this.id==='invoice-paper'){
                    child.contentWindow.print=()=>{window.printPages=child.contentDocument.querySelectorAll('canvas').length;};
                }
                return result;
            };
            URL.createObjectURL=blob=>{
                const url=create(blob);
                if(blob.type==='application/pdf'){
                    window.previewBytes=blob.arrayBuffer();
                    window.previewURL=url;
                }
                return url;
            };
        });
        await press(open);
        await visible(frame);
        const bytes=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await window.previewBytes))));
        assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
        const text=bytes.toString('latin1');
        for(const phrase of ['Maple Corner','INV-0098','PO-301','S-110','29/02/2028','INR 80.00','INR 30.00','INR 50.00'])assert.ok(text.includes(phrase),phrase);
        assert.ok(!text.includes('PRIVATE TEST VALUE'));
        if(process.env.PROOF)require('node:fs').writeFileSync(require('node:path').join(process.env.PROOF,desktop?'desktop-preview.pdf':'browser-preview.pdf'),bytes);
        await page.waitForFunction(()=>document.querySelector('#invoice-paper canvas').clientWidth>200);
        await capture('preview');
        if(desktop)await themes('paper',['#invoice-paper-title','#invoice-paper p','#invoice-paper strong','#invoice-print']);
        const email='#invoice-email',address='#invoice-recipient',send='#invoice-send';
        const review='#invoice-email-review footer button:last-child';
        const openEmail=async()=>{
            await press(email);
            await visible(address);
            assert.equal(await page.$eval(address,el=>el.value),'orders@example.test');
        };
        await openEmail();
        await page.$eval(address,el=>{el.value='invalid';});
        await press(review);
        await visible(address+'[aria-invalid=true]');
        await capture('email-invalid');
        await page.$eval(address,el=>{el.value='reviewed.invoice+one@example.test';});
        await press(review);
        await visible(send);
        assert.equal(await page.$eval('#invoice-email-review [dir=ltr]',el=>el.textContent),'reviewed.invoice+one@example.test');
        assert.equal(mails.length,0);
        await key('Escape');
        await visible(address);
        await press(review);
        await visible(send);
        await capture('email-review');
        if(desktop)await themes('email',['#invoice-paper-title','#invoice-email-review p','#invoice-send']);
        await page.$eval(send,el=>{el.click();el.click();});
        await page.waitForSelector(email+':disabled');
        await page.waitForSelector(address,{hidden:true});
        await page.waitForFunction(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('accepted'),{timeout:6000});
        assert.equal(mails.length,1);
        assert.equal(mails[0].to,'reviewed.invoice+one@example.test');
        assert.equal(mails[0].attachments[0].filename,'INV-0098.pdf');
        assert.deepEqual(mails[0].attachments[0].content,bytes);
        await capture('email-accepted');
        assert.equal((await invoices.findOne({_id:sample._id})).customer_email,'orders@example.test');
        console.log('PASS reviewed recipient, single simulated provider acceptance and exact preview bytes',bytes.length);
        await page.select('#invoice-paper select','200');
        await page.waitForFunction(()=>{
            const el=document.querySelector('#invoice-paper canvas');
            return Math.abs(el.clientWidth-el.parentElement.clientWidth*2)<=2;
        },{timeout:3000});
        await page.$eval(frame,el=>{el.parentElement.scrollLeft=el.parentElement.scrollWidth;el.parentElement.scrollTop=el.parentElement.scrollHeight*.4;});
        await capture('zoom');
        await page.select('#invoice-paper select','100');
        await press('#invoice-download');
        await visible('#invoice-download:enabled');
        assert.ok(await page.evaluate(()=>window.fileClicks[0][0]===window.previewURL && window.fileClicks[0][1]==='INV-0098.pdf'));
        if(desktop){
            await press('#invoice-print');
            await visible('#invoice-print:enabled');
            assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-print-jobs')),[{kind:'invoice',paperSize:'a5',bytes:bytes.length}]);
            assert.deepEqual(await page.evaluate(()=>electronAPI.preferences.get('test-drawer-events')),[]);
            await capture('submitted');
        }else{
            await press('#invoice-print');
            await visible('#invoice-print:enabled');
            assert.equal(await page.evaluate(()=>window.printPages),1);
        }
        const reopen=async()=>{
            await key('Escape');
            await page.waitForFunction(()=>!document.querySelector('#invoice-paper') &&
                document.activeElement?.id==='invoice-preview-pdf',{timeout:6000});
            await press(open);
            await visible(frame);
        };
        await require('./invoice-link.cjs').exercise({
            page,press,visible,key,capture,desktop,themes,reopen,invoices,sample,files,bytes
        });
        await reopen();
        await openEmail();
        await press(review);
        await visible(send);
        accepted=false;
        await press(send);
        await page.waitForFunction(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('unconfirmed'),{timeout:6000});
        await page.waitForSelector(email+':disabled');
        assert.equal(mails.length,2);
        await capture('email-unknown');
        await reopen();
        configured=false;
        await openEmail();
        await press(review);
        await visible(send);
        if(desktop)await press(send);
        else{await page.focus(send);await key('Enter');}
        await page.waitForFunction(()=>document.querySelector('#invoice-paper [role=status]').textContent.includes('not configured'),{timeout:6000});
        await visible('#invoice-download:enabled');
        assert.equal(mails.length,2);
        await capture('email-unconfigured');
        configured=true;
        await reopen();
        await openEmail();
        await press(review);
        await visible(send);
        await invoices.updateOne({_id:sample._id},{$set:{paid_amount:50,balance:30}});
        await press(send);
        await page.waitForSelector(frame,{hidden:true,timeout:6000});
        assert.equal(mails.length,2);
        await capture('email-stale');
        console.log('PASS no automatic resend after missing acknowledgement, stale invoice refused before transport');
        await invoices.updateOne({_id:sample._id},{$set:{paid_amount:30,balance:50}});
        await reopen();
        await invoices.updateOne({_id:sample._id},{$set:{paid_amount:50,balance:30}});
        await press('#invoice-download');
        await visible('#invoice-download:disabled');
        await page.waitForSelector(frame,{hidden:true});
        await capture('expired');
        assert.equal(await page.evaluate(()=>window.fileClicks.length),1);
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#invoice-paper') &&
            document.activeElement?.id==='invoice-preview-pdf',{timeout:6000});
        await key('Escape');
        await visible(row);
        const items=Array.from({length:34},(_,i)=>({
            item_name:'SKU'+String(i+1).padStart(4,'0')+(i===0?' பால்':''),
            description:i===0?'قهوة عربية':i===9?'பால் '.repeat(980)+'WRAPEND':'',
            qty:1,unit_price:40,line_total:40
        }));
        await invoices.updateOne({_id:sample._id},{$set:{
            customer_name:'மலர் கடை',customer_address:'سوق النور',items,
            subtotal:1360,total:1360,sale_total:1360,balance:1310,notes:'LASTNOTE'
        }});
        await press(row);
        await visible(open);
        await press(open);
        await visible(frame);
        const regional=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await window.previewBytes))));
        if(process.env.PROOF)require('node:fs').writeFileSync(require('node:path').join(process.env.PROOF,desktop?'desktop-regional.pdf':'browser-regional.pdf'),regional);
        const nav='#invoice-paper nav ',back=nav+'button:first-child',next=nav+'button:last-child';
        await visible(back+':disabled');
        const count=Number(await page.$eval(nav+'span',el=>el.textContent.split('/')[1]));
        assert.ok(count>2);
        const labels=[];
        const turn=async(button,number)=>{
            if(desktop)await press(button);
            else{await page.focus(button);await key('Enter');}
            await page.waitForFunction(expected=>document.querySelector('#invoice-paper nav span').textContent===expected,
                {timeout:6000},number+' / '+count);
            assert.ok(await page.$eval(frame,el=>!el.parentElement.scrollTop && !el.parentElement.scrollLeft));
            if(!desktop)assert.ok(await page.$eval(button,el=>document.activeElement===(el.disabled?document.querySelector('#invoice-paper section'):el)));
        };
        for(let i=1;i<=count;i++){
            if(i>1)await turn(next,i);
            const label=await page.$eval(frame,el=>el.getAttribute('aria-label'));
            assert.ok(label.includes('Page '+i+' of '+count));
            labels.push(label);
            if(i===1){
                for(const value of ['மலர் கடை','سوق النور','பால்','قهوة عربية'])assert.ok(label.includes(value),value);
                await capture('regional-first');
                await page.select('#invoice-paper select','200');
                await page.$eval(frame,el=>el.parentElement.scrollTo(150,180));
            }
            if(i===2){
                await capture('regional-next');
                await page.select('#invoice-paper select','100');
            }
        }
        await visible(next+':disabled');
        await capture('regional-last');
        const contents=labels.join(' ');
        for(const item of items)assert.equal(contents.split(item.item_name).length,2,item.item_name);
        for(const value of ['WRAPEND','LASTNOTE','INR 1310.00'])assert.ok(contents.includes(value),value);
        await turn(back,count-1);
        await press('#invoice-print');
        await visible('#invoice-print:enabled');
        if(desktop){
            const jobs=await page.evaluate(()=>electronAPI.preferences.get('test-print-jobs'));
            assert.equal(jobs.length,2);
            assert.deepEqual(jobs[1],{kind:'invoice',paperSize:'a5',bytes:regional.length});
        }else assert.equal(await page.evaluate(()=>window.printPages),count);
        console.log('PASS multilingual preview, navigation and print staging',count,'pages',regional.length,'bytes');
        await key('Escape');
        await page.waitForFunction(()=>!document.querySelector('#invoice-paper') &&
            document.activeElement?.id==='invoice-preview-pdf',{timeout:6000});
        const message='#invoice-preview-message',dialog='#invoice-message';
        const copy=dialog+' > button:last-child',field=dialog+' textarea';
        await page.evaluate(()=>{
            window.copies=[];
            Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
                async writeText(body){
                    if(window.denyCopy)throw Error('Unavailable');
                    window.copies.push(body);
                }
            }});
        });
        const Repository=require('../../../api/src/repositories/invoice.repository');
        const getInvoice=Repository.prototype.getInvoice;
        try{
            Repository.prototype.getInvoice=async()=>({status:false,unavailable:true});
            await press(message);
            await visible(dialog+' > button:nth-last-child(2)');
            assert.ok(await page.$eval(field,el=>el.hidden && !el.value));
            await capture('message-retry');
        }finally{Repository.prototype.getInvoice=getInvoice;}
        await press(dialog+' > button:nth-last-child(2)');
        await visible(field);
        const body=await page.$eval(field,el=>el.value);
        for(const value of ['INV-0098','INR 1360.00','INR 50.00','INR 1310.00','2028-02-29','பால்','SKU0034'])assert.ok(body.includes(value),value);
        assert.doesNotMatch(body,/example.test|Test office|Bay 4|LASTNOTE|PRIVATE|سوق النور|மலர் கடை/);
        assert.deepEqual(await page.evaluate(()=>window.copies),[]);
        if(desktop)await themes('message',[dialog+' h2',field,copy]);
        await capture('message');
        if(desktop)await press(copy);
        else{await page.focus(copy);await key('Enter');}
        await page.waitForFunction(()=>window.copies.length===1,{timeout:6000});
        assert.deepEqual(await page.evaluate(()=>window.copies),[body]);
        await capture('copied');
        await page.evaluate(()=>{window.denyCopy=true;});
        await press(copy);
        await page.waitForFunction(()=>document.activeElement.tagName==='TEXTAREA' &&
            document.activeElement.selectionEnd===document.activeElement.value.length,{timeout:6000});
        await capture('manual');
        await invoices.updateOne({_id:sample._id},{$set:{paid_amount:80,balance:1280}});
        await page.evaluate(()=>{window.denyCopy=false;});
        await press(copy);
        await page.waitForSelector(field,{hidden:true,timeout:6000});
        assert.equal(await page.$eval(field,el=>el.value),'');
        assert.deepEqual(await page.evaluate(()=>window.copies),[body]);
        await capture('message-changed');
        await key('Escape');
        await page.waitForFunction(()=>document.activeElement?.id==='invoice-preview-message',{timeout:6000});
        console.log('PASS reviewed copy, denied clipboard fallback, stale balance refused and focus restored');
        await key('Escape');
        await visible(row);
        await key('Escape');
        assert.equal(await cart(),active);
        assert.equal(await db.collection('sales').countDocuments(),0);
        await press('[aria-label="Decrease Croissant"]');
        assert.deepEqual(errors,[]);
        console.log('PASS current PDF, invoice number, sale, leap date, paid and balance, stale download refused, retained cart',bytes.length);
    }catch(error){
        console.log(await page.evaluate(()=>{
            const el=document.querySelector('#invoice-paper canvas');
            return [el?.clientWidth,el?.parentElement.clientWidth,document.body.innerText.slice(-380)];
        }));
        await capture('failure');
        throw error;
    }finally{files.restore();transport.resolveShopTransport=resolveShopTransport;}
};
