const assert=require('node:assert/strict');
const fs=require('node:fs');

module.exports=async function previewPaper(page,{db}){
    assert.match(page.url(),/^http:\/\/(localhost|127\.0\.0\.1):\d+\//);
    const folder=process.env.BOARD||process.env.RECEIPT_PDF_DIR;
    const sales=db.collection('sales'),items=db.collection('items');
    assert.equal(await sales.countDocuments(),0);
    const sample=await items.findOne({name:'Croissant'});
    delete sample._id;
    const records=Array.from({length:24},(_,i)=>{
        const code='8412000000'+String(i+1).padStart(3,'0');
        const name='Roll-'+String(i+1).padStart(2,'0')+' · Café bakery selection';
        return {...sample,name,item_name:name,itemid:code,barcodes:[code]};
    });
    await items.insertMany(records);
    const key=name=>page.keyboard.press(name);
    for(const row of records){
        await page.focus('#product-query');
        await page.keyboard.type(row.itemid);
        await key('Enter');
        await page.waitForFunction(item=>document.querySelector('#kb-save:enabled') &&
            document.querySelector('#product-query').value==='' &&
            document.querySelector('.lines').textContent.includes(item),{timeout:12000},row.name);
    }
    await key('F7');
    await page.waitForSelector('.sandbox-receipt[open]',{visible:true,timeout:15000});
    assert.equal(await sales.countDocuments(),1);
    assert.equal((await sales.findOne({})).sales_total,960);
    for(const width of [1366,320]){
        await page.setViewport({width,height:width===320?568:768});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        assert.equal(await page.$eval('.sandbox-receipt',el=>{
            const btn=el.querySelector('footer .primary');
            return document.activeElement===btn && btn.getBoundingClientRect().bottom<=innerHeight &&
                el.scrollWidth<=el.clientWidth && el.querySelector('section').scrollWidth<=el.querySelector('section').clientWidth;
        }),true);
        await page.screenshot({path:folder+'/paper-'+width+'.png'});
    }
    await page.focus('.sandbox-receipt section');
    await key('End');
    await page.waitForFunction(()=>{
        const region=document.querySelector('.sandbox-receipt section');
        return region.scrollTop>0 && region.scrollTop+region.clientHeight>=region.scrollHeight-1;
    });
    const file=folder+'/paper.pdf';
    await printProof(page,file);
    // Inspect actual printed pages. Screen layout cannot prove header repetition.
    const api=require('node:module').createRequire(require('node:path').resolve(__dirname,'../../../api/package.json'));
    const {PDFParse}=api('pdf-parse');
    const pdf=new PDFParse({data:fs.readFileSync(file)});
    try {
        const {pages}=await pdf.getText();
        assert.ok(pages.length>=2);
        const bill=(await sales.findOne({})).sales_id;
        for(const sheet of pages){
            assert.ok(sheet.text.includes('#'+bill),'Missing receipt number on sheet '+sheet.num);
            assert.match(sheet.text,/Test Bakery · Sandbox/);
            assert.doesNotMatch(sheet.text,/Preview|Sale recorded/);
        }
        const printed=pages.map(sheet=>sheet.text).join('\n');
        assert.deepEqual(printed.match(/Roll-\d+/g),records.map(row=>row.name.slice(0,7)));
        assert.equal(printed.match(/Sale total/g)?.length,1);
        assert.match(pages.at(-1).text,/Sale total\s*₹960[.]00/);
        console.log('STATE verified all item rows and repeated receipt number on',pages.length,'sheets');
    } finally {
        await pdf.destroy();
    }
    await key('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    assert.equal(await sales.countDocuments(),1);
};

// Capture Chromium output during the actual verified Print command only.
// No OS print dialog, drawer command or external printer is used in this test.
async function printProof(page,file,checkPrintedReceipt){
    const hidden=async()=>{
        await page.emulateMediaType('print');
        const visible=await page.$eval('.sandbox-receipt',el=>el.innerText);
        await page.emulateMediaType('screen');
        assert.doesNotMatch(visible,/Croissant|Roll-01|Sandbox Till Sample|Sale saved/);
    };
    await hidden();
    let calls=0;
    await page.exposeFunction('captureVerifiedReceipt',async()=>{
        calls++;
        await page.emulateMediaType('print');
        const metrics=await page.$eval('.sandbox-receipt',el=>({
            clipped:[document.body,el,...el.querySelectorAll('*')].filter(n=>n.scrollHeight>n.clientHeight+1 &&
                ['auto','scroll','hidden','clip'].includes(getComputedStyle(n).overflowY)).map(n=>n.tagName),
            outline:getComputedStyle(el.querySelector('section')).outlineStyle,
            showFooter:getComputedStyle(el.querySelector('footer')).display!=='none'
        }));
        console.log('STATE paper layout',JSON.stringify(metrics));
        assert.match(await page.$eval('.sandbox-receipt',el=>el.innerText),/Croissant|Roll-01/);
        if(checkPrintedReceipt)await checkPrintedReceipt();
        if(file && typeof page.pdf==='function')await page.pdf({path:file,format:'A5',printBackground:true});
        await page.emulateMediaType('screen');
        assert.deepEqual(metrics,{clipped:[],outline:'none',showFooter:false});
    });
    await page.evaluate(()=>{
        window.oldPrint=window.print;
        window.print=async()=>{
            try{await window.captureVerifiedReceipt();window.proof='printed';}
            catch(e){window.proof=e.message;}
        };
    });
    // Changing media hides the footer and can move focus out of the dialog.
    await page.focus('.sandbox-receipt footer .primary');
    await page.keyboard.down('Control');
    await page.keyboard.press('p');
    await page.keyboard.up('Control');
    await page.waitForFunction(()=>window.proof && !document.querySelector('.sandbox-receipt footer .primary').disabled,{timeout:12000});
    assert.equal(await page.evaluate(()=>window.proof),'printed');
    assert.equal(calls,1);
    await hidden();
    await page.evaluate(()=>{window.print=window.oldPrint;delete window.oldPrint;delete window.proof;});
}
module.exports.printProof=printProof;
