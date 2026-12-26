'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/hardware-manager.js'), 'utf8');
const method = source.slice(source.indexOf('  async printHTML('), source.indexOf('  async getDefaultPrinter('));

function setup(defaultPrinter = 'Microsoft Print to PDF') {
  const fits = [], windows = [], saved = [], jobs = [];
  const bytes = Buffer.from('%PDF-rendered-purchase');
  let finish;
  const dialog = new Promise(resolve => { finish = resolve; });
  const context = {
    Buffer, console, Date,
    BrowserWindow: class {
      constructor() {
        windows.push(this);
        this.webContents = {
          executeJavaScript: async script => vm.runInNewContext(script, { document: {}, fits }),
          printToPDF: async () => bytes,
        };
      }
      async loadURL() {}
      isDestroyed() { return !!this.destroyed; }
      destroy() { this.destroyed = true; }
    },
    hardenPrintWindow() {}, prepareDocument: function () {},
    fitDocument: function (_doc, options) {
      fits.push(options);
      return { width: 72000, height: 86000 };
    },
    require: name => {
      assert.equal(name, './print-pdf');
      return { printPdfDocument: async (pdf, options) => { saved.push({ pdf, options }); return dialog; } };
    },
  };
  const manager = vm.runInNewContext('({' + method + '})', context);
  Object.assign(manager, {
    _resolvePrintRoute: () => ({ url: 'http://localhost/print', secure: true }),
    _resolvePrinterName: async name => name || '',
    getDefaultPrinter: async () => ({ name: defaultPrinter }),
    _waitForPrintPage: async () => {},
    _sendPrintJob: async (_window, options) => { jobs.push(options); return { success: true }; },
  });
  return { manager, fits, windows, saved, jobs, bytes, finish };
}

for (const explicit of [true, false]) {
  test(`PDF printer ${explicit ? 'selected' : 'default'} saves rendered bytes and waits for the filename`, async () => {
    const s = setup();
    const pending = s.manager.printHTML('<p>Purchase 0007/HK-2026</p>', explicit ? { printerName: 'Microsoft Print to PDF' } : {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(s.saved.length, 1);
    assert.equal(s.saved[0].pdf, s.bytes);
    assert.equal(s.saved[0].options.method, 'save-pdf');
    assert.equal(s.jobs.length, 0);
    assert.equal(s.windows[0].isDestroyed(), false);
    s.finish({ success: true, saved: true });
    assert.equal((await pending).saved, true);
    assert.equal(s.windows[0].isDestroyed(), true);
  });
}

test('cancelling the PDF save does not submit or retry a print job', async () => {
  const s = setup();
  s.finish({ cancelled: true });
  assert.equal((await s.manager.printHTML('<p>Purchase</p>')).cancelled, true);
  assert.equal(s.jobs.length, 0);
});

test('physical printers retain Windows spooler verification', async () => {
  const s = setup('Office printer');
  assert.equal((await s.manager.printHTML('<p>Purchase</p>')).success, true);
  assert.equal(s.jobs.length, 1);
  assert.equal(s.saved.length, 0);
});

for (const [name, defaultPrinter, destination, file] of [
  ['default PDF', 'Microsoft Print to PDF', {}, true],
  ['selected PDF', 'Counter', { printerName: 'Microsoft Print to PDF' }, true],
  ['save as PDF', 'Counter', { outputMethod: 'save-pdf' }, true],
  ['default thermal', 'Counter', {}, false],
  ['selected thermal', 'Microsoft Print to PDF', { printerName: 'Counter' }, false],
]) {
  test('80 mm layout follows the actual output for ' + name, async () => {
    const s = setup(defaultPrinter);
    s.finish({ success: true, saved: true });
    const result = await s.manager.printHTML('<p>Sale</p>', { pageSize: '80mm', fitReceipt: true, ...destination });
    assert.equal(result.success, true);
    assert.equal(s.fits.length, 1);
    assert.equal(s.fits[0].savePdf, file);
    assert.equal(s.saved.length, file ? 1 : 0);
    assert.equal(s.jobs.length, file ? 0 : 1);
  });
}
