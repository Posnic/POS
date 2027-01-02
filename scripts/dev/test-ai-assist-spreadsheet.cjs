'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const {Workbook}=require('../../api/node_modules/exceljs');

async function main(){
  const root=path.resolve(__dirname,'../../frontend');
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge'});
  try{
    const page=await browser.newPage();
    await page.setContent('<main></main>');
    await page.evaluate(()=>{
      window.calls=[];
      window.PosnicPro={local:{get:()=>null},request(options,ok){
        const route=options.url.split('/').slice(1).join('/');
        if(route==='access')return ok({type:'success',data:{cloud:true,mode:options.data?JSON.parse(options.data).mode:'ask'}});
        const payload=JSON.parse(options.data);window.calls.push({route,payload});
        if(window.rejectStale&&route.endsWith('/confirm')){
          window.rejectStale=false;
          return ok({type:'error',code:'stale_price_review',message:'Catalog changed. Review the file again.'});
        }
        ok({type:'success',data:route==='files/preview'?{kind:payload.extension==='png'?'photo':'prices',review:'fixture',answer:'Review ready'}:{answer:'Updated'}});
      }};
    });
    for(const file of ['static/script/js/jquery.min.js','node_modules/jszip/dist/jszip.min.js','static/script/js/core/ai-assist-widget.js'])
      await page.addScriptTag({path:path.join(root,file)});
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    await click('Open AI Assist');
    async function chooseMode(id){
      await page.locator('[data-picker=access]').click();
      await page.locator('.assist-picker-row').filter({has:page.getByText(id==='ask'?'Ask before changes':'Read only',{exact:true})}).click();
    }
    const picker=page.locator('#ai-assist-chat input[type=file]');
    async function upload(name,buffer){
      const remove=page.getByRole('button',{name:'Remove attachment'});
      if(await remove.count())await remove.click();
      await picker.setInputFiles({name,mimeType:'application/octet-stream',buffer});
      await page.getByText(name,{exact:true}).waitFor();
    }
    const cases=[];
    const csv='\uFEFFprivate,selling_price,itemid\r\n"confidential, two\r\nlines and ""quotes""",70,00123\r\n';
    cases.push(['retail.csv',Buffer.from(csv)]);
    const book=new Workbook(), sheet=book.addWorksheet('Prices');
    sheet.getCell('A1').value='private';sheet.getCell('D1').value='selling_price';sheet.getCell('F1').value='itemid';
    sheet.getCell('A2').value={formula:'1+1',result:2};sheet.getCell('D2').value=70;sheet.getCell('F2').value='00123';
    book.creator='private author';cases.push(['retail.xlsx',Buffer.from(await book.xlsx.writeBuffer())]);
    for(const [idx,[name,buffer]] of cases.entries()){
      await upload(name,buffer);
      await click('Review SKU and selling price only');
      await page.waitForFunction(n=>calls.filter(c=>c.route==='files/preview').length===n,idx+1);
      const posted=await page.evaluate(()=>window.calls.filter(c=>c.route==='files/preview'));
      assert.equal(posted.length,idx+1);
      assert.equal(posted.at(-1).payload.extension,'csv');
      assert.equal(Buffer.from(posted.at(-1).payload.data,'base64').toString('utf8'),'"itemid","selling_price"\r\n"00123","70"');
      assert.equal(await page.evaluate(()=>calls.filter(c=>c.route.endsWith('/confirm')).length),idx);
      const approve=page.getByRole('button',{name:'Approve price updates',exact:true}).last();
      await chooseMode('read');
      assert.equal(await approve.isDisabled(),true);
      await approve.dispatchEvent('click');
      assert.equal(await page.evaluate(()=>calls.filter(c=>c.route.endsWith('/confirm')).length),idx);
      await chooseMode('ask');
      await approve.click();
      await chooseMode('read');
      await chooseMode('ask');
      assert.equal(await approve.count(),0);
      assert.equal(await page.evaluate(()=>calls.filter(c=>c.route.endsWith('/confirm')).length),idx+1);
    }
    sheet.getCell('D2').value={formula:'35*2',result:70};
    await upload('formula.xlsx',Buffer.from(await book.xlsx.writeBuffer()));
    await click('Review SKU and selling price only');
    await page.getByText(/Paste values in the selected columns/).waitFor();
    book.addWorksheet('Private');
    await upload('two-sheets.xlsx',Buffer.from(await book.xlsx.writeBuffer()));
    await page.getByText(/For import, use one worksheet/).waitFor();
    assert.equal(await page.getByRole('button',{name:'Review SKU and selling price only'}).count(),0);
    assert.equal(await page.evaluate(()=>calls.length),4);
    const fields='name itemid barcode_id category_name supplier_name discount_amount discount_percentage hsncode hsndescription tax_name tax tax_type mrp_price company_price selling_price available_quantity unit sort_order'.split(' ');
    const values=fields.map(key=>({name:'Cola, "Diet"',itemid:'0009',selling_price:'75'})[key]||'');
    const quote=s=>'"'+s.replace(/"/g,'""')+'"';
    await upload('catalog.csv',Buffer.from([...fields,'private memo'].join(',')+'\r\n'+[...values,'internal'].map(quote).join(',')));
    await click('Review 18 item import columns');
    await page.waitForFunction(()=>calls.length===5);
    const full=await page.evaluate(()=>atob(calls.at(-1).payload.data));
    assert.equal(full,fields.map(quote).join(',')+'\r\n'+values.map(quote).join(','));
    await click('Remove attachment');
    assert.equal(await page.getByRole('button',{name:'Approve price updates'}).count(),0);
    const sparse=new Workbook(),prices=sparse.addWorksheet('Prices');
    prices.getRow(1).values=['itemid','selling_price'];
    prices.getRow(19).values=['0007',70];
    await upload('sparse.xlsx',Buffer.from(await sparse.xlsx.writeBuffer()));
    await click('Review SKU and selling price only');
    await page.waitForFunction(()=>calls.length===6);
    assert.deepEqual(await page.evaluate(()=>calls.at(-1).payload.rowNumbers),[19]);
    await page.evaluate(()=>{window.rejectStale=true;});
    await click('Approve price updates');
    await page.getByText('Catalog changed. Review the file again.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Approve price updates',exact:true}).count(),0);
    await click('Review SKU and selling price only');
    await page.getByRole('button',{name:'Approve price updates',exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>calls.slice(-3).map(c=>c.route)),['files/preview','files/fixture/confirm','files/preview']);
    await chooseMode('read');
    await upload('item.png',await page.screenshot({clip:{x:0,y:0,width:12,height:12}}));
    const submitPhoto=page.getByRole('button',{name:'Send photo to POS for review'});
    assert.equal(await submitPhoto.isVisible(),false);
    await page.getByText('Use as item photo',{exact:true}).click();
    await submitPhoto.waitFor();
    const beforePhoto=await page.evaluate(()=>calls.length);
    assert.equal(await submitPhoto.isDisabled(),true);
    await submitPhoto.dispatchEvent('click');
    assert.equal(await page.evaluate(()=>calls.length),beforePhoto);
    await chooseMode('ask');
    assert.equal(await submitPhoto.isDisabled(),true);
    await page.getByLabel('Item name or SKU').fill('00123');
    await submitPhoto.click();
    const approvePhoto=page.getByRole('button',{name:'Approve photo'});
    await approvePhoto.waitFor();
    await chooseMode('read');
    assert.equal(await approvePhoto.isDisabled(),true);
    await chooseMode('ask');
    await approvePhoto.click();
    assert.equal(await page.evaluate(()=>calls.length),beforePhoto+2);
    for(const prefix of ['','sep=;\r\n']){
      await upload('regional.csv',Buffer.from(prefix+'itemid;selling_price;"internal;note"\r\n0007;70,50;"private, note"'));
      await click('Review SKU and selling price only');
      await page.getByRole('button',{name:'Approve price updates',exact:true}).last().waitFor();
      const encoded=await page.evaluate(()=>calls.at(-1).payload.data);
      assert.equal(Buffer.from(encoded,'base64').toString(),'"itemid","selling_price"\r\n"0007","70.50"');
    }
    const beforeInvalid=await page.evaluate(()=>calls.length);
    await upload('ambiguous.csv',Buffer.from('itemid;selling_price\n0007;1,234'));
    await click('Review SKU and selling price only');
    await page.getByText(/without thousands separators/).waitFor();
    await click('Remove attachment');
    await picker.setInputFiles({name:'extra.csv',mimeType:'text/csv',buffer:Buffer.from('itemid,selling_price\n0007,70,50')});
    await page.getByText(/more columns than its header/).waitFor();
    assert.equal(await page.evaluate(()=>calls.length),beforeInvalid);
    console.log('Verified local CSV and XLSX price-column selection, leading-zero SKUs, explicit approval, formulas and multi-sheet handling.');
  }finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
