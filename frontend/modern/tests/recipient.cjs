const assert=require('node:assert/strict');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));
module.exports=async function recipient(page,{db}){
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch);
    const records=db.collection('sales');
    assert.equal(await records.countDocuments(),0);
    const fixture={branch_id:branch._id,license:branch.license,sales_id:'T-0304',number_of_items:2,
        customer_name:'Lea + Co.',payment_mode:'Cash',sales_total:180,sales_sub_total:200,discount:20,
        payment_status:'Paid',sale_process:'Add',date:new Date(),tax:0,partial_balance:0,payment_pending:0,
        items:[{item_name:'Croissant',item_quantity:2,item_price:40},{item_name:'Café latte · 350 ml',item_quantity:1,item_price:120}].map(item=>({...item,tax:0,tax_type:'exclusive'}))};
    await db.collection('branches').updateOne({_id:branch._id},{$set:{currency_type:'₹',store_address:'12 Market Street',store_email:'test@example.invalid',store_telephone:'0000',time_zone:'Asia/Kolkata',logo:'store.png'}});
    const {insertedId}=await records.insertOne(fixture);
    const id=api('./src/utils/encryption').generateEncryptedId(String(insertedId));
    assert.ok(id);
    const start=origin+'/public/customersMailPrint.html';
    await page.setViewport({width:390,height:844});
    let demoRequests=0;
    page.on('request',r=>{if(new URL(r.url()).pathname==='/items/demo/status') demoRequests++;});
    const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/getCustomerPrint',{timeout:15000}).then(r=>r.status(),()=>0);
    await page.goto(start+'?id='+encodeURIComponent(id),{waitUntil:'domcontentloaded'});
    assert.equal(await result,200);
    await page.waitForSelector('#downloadPDF:enabled',{visible:true,timeout:7000});
    await page.evaluate(()=>window.PosnicPro.commonDate());
    assert.equal(demoRequests,0);
    assert.equal(await page.$$eval('#customer_item_list tbody tr',rows=>rows.length),2);
    assert.equal(await page.$eval('.customer_total_view',el=>el.textContent.replace(/\s/g,'')),'₹180.00');
    for(const width of [390,320,1366]){
        await page.setViewport({width,height:844});
        assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth &&
            document.querySelector('.receipt').offsetWidth>=Math.min(290,innerWidth-24) &&
            [...document.querySelectorAll('#customer_item_list td:last-child')].every(el=>el.scrollWidth<=el.clientWidth && el.offsetHeight<55)),true);
        assert.ok(await page.$eval('#canvasTarget',el=>{
            const rect=el.getBoundingClientRect();
            const parent=el.parentElement.getBoundingClientRect();
            return rect.width>0 && Math.abs(rect.left+rect.right-parent.left-parent.right)<2;
        }),'Short barcode should be centred at '+width);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/receipt-'+width+'.png',fullPage:true});
    }
    // A long Code 128 value must keep both quiet zones and stay centred.
    await page.evaluate(()=>{
        const render=window.PosnicPro.customermail.renderBarcode;
        render('T-ABCDEFGHIJKLMNOPQRSTUVWXYZ-123456789');
    });
    assert.ok(await page.$eval('#canvasTarget',el=>{
        const rect=el.getBoundingClientRect();
        const row=el.getContext('2d').getImageData(0,10,el.width,1).data;
        const dark=Array.from({length:el.width},(_,i)=>row[i*4]<128 && row[i*4+3]>0);
        return el.width>300 && rect.width>0 && rect.width<=el.parentNode.clientWidth &&
            Math.abs(rect.left+rect.width/2-el.parentNode.getBoundingClientRect().left-el.parentNode.clientWidth/2)<2 &&
            dark.indexOf(true)===20 && dark.lastIndexOf(true)===el.width-21;
    }));
    await page.evaluate(()=>window.PosnicPro.customermail.renderBarcode('無'));
    assert.ok(await page.$eval('#canvasTarget',el=>!el.offsetHeight));
    await page.evaluate(()=>window.PosnicPro.customermail.renderBarcode('T-0304'));
    assert.ok(await page.$eval('#canvasTarget',el=>el.offsetHeight>0 && el.width===242 && el.height<80));
    // Capture the actual generated document without invoking the OS download dialog.
    await page.evaluate(()=>{
        const Original=window.jspdf.jsPDF;
        window.jspdf.jsPDF=function(options){
            const pdf=new Original(options);
            const addImage=pdf.addImage;
            pdf.addImage=function(...args){
                const [x,y,w,h]=args.slice(2,6);
                const size=pdf.internal.pageSize;
                window.margins=[x,y,size.getWidth()-x-w,size.getHeight()-y-h];
                return addImage.apply(this,args);
            };
            pdf.save=name=>{window.captured={name,width:pdf.internal.pageSize.getWidth(),height:pdf.internal.pageSize.getHeight(),margins:window.margins,
                pages:pdf.getNumberOfPages(),data:pdf.output('datauristring').split(',')[1]};};
            return pdf;
        };
    });
    let bytes,paperHeight;
    for(const width of [1366,320]){
        await page.setViewport({width,height:844});
        if(width===320){
            // Fail one download then retry from the keyboard, without reloading the sale.
            await page.evaluate(()=>{
                const Pdf=window.jspdf.jsPDF;
                window.jspdf.jsPDF=function(){window.jspdf.jsPDF=Pdf;throw new Error('Unavailable');};
                window.captured=null;
            });
            await page.click('#downloadPDF');
            await page.waitForSelector('#pdf-error',{visible:true});
            assert.ok(await page.$eval('#downloadPDF',el=>!el.disabled));
            await page.focus('#downloadPDF');
            await page.keyboard.press('Enter');
        }else await page.click('#downloadPDF');
        await page.waitForFunction(()=>window.captured || !document.querySelector('#pdf-error').hidden);
        const captured=await page.evaluate(()=>window.captured);
        assert.equal(captured?.name,'T-0304.pdf');
        assert.equal(captured.pages,1);
        assert.ok(Math.abs(captured.width-80)<0.01);
        assert.ok(captured.margins.every(mm=>Math.abs(mm-4)<0.01));
        if(width===1366)paperHeight=captured.height;
        assert.ok(Math.abs(captured.height-paperHeight)<0.1,'Paper length changed with screen width');
        assert.equal(await page.evaluate(()=>innerWidth),width);
        const file=Buffer.from(captured.data,'base64');
        bytes=file.length;
        assert.ok(bytes>10000 && bytes<1000000,'Unexpected two-item PDF size');
        assert.equal(file.subarray(0,5).toString(),'%PDF-');
        const folder=process.env.BOARD || process.env.RECEIPT_PDF_DIR;
        if(folder)require('node:fs').writeFileSync(folder+(width===320?'/receipt-320.pdf':'/receipt.pdf'),file);
    }
    if(process.argv.includes('--long-receipt')){
        const items=Array.from({length:96},(_,i)=>({...fixture.items[0],item_quantity:1,item_price:2,
            item_name:'SKU'+String(i+1).padStart(3,'0')+' · Café collection — artisan bread and pastry selection'}));
        await records.updateOne({_id:insertedId},{$set:{items,number_of_items:items.length,
            sales_total:192,sales_sub_total:192,discount:0}});
        await page.setViewport({width:320,height:844});
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForSelector('#downloadPDF:enabled',{visible:true,timeout:15000});
        await page.evaluate(()=>{
            const render=window.html2canvas,Original=window.jspdf.jsPDF;
            window.sections=[];
            window.html2canvas=async (element,options)=>{
                const canvas=await render(element,{...options,onclone:async(doc,clone)=>{
                    await options.onclone?.(doc,clone);
                    const visible=el=>el?.getBoundingClientRect().height>0;
                    window.sections.push({
                        rows:[...clone.querySelectorAll('tbody tr')].filter(visible).map(tr=>tr.cells[0].textContent.trim().slice(0,6)),
                        number:visible(clone.querySelector('.sales_id')),columns:visible(clone.querySelector('thead')),
                        total:visible(clone.querySelector('.customer_total_view')),
                        barcode:visible(clone.querySelector('#canvasTarget')),
                        height:clone.getBoundingClientRect().height
                    });
                }});
                return canvas;
            };
            window.jspdf.jsPDF=function(options){
                const pdf=new Original(options);
                const label=pdf.text,labels=[];
                pdf.text=function(text,...args){
                    labels.push([pdf.internal.getCurrentPageInfo().pageNumber,text]);
                    return label.call(this,text,...args);
                };
                pdf.save=()=>{window.longPDF={labels,pages:pdf.getNumberOfPages(),data:pdf.output('datauristring').split(',')[1]};};
                return pdf;
            };
        });
        await page.focus('#downloadPDF');
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>window.longPDF || !document.querySelector('#pdf-error').hidden,{timeout:60000});
        const {sections,longPDF}=await page.evaluate(()=>({sections:window.sections,longPDF:window.longPDF}));
        console.log('STATE long receipt',JSON.stringify(sections.map(s=>[s.rows.length,s.height,s.total,s.barcode])));
        assert.ok(longPDF?.pages>1 && longPDF.pages===sections.length);
        assert.deepEqual(longPDF.labels,sections.map((_,i)=>[i+1,(i+1)+' / '+sections.length]));
        assert.deepEqual(sections.flatMap(s=>s.rows),items.map(i=>i.item_name.slice(0,6)));
        for(const [index,section] of sections.entries()){
            assert.ok(section.number && section.columns && section.rows.length && section.height<=2400);
            assert.equal(section.total,index===sections.length-1);
            assert.equal(section.barcode,section.total);
        }
        assert.equal(await page.$$eval('#customer_item_list tbody tr',rows=>rows.length),items.length);
        assert.equal(await page.evaluate(()=>innerWidth),320);
        require('node:fs').writeFileSync((process.env.BOARD || process.env.RECEIPT_PDF_DIR)+'/receipt-long.pdf',
            Buffer.from(longPDF.data,'base64'));
    }
    // Interrupt one receipt read. Retry must re-read the same link without a write.
    let interrupt=true;
    const intercept=r=>{
        if (r.isInterceptResolutionHandled()) return;
        if (interrupt && new URL(r.url()).pathname==='/sales/getCustomerPrint') {
            interrupt=false;
            return r.abort('failed');
        }
        return r.continue();
    };
    await page.setRequestInterception(true);
    page.on('request',intercept);
    try {
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForSelector('#receipt-error',{visible:true,timeout:8000});
        assert.ok(await page.$eval('#downloadPDF',el=>el.disabled));
        await page.focus('#receipt-error button');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
        await page.waitForSelector('#downloadPDF:enabled',{visible:true,timeout:8000});
        assert.equal(await page.$eval('.sales_id',el=>el.innerText),'T-0304');
    } finally {
        await page.setRequestInterception(false);
        page.off('request',intercept);
    }
    // Reopen synthetic records with their original currency while the branch uses rupees.
    for(const [code,digits,amount,expected] of [['KWD',3,1.235,'KWD1.235'],['JPY',0,125,'JPY125']]){
        await records.updateOne({_id:insertedId},{$set:{
            currencyCode:code,currencyDigits:digits,sales_total:amount,sales_sub_total:amount,
            discount:0,number_of_items:1,items:[{...fixture.items[1],item_price:amount}]
        }});
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForSelector('#downloadPDF:enabled',{visible:true,timeout:8000});
        for(const selector of ['.customer_total_view','.customer_subtotal_view','#customer_item_list tbody td:last-child']){
            assert.equal(await page.$eval(selector,el=>el.textContent.replace(/\s/g,'')),expected);
        }
    }
    const weight=125.75;
    const unitPrice=9876;
    const total=unitPrice*weight;
    await records.updateOne({_id:insertedId},{$set:{
        currencyCode:'KWD',currencyDigits:3,sales_total:total,sales_sub_total:total,
        items:[{...fixture.items[0],item_name:'Roasted coffee beans 1 kg',item_quantity:weight,item_price:unitPrice}]
    }});
    await page.reload({waitUntil:'domcontentloaded'});
    await page.waitForSelector('#downloadPDF:enabled',{visible:true,timeout:8000});
    for(const width of [320,390,1366]){
        await page.setViewport({width,height:844});
        const result=await page.evaluate(()=>{
            const cells=[...document.querySelectorAll('#customer_item_list tbody td')].slice(1);
            const numbers=[...cells,document.querySelector('.customer_total_view')];
            return {fit:document.body.scrollWidth<=innerWidth && numbers.every(el=>{
                const range=document.createRange();
                range.selectNodeContents(el);
                return range.getClientRects().length===1 && el.scrollWidth<=el.clientWidth;
            }),values:numbers.map(el=>el.textContent.replace(/\s/g,''))};
        });
        const amount='KWD'+total.toFixed(3);
        assert.deepEqual(result,{fit:true,values:['125.75',amount,amount]},'Weighted sale at '+width);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/weighted-'+width+'.png',fullPage:true});
    }
    console.log('STATE weighted quantity and seven-digit KWD price fit at 320/390/1366');
    console.log('STATE KWD 1.235 and JPY 125 preserved after outlet change');
    await page.goto(start,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#receipt-error',{visible:true});
    assert.ok(await page.$eval('#downloadPDF',el=>el.disabled && !el.offsetWidth));
    assert.equal(await records.countDocuments(),1);
    console.log('STATE receipt 200 two rows ₹180 widths 390/320/1366, PDF bytes',bytes,'missing link blocked, keyboard retry recovered');
};
