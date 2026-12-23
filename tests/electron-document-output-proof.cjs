'use strict';
// Real Electron rendering + real PDF save handler. No physical printer jobs.
const { app, dialog } = require('electron');
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const output = path.resolve(process.argv[2] || 'document-output-proof');
  fs.mkdirSync(output, { recursive: true });
  const { HardwareManager } = require('../src/hardware-manager');
  const manager = new HardwareManager();
  manager._resolvePrinterName = async () => { throw Error('PDF save must not need a printer'); };
  manager._sendPrintJob = async () => { throw Error('PDF save must not submit paper'); };
  for (const [name, width, height] of [['label',100000,150000], ['a4',210000,297000]]) {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(output, name + '.pdf') });
    const html = '<html><body style="margin:0"><div style="width:420px">TEST DOCUMENT <b style="float:right">7890</b><p>Full product name · variant · Qty 1</p></div></body></html>';
    const result = await manager.printHTML(html, { pageSize:{width,height}, outputMethod:'save-pdf', fitLabelWidth:true, exactPageSize:true });
    assert.equal(result.saved, true, result.error);
    assert.match(fs.readFileSync(path.join(output,name+'.pdf')).subarray(0,5).toString(), /%PDF-/);
  }
  dialog.showSaveDialog = async () => ({canceled:true});
  const cancelled = await manager.printHTML('<p>Cancelled test</p>', {pageSize:'a4',outputMethod:'save-pdf'});
  assert.equal(cancelled.cancelled,true);
  fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,checks:['label PDF','A4 PDF','save without printer','cancel without job']}));
  console.log('PASS: real Electron PDF output; label, A4, no printer needed, cancel without submission.');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
