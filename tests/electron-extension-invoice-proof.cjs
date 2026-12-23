'use strict';
const {app,nativeImage}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
app.disableHardwareAcceleration();app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
 const out=path.resolve(process.argv[2]||'invoice-print-proof');fs.mkdirSync(out,{recursive:true});
 const {renderDesignedReceipt}=require('../src/escpos-unicode');
 const html=process.argv[3]?fs.readFileSync(process.argv[3],'utf8'):'<style>.invoice{width:72mm;font:16px Arial;color:black;background:white}h1{font-size:22px}</style><div class="invoice"><h1>ORDER INVOICE</h1><p>H-TEST-INVOICE</p><p>Full product name · Lemon face wash · 100 ml</p><p>Qty: 1</p><p>HKD 45.00</p><p>END OF INVOICE</p></div>';
 for(const paper of ['80']){
  const bytes=await renderDesignedReceipt(html,paper);
  const strips=require('../src/escpos-preview').parse(bytes).rows.filter(r=>r.kind==='raster');
  assert.ok(strips.length);assert.ok(strips.every(r=>r.wBytes===72));
  fs.writeFileSync(path.join(out,'invoice.escpos'),bytes);
  fs.writeFileSync(path.join(out,'strips.json'),JSON.stringify(strips));
  console.log(JSON.stringify({passed:true,paper,widthDots:576,strips:strips.length,bytes:bytes.length}));
 }
 await assert.rejects(renderDesignedReceipt('<p></p>','80'),/blank/);
 await assert.rejects(renderDesignedReceipt('<article class="rd-document" data-receipt-design="58">Wrong paper</article>','80'),/paper does not match/);
 app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
