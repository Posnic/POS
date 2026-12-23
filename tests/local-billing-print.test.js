'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('saved sales reach the designer without legacy DOM or barcode canvas for every button', () => {
  const source = read('frontend/static/script/js/modules/js/sales_view.js');
  const start = source.indexOf('    printSale: function');
  const end = source.indexOf('    /* Shared by printing', start);
  for (const format of [undefined, 'standard', 'a4']) {
    let sent;
    const data = { sales_id: 'SALE-PK-1', receipt_barcode: true, items: [{ item_name: 'Tea', item_quantity: 1 }], items_total: 200 };
    const p = { sales: { view: { renderSaleDocument() { throw Error('Legacy template must not run'); } } },
      get: (_url, done) => done({ type: 'success', data }),
      receiptDesigner: { printSale: (...args) => { sent = args; } } };
    const chain = { show() { return this; }, html() { return this; } };
    const fn = vm.runInNewContext('({' + source.slice(start, end) + '}).printSale', { PosnicPro: p, $: () => chain });
    fn('id', 'sale', false, format);
    assert.equal(sent[0], data);
    assert.equal(sent[1], format || null);
    assert.equal(p._printTypeOverride, null);
  }
});

function printMethod(render, receiptLog) {
  const source = read('src/hardware-manager.js');
  const start = source.indexOf('  async printHTML(');
  return vm.runInNewContext('({' + source.slice(start, source.indexOf('\n  async getDefaultPrinter', start)) + '}).printHTML', {
    require: name => name === './receipt-log' ? receiptLog : name === './escpos-unicode' ? { renderDesignedReceipt: render } : name === './receipt-fast' ? require('../src/receipt-fast') : require(name),
    console: { error() {}, log() {} },
    Buffer,
    BrowserWindow: function () { throw Error('Must not use driver printing for thermal design'); },
  });
}

test('designed thermal copies use RAW once each, with distinct delivery identities', async () => {
  const calls = [];
  const method = printMethod(async () => Buffer.from('rendered receipt'));
  const ctx = { _resolvePrinterName: async () => 'BC 88AC', sendRawToPrinter: async (...args) => { calls.push(args); return { success: true }; } };
  const result = await method.call(ctx, '<article>Receipt</article>', { thermalRaster: true, pageSize: '80mm', copies: 2 });
  assert.equal(result.success, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], 'BC 88AC');
  assert.notEqual(calls[0][3].jobId, calls[1][3].jobId);
});

test('thermal System Default resolves to the actual default before RAW submission', async () => {
  const calls = [];
  const method = printMethod(async () => Buffer.from('receipt'));
  const ctx = { _resolvePrinterName: async () => '', getDefaultPrinter: async () => ({ name: 'Reception' }),
    sendRawToPrinter: async name => { calls.push(name); return { success: true }; } };
  assert.equal((await method.call(ctx, '', { thermalRaster: true, pageSize: '80mm' })).success, true);
  assert.deepEqual(calls, ['Reception']);
  ctx.getDefaultPrinter = async () => null;
  const failed = await method.call(ctx, '', { thermalRaster: true, pageSize: '80mm' });
  assert.equal(failed.success, false);
  assert.match(failed.error, /Choose a sales receipt printer/);
  assert.equal(calls.length, 1);
});

test('capture-only renders the actual receipt but submits no copies and reports no delivery', async () => {
  const { DiagnosticSession } = require('../src/diagnostic-session');
  const session = new DiagnosticSession(); session.start(); session.setCapture(true);
  let preview, submits = 0, records = 0;
  session.setPreview = html => { preview = html; };
  try {
    const result = await printMethod(async () => Buffer.from('raster'), { record: () => records++ }).call({
      diagnostic: () => session, _resolvePrinterName: async () => 'Counter',
      sendRawToPrinter: async () => { submits++; },
    }, '<article>Tea</article>', { thermalRaster: true, pageSize: '80mm', copies: 3, receiptLog: { saleId: 'CAPTURE' } });
    assert.equal(result.success, false); assert.equal(result.diagnosticOnly, true);
    assert.equal(submits, 0); assert.equal(preview, '<article>Tea</article>');
    assert.equal(records, 0);
    assert.equal(JSON.stringify(session.report()).includes('<article>'), false);
  } finally { session.stop(); }
});

test('render failure submits nothing; uncertain RAW failure never retries through HTML or PDF', async () => {
  let calls = 0;
  const ctx = { _resolvePrinterName: async () => 'Counter', sendRawToPrinter: async () => { calls++; return { success: false, error: 'Acceptance uncertain', retryable: false }; } };
  const opts = { thermalRaster: true, pageSize: '58mm', copies: 3 };
  const blank = await printMethod(async () => { throw Error('Rendered receipt is blank'); }).call(ctx, '', opts);
  assert.equal(blank.success, false); assert.equal(calls, 0);
  const failed = await printMethod(async () => Buffer.from('receipt')).call(ctx, '', opts);
  assert.equal(failed.error, 'Acceptance uncertain'); assert.equal(calls, 1);
});


