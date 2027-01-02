'use strict';
// Run with Electron; renders through the actual HardwareManager print path.
// Intercepts only printer submission so this test never prints customer paper.
const {app}=require('electron');
const fs=require('fs');
const path=require('path');
const assert=require('node:assert/strict');
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const {HardwareManager}=require('../src/hardware-manager');
  const output=path.resolve(process.argv[2]||'label-print-proof');
  fs.mkdirSync(output,{recursive:true});
  const manager=new HardwareManager();
  manager._resolvePrinterName=async name=>name;
  const results=[];
  manager._sendPrintJob=async(win,options)=>{
    assert.equal(options.deviceName,'Test label printer');
    assert.deepEqual(options.pageSize,{width:100000,height:150000});
    const bounds=await win.webContents.executeJavaScript(`(()=>{const last=document.querySelector('#last-digits').getBoundingClientRect();return {right:last.right,width:document.documentElement.clientWidth,zoom:getComputedStyle(document.body).zoom,text:document.body.innerText}})()`);
    assert.ok(bounds.right<=options.pageSize.width/25400*96+1,JSON.stringify(bounds));
    assert.match(bounds.text,/7890/);
    const pdf=await win.webContents.printToPDF({pageSize:{width:100000/25400,height:150000/25400},preferCSSPageSize:true,printBackground:true,margins:{top:0,bottom:0,left:0,right:0}});
    fs.writeFileSync(path.join(output,'label-'+results.length+'.pdf'),pdf);
    fs.writeFileSync(path.join(output,'label-'+results.length+'.png'),(await win.webContents.capturePage()).toPNG());
    results.push({options,bounds,pdfBytes:pdf.length});
    return {success:true};
  };
  for(const width of [420,340]) {
    const html='<!doctype html><html><head><style>@page{size:100mm 150mm;margin:0}html,body{margin:0;padding:0}.label{width:'+width+'px;height:480px;border:1px solid black;box-sizing:border-box}#last-digits{float:right;font-size:26px}</style></head><body><div class="label">TEST WAYBILL <span id="last-digits">7890</span><p>Full label right edge must remain visible.</p></div></body></html>';
    const result=await manager.printHTML(html,{printerName:'Test label printer',pageSize:{width:100000,height:150000},fitLabelWidth:true,exactPageSize:true,silent:true});
    assert.equal(result.success,true,result.error);
  }
  assert.ok(Number(results[0].bounds.zoom)<1);
  assert.equal(Number(results[1].bounds.zoom),1,'narrow labels must not be enlarged');
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify(results,null,2));
  console.log('PASS: actual Electron label renderer; wide and narrow labels; last four digits inside paper.');
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
