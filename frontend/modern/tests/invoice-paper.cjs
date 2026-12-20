'use strict';
const assert=require('node:assert/strict');

exports.exercise=async({page,db,capture,key,errors,desktop})=>{
    const invoices=db.collection('invoices');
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
        await invoices.updateOne({_id:sample._id},{$set:{paid_amount:50,balance:30}});
        await press('#invoice-download');
        await visible('#invoice-download:disabled');
        await page.waitForSelector(frame,{hidden:true});
        await capture('expired');
        assert.equal(await page.evaluate(()=>window.fileClicks.length),1);
        await key('Escape');
        await visible(open);
        await key('Escape');
        await rows(1);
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
    }
};