test('fast mode skips Chromium and submits each copy only once', async () => {
  let calls = 0;
  const method = printMethod(async () => { throw Error('Fast text must not rasterize'); });
  const result = await method.call({ _resolvePrinterName: async () => 'Counter', sendRawToPrinter: async (_printer, bytes) => { calls++; assert.ok(bytes.toString('ascii').includes('Cash Rs. 500.00')); return { success: true }; } }, '', { thermalRaster: true, pageSize: '80mm', copies: 2, fastReceiptLines: ['Cash Rs. 500.00'] });
  assert.equal(result.success, true);
  assert.equal(calls, 2);
});


test('Fast design preserves packed pixels, roll width, strip boundaries and cutter choice', async () => {
  for (const [paper,width] of [['58mm',384],['80mm',576],['112mm',832]]) {
    const calls = [];
    const raw = Buffer.alloc(width / 8 * 257, 0x55);
    const method = printMethod(async () => { throw Error('unexpected fallback'); });
    const ctx = { _resolvePrinterName: async () => 'Till', sendRawToPrinter: async (_,bytes) => { calls.push(bytes); return {success:true}; } };
    const result = await method.call(ctx, '', { thermalRaster:true, pageSize:paper, cut:false,
      fastReceiptDesign:{width,height:257,data:raw.toString('base64')} });
    assert.equal(result.success,true);
    assert.equal(calls.length,1);
    const image = Buffer.from([29,118,48,0,width/8,0,0,1]);
    const start = calls[0].indexOf(image);
    assert.ok(start >= 0);
    assert.deepEqual(calls[0].subarray(start), Buffer.concat([image,raw.subarray(0,width*32),
      Buffer.from([29,118,48,0,width/8,0,1,0]),raw.subarray(width*32)]));
  }
});

test('Fast design falls back before submission on missing, blank, clipped or malformed output', async () => {
  for (const image of [null, {width:576,height:1,data:'bad'}, {width:576,height:4097,data:''},
    {width:576,height:1,data:Buffer.alloc(72).toString('base64')},
    {width:512,height:1,data:Buffer.alloc(64,1).toString('base64')}]) {
    let sent = 0;
    const method = printMethod(async () => Buffer.from('exact'));
    const result = await method.call({ _resolvePrinterName:async () => 'Till',
      sendRawToPrinter:async (_,bytes) => { sent++; assert.equal(bytes.toString(),'exact'); return {success:true}; }
    }, '', {thermalRaster:true,pageSize:'80mm',fastReceiptLines:['old'],fastReceiptDesign:image});
    assert.equal(result.success,true);
    assert.equal(sent,1);
  }
});

test('designer receipts record successful and failed copy outcomes with the bill identity', async () => {
  const records = [];
  const method = printMethod(async () => Buffer.from('receipt'), { record: row => records.push(row) });
  let copies = 0;
  const result = await method.call({ _resolvePrinterName: async () => 'Counter', sendRawToPrinter: async () => ++copies === 1 ? { success: true, jobId: 'a'.repeat(64) } : { success: false, error: 'Printer offline', jobId: 'b'.repeat(64) } }, '', {
    thermalRaster: true, pageSize: '80mm', copies: 2, receiptLog: { saleId: 'TEST-LOG-1', total: 10, title: 'Receipt' }
  });
  assert.equal(result.success, false);
  assert.equal(records.length, 1);
  assert.equal(records[0].saleId, 'TEST-LOG-1');
  assert.equal(records[0].total, 10);
  assert.equal(records[0].printers.length, 2);
  assert.equal(records[0].printers[0].status, 'success');
  assert.equal(records[0].printers[1].reason, 'Printer offline');
  assert.equal(records[0].printers[1].jobId, 'b'.repeat(64));
  assert.ok(records[0].ms >= 0);
});

test('designer render failures are logged and log failures never change print success', async () => {
  const records = [];
  const opts = { thermalRaster: true, pageSize: '80mm', printerName: 'Counter', receiptLog: { saleId: 'TEST-LOG-2' } };
  const ctx = { _resolvePrinterName: async () => 'Counter', sendRawToPrinter: async () => ({ success: true }) };
  const failed = await printMethod(async () => { throw Error('Raster failed'); }, { record: row => records.push(row) }).call(ctx, '', opts);
  assert.equal(failed.success, false);
  assert.equal(records[0].printers[0].reason, 'Raster failed');
  const ok = await printMethod(async () => Buffer.from('receipt'), { record: () => { throw Error('Disk full'); } }).call(ctx, '', opts);
  assert.equal(ok.success, true);
});

test('a later copy throwing preserves both the accepted copy and failure in receipt history', async () => {
  let entry, copies = 0;
  const method = printMethod(async () => Buffer.from('receipt'), { record: row => { entry = row; } });
  const result = await method.call({ _resolvePrinterName: async () => 'Counter', sendRawToPrinter: async () => { if (++copies === 2) throw Error('Queue unavailable'); return { success: true }; } }, '', { thermalRaster: true, pageSize: '80mm', copies: 2, receiptLog: { saleId: 'COPY-FAILURE' } });
  assert.equal(result.success, false);
  assert.deepEqual(Array.from(entry.printers, p => p.status), ['success', 'failed']);
  assert.equal(entry.printers[1].name, 'Counter');
  assert.equal(entry.printers[1].reason, 'Queue unavailable');
});
