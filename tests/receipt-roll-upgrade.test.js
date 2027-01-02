'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { saleDocument, shortRollForm } = require('../src/receipt-media');
const { renderFastReceipt } = require('../src/receipt-fast');
const { createSpooler } = require('../src/windows-spooler');

test('wide legacy receipt keeps the four columns together and escapes item names', () => {
  for (const paper of ['58','80','112']) {
    const html = saleDocument({storeName:'Test',currency:'£',items:[
      {name:'Tape <test>',qty:2,rate:1,amount:2}],total:2}, paper);
    const dom = new JSDOM(html);
    const doc = dom.window.document;
    assert.equal(doc.querySelectorAll('thead tr').length, paper === '58' ? 2 : 1);
    assert.equal(doc.querySelectorAll('tbody tr').length, paper === '58' ? 2 : 1);
    assert.equal(doc.querySelector('td.name').textContent,'Tape <test>');
    assert.match(doc.body.textContent,/£2\.00/);
    dom.window.close();
  }
});
test('33 mm Windows form would cut a 94 mm PDF but a long roll fits', () => {
  for (const [height,short] of [[33,true],[94,false],[297,false],[0,false],[undefined,false]]) {
    assert.equal(shortRollForm({paperHeightMm:height},{height:94000}),short);
  }
});
test('fast receipts keep native proportions, legible leading and aligned amounts', () => {
  for (const [paper, width] of [['58',32], ['80',45], ['112',69]]) {
    const line = 'TOTAL GBP'.padEnd(width - 4) + '4.50';
    const bytes = renderFastReceipt(['Shop', 'Tea', line], paper, [0,2]);
    assert.ok(bytes.includes(Buffer.from([29,33,0,27,51,36])));
    assert.equal(bytes.indexOf(Buffer.from([29,33,1])), -1);
    const on = Buffer.from([27,69,1]), off = Buffer.from([27,69,0]);
    assert.ok(bytes.includes(Buffer.concat([on, Buffer.from('Shop\n'), off,
      Buffer.from('Tea\n'), on, Buffer.from(line+'\n'), off, Buffer.from([27,50])])));
    assert.equal(bytes.indexOf(Buffer.from([27,112])), -1);
  }
});
test('early observation requires an exact Windows job and releases the watcher', async () => {
  for (const [document,status,expected] of [['named','Printing','spooled'],['other','Printing','unknown'],['named','Error','blocked']]) {
    let closed=false, submitted=0;
    const service=createSpooler({platform:'win32',timeoutMs:0,delay:async()=>{},
      inspect:async()=>({present:true,jobs:[]}),
      watch:()=>({started:Promise.resolve(),observed:Promise.resolve({id:42,document,status}),close:()=>{closed=true;}})});
    const result=await service.submit({printerName:'Test',documentName:'named',observe:true,
      submit:async()=>{submitted++;return {success:true};}});
    assert.equal(result.state,expected);
    assert.equal(result.retryable,false);
    assert.equal(submitted,1);
    assert.ok(closed);
  }
});
