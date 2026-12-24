'use strict';
const { app, BrowserWindow } = require('electron');
const { fitDocument, prepareDocument } = require('../src/receipt-page-layout');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const out = path.resolve(process.argv[2]);
  fs.mkdirSync(out, { recursive: true });
  const sample = '<style>.invoice{width:72mm;margin:auto;overflow-wrap:anywhere}</style>' +
    '<div class="invoice">Order ABC-1234567890<br>Complete product name with variant' +
    '<p style="text-align:right">HKD 71.00</p>End of invoice</div>';
  const html = process.argv[3] ? fs.readFileSync(process.argv[3], 'utf8') : sample;
  const win = new BrowserWindow({ show: false, useContentSize: true, width: 302, height: 600,
    webPreferences: { sandbox: true } });
  for (const roll of ['80', '58', '100', '112']) {
    const width = { 80: 72, 58: 48, 100: 100, 112: 104 }[roll];
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent("<!doctype html><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'\">" + html +
      '<style>@page{size:' + roll + 'mm 1000mm;margin:0}html,body{margin:0;padding:0}</style>'));
    const result = await win.webContents.executeJavaScript(`(async () => {
      await (${prepareDocument})(document, false);
      const measure = () => document.querySelector('.invoice').getBoundingClientRect().toJSON();
      const before = measure();
      const paper = (${fitDocument})(document, {roll:'${roll}'});
      return {before, paper, after:measure()};
    })()`);
    const { paper, before, after } = result;
    assert.equal(paper.width, width * 1000);
    assert.ok(paper.height > 0 && paper.height < 1000000);
    if (roll === '80') assert.ok(before.left > 1 && after.left < 1);
    assert.ok(after.left >= 0 && after.right <= width * 96 / 25.4 + 0.1);
    assert.ok(after.bottom <= paper.height * 96 / 25400);
    const pdf = await win.webContents.printToPDF({
      pageSize: { width: paper.width / 25400, height: paper.height / 25400 },
      printBackground: true, margins: {top:0, left:0, bottom:0, right:0}
    });
    fs.writeFileSync(path.join(out, roll + '.pdf'), pdf);
    console.log(roll, paper, before.left, after.left, after.right);
  }
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
