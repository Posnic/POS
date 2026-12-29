'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { documentPrintSettings, validateDocumentPrintSettings } = require('../src/device-preferences');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const clone = (value) => JSON.parse(JSON.stringify(value));
const initial = () => ({ sales: [{ name: 'Counter', pageSize: '80mm', copies: 1 }],
  invoice: { printerName: 'Office', paperSize: 'a4', copies: 2 },
  quotation: { printerName: '', paperSize: 'letter', copies: 1 } });

test('document output validation keeps extension destinations independent and rejects unsafe combinations', () => {
  const v = initial();
  v.documents = { 'sample.shipping:label': { printerName: 'Label', paperSize: '100x150', copies: 2, method: 'pdf', landscape: false, scaling: 'shrink' } };
  assert.deepEqual(validateDocumentPrintSettings(v).documents, v.documents);
  v.documents['sample.shipping:label'].method = 'exact';
  assert.throws(() => validateDocumentPrintSettings(v), /thermal/);
  v.documents['sample.shipping:label'].method = 'shell-command';
  assert.throws(() => validateDocumentPrintSettings(v));
  const source = require('../api/src/services/extension-ui-contributions');
  assert.throws(() => source.uiContributions({printProfiles:[{id:'label',label:'Label',paperSize:'100x150',methods:['raw-command']}]},true));
});

test('receipt PDF modes and invoice file output survive normalization', () => {
  const v = initial(); v.sales[0].printMode = 'save-pdf'; v.invoice.method = 'save-pdf';
  assert.deepEqual(validateDocumentPrintSettings(v),v);
});

test('printer profiles migrate current and legacy receipts without borrowing their printer for invoices', () => {
  const current = documentPrintSettings({ receipt_printers: JSON.stringify(initial().sales) });
  assert.deepEqual(current.sales, initial().sales);
  assert.equal(current.invoice.printerName, '');
  assert.equal(current.quotation.paperSize, 'a4');
  const old = documentPrintSettings({ receipt_printer: 'Till', print_width: '2inch' });
  assert.deepEqual(old.sales, [{ name: 'Till', pageSize: '58mm', copies: 1 }]);
  assert.doesNotThrow(() => documentPrintSettings({ receipt_printers: '{broken', document_print_profiles: '{broken' }));
});

test('profile validation refuses invalid copies, repeated printers and thermal invoice formats', () => {
  assert.deepEqual(validateDocumentPrintSettings(initial()), initial());
  for (const mutate of [v => { v.sales = []; }, v => { v.sales.push(v.sales[0]); },
    v => { v.invoice.copies = 0; }, v => { v.quotation.copies = 21; },
    v => { v.invoice.paperSize = '80mm'; }, v => { v.sales[0].name = 'Counter\nOther'; }]) {
    const value = initial(); mutate(value);
    assert.throws(() => validateDocumentPrintSettings(value));
  }
});

function ipc(prefs, file, fileSystem = fs) {
  const handlers = {};
  const source = read('src/hardware-ipc.js');
  const from = source.indexOf('  function _loadPrefs(');
  const end = source.indexOf('\n  /*', source.indexOf("  ipcMain.handle('printer:save-document-settings'", from));
  if (fileSystem === fs) {
    try { fs.writeFileSync(file, JSON.stringify(prefs), { flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const getters = source.slice(source.indexOf("  ipcMain.handle('preferences:get'"), source.indexOf("  // ── Mobile Device Persistence"));
  const printerDefault = source.slice(source.indexOf("  ipcMain.handle('printer:set-default'"), source.indexOf("  // ── Cash Drawer Handlers"));
  new Function('ipcMain', 'require', 'fs', '_prefsPath', source.slice(from, end) + getters + printerDefault)(
    { handle: (key, fn) => { handlers[key] = fn; } },
    () => ({ documentPrintSettings, validateDocumentPrintSettings,
      saveJson: fileSystem === fs ? require('../src/device-preferences').saveJson : fileSystem.writeFileSync }), fileSystem, file);
  return handlers;
}

test('saving profiles persists independently, survives reload and retains other device settings', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'print-profiles-')), file = path.join(dir, 'preferences.json');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  const prefs = { 'hardware.weightMachine': { port: 'COM7' } }, h = ipc(prefs, file);
  assert.equal(h['printer:save-document-settings']({}, initial()).success, true);
  const persisted = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(persisted['hardware.weightMachine'].port, 'COM7');
  assert.equal(persisted.receipt_printer, 'Counter');
  assert.equal(persisted.print_width, '80mm');
  assert.deepEqual(documentPrintSettings(persisted), initial());
  assert.deepEqual(h['printer:get-document-settings'](), initial());
});

test('a failed settings write is reported and does not change active printer choices', () => {
  const prefs = { receipt_printer: 'Old' }, before = clone(prefs);
  const h = ipc(prefs, 'unused', { writeFileSync: () => { throw new Error('Disk full'); } });
  assert.equal(h['printer:save-document-settings']({}, initial()).success, false);
  assert.deepEqual(prefs, before);
});

test('PDF IPC applies only the requested document profile and refuses an unavailable named printer', async () => {
  const source = read('src/hardware-ipc.js'), captured = [], handlers = {};
  const from = source.indexOf("  ipcMain.handle('printer:print-pdf'");
  const end = source.indexOf('\n  });', from) + 6;
  const profiles = initial(); profiles.quotation.printerName = 'Estimates';
  let queues = [{ name: 'Office' }, { name: 'Estimates' }];
  new Function('ipcMain', 'require', 'BrowserWindow', 'hardwareManager', source.slice(from, end))(
    { handle: (key, fn) => { handlers[key] = fn; } },
    name => name === './device-preferences' ? { documentPrintSettings: () => profiles } : {
      printPdfDocument: async (_bytes, options) => { captured.push(options); return { success: true }; },
    }, { fromWebContents: () => null }, { listPrinters: async () => queues });
  const print = handlers['printer:print-pdf'];
  await print({}, Buffer.from('%PDF-'), 'invoice');
  await print({}, Buffer.from('%PDF-'), 'quotation');
  await print({}, Buffer.from('%PDF-'), 'report');
  assert.equal(captured[0].printerName, 'Office');
  assert.equal(captured[0].copies, 2);
  assert.equal(captured[1].printerName, 'Estimates');
  assert.equal(captured[1].paperSize, 'letter');
  assert.equal(captured[2].printerName, undefined);
  queues = [];
  assert.equal((await print({}, Buffer.from('%PDF-'), 'invoice')).success, false);
  assert.equal(captured.length, 3, 'missing named printer must not fall back to another queue');
});

function page(t, desktop = true) {
  const dom = new JSDOM('<div id="document-print-settings"></div>', { url: 'http://localhost/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, $ = require('jquery')(w), store = {};
  w.$ = w.jQuery = $;
  w.PosnicPro = { escapeHtml: value => $('<i>').text(value).html(), i18n: { t: (_k, text) => text },
    local: { get: key => store[key], set: (key, value) => { store[key] = value; } } };
  let saved = initial();
  if (desktop) w.electronAPI = { preferences: {}, printer: {
    getDocumentSettings: async () => clone(saved),
    saveDocumentSettings: async value => { saved = validateDocumentPrintSettings(value); return { success: true, settings: clone(saved) }; },
    list: async () => [{ name: 'Counter' }, { name: 'Office' }, { name: 'Estimates' }],
  } };
  w.eval(read('frontend/static/script/js/core/printer-catalog.js'));
  w.eval(read('frontend/static/script/js/core/print-settings.js'));
  return { w, $, store, settings: w.PosnicPro.printSettings, saved: () => clone(saved) };
}

test('printer form rebuilds never redirect live jobs before a successful save', async t => {
  const p = page(t);
  const api = p.w.electronAPI.printer;
  await p.settings.mount({invoices_enable:true});
  const sales = () => p.$('[data-profile="sales"] [data-setting="printer"]');
  const invoice = () => p.$('[data-profile="invoice"] [data-setting="printer"]');
  sales().val('Office').trigger('change');
  invoice().val('Estimates').trigger('change');
  p.$('[data-print-add]').trigger('click');
  assert.equal(sales().length, 2);
  assert.equal(sales().first().val(), 'Office');
  assert.deepEqual(Array.from(p.settings.get('sales'), q => q.name), ['Counter']);
  assert.equal(p.settings.get('invoice').printerName, 'Office');
  p.$('[data-print-remove]').last().trigger('click');
  p.settings.configureExtensions([]);
  assert.equal(invoice().val(), 'Estimates');
  assert.equal(p.settings.get('invoice').printerName, 'Office');
  const save = api.saveDocumentSettings;
  api.saveDocumentSettings = async () => ({success:false,error:'Printer unavailable'});
  assert.equal(await p.settings.save(), false);
  assert.equal(p.settings.get('sales')[0].name, 'Counter');
  assert.equal(p.settings.get('invoice').printerName, 'Office');
  api.saveDocumentSettings = save;
  assert.equal(await p.settings.save(), true);
  assert.equal(p.settings.get('sales')[0].name, 'Office');
  assert.equal(p.settings.get('invoice').printerName, 'Estimates');
});

test('printer discovery retains edits made while waiting and respects discard', async t => {
  const p = page(t);
  const api = p.w.electronAPI.printer;
  await p.settings.mount({});
  const printer = () => p.$('[data-profile="sales"] [data-setting="printer"]');
  const list = api.list;
  let finish;
  api.list = () => new Promise(resolve => { finish = resolve; });
  printer().val('Office').trigger('change');
  p.$('[data-print-refresh]').trigger('click');
  assert.equal(p.settings.get('sales')[0].name, 'Counter');
  printer().val('Estimates').trigger('change');
  finish(await list());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(printer().val(), 'Estimates');
  assert.equal(p.settings.get('sales')[0].name, 'Counter');
  assert.equal(p.$('[data-print-status]').text(), 'Unsaved changes');
  p.$('[data-print-refresh]').trigger('click');
  api.list = list;
  p.$('[data-reset-print]').trigger('click');
  await new Promise(resolve => setImmediate(resolve));
  finish([]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(printer().val(), 'Counter');
  assert.equal(printer().find('option[value="Office"]').length, 1);
});

test('automatic same-branch settings reload preserves a draft but a branch change clears it', async t => {
  const p = page(t);
  const open = () => p.settings.mount({}, {preserveDraft:true});
  const copies = () => p.$('[data-profile=sales] [data-setting=copies]');
  p.store.branch_id_set='A';
  await open();
  copies().val('3').trigger('input');
  await open();
  assert.equal(copies().val(), '3');
  assert.equal(p.settings.get('sales')[0].copies, 1);
  p.store.branch_id_set='B';
  const loading = open();
  assert.equal(copies().length, 0);
  await loading;
  assert.equal(copies().val(), '1');
});

test('a combined Auto Print save can submit printer settings with its shared button disabled', async t => {
  const p = page(t);
  await p.settings.mount({});
  p.$('[data-profile=sales] [data-setting=copies]').val('2').trigger('change');
  // receiptDesignerEditor.saveBehaviour owns the button over both writes.
  const button = p.$('[data-print-save]').prop('disabled', true);
  assert.equal(await p.settings.save(), true);
  assert.equal(p.saved().sales[0].copies, 2);
  assert.equal(button.prop('disabled'), true);
});

test('a slow save does not mark subsequent edits saved or permit a duplicate submission', async t => {
  const p = page(t);
  await p.settings.mount({});
  const copies = p.$('[data-profile=sales] [data-setting=copies]');
  const api=p.w.electronAPI.printer, write=api.saveDocumentSettings;
  let finish, calls=0;
  api.saveDocumentSettings = next => new Promise(resolve => {
    calls++;
    finish = () => resolve(write(next));
  });
  copies.val('2').trigger('change');
  const saving = p.settings.save();
  copies.val('3').trigger('input');
  assert.equal(await p.settings.save(),false);
  finish();
  assert.equal(await saving,true);
  assert.equal(calls,1);
  assert.equal(p.settings.get('sales')[0].copies,2);
  assert.equal(copies.val(),'3');
  assert.equal(p.$('[data-print-status]').text(),'Unsaved changes');
});

test('hidden receipt and sheet previews size without reading computed styles', async t => {
  const p = page(t);
  p.$('#document-print-settings').hide();
  const computed = p.w.getComputedStyle;
  let reads = 0;
  p.w.getComputedStyle = function (el, ...args) {
    if (el.matches('[data-paper-sample],.sheet-sample')) reads++;
    return computed.call(this, el, ...args);
  };
  await p.settings.mount({ invoices_enable: true, quotes_enable: true });
  const roll = p.$('[data-paper-sample]')[0].style;
  assert.equal(roll.width, '292px');
  assert.equal(roll.height, 'auto');
  assert.equal(roll.paddingLeft, '14.6px');
  assert.equal(roll.paddingRight, roll.paddingLeft);
  assert.equal(roll.fontSize, '12.775px');
  const sheets = p.$('.sheet-sample');
  assert.equal(sheets[0].style.width, '172.2px');
  assert.equal(sheets[0].style.aspectRatio, '210 / 297');
  assert.equal(sheets[1].style.aspectRatio, '215.9 / 279.4');
  p.$('[data-profile="invoice"] [data-setting="paper"]').val('a5').trigger('change');
  assert.equal(sheets[0].style.aspectRatio, '148 / 210');
  assert.equal(reads, 0);
});

test('invoice and quotation controls appear only for enabled features and update without reload', async (t) => {
  const p = page(t);
  for (const off of [false, 'false', undefined, null]) {
    await p.settings.mount({ invoices_enable: off, quotes_enable: off });
    assert.equal(p.$('[data-profile="invoice"]').prop('hidden'), true);
    assert.equal(p.$('[data-profile="quotation"]').prop('hidden'), true);
  }
  p.settings.features({ invoices_enable: true, quotes_enable: false });
  assert.equal(p.$('[data-profile="invoice"]').prop('hidden'), false);
  assert.equal(p.$('[data-profile="quotation"]').prop('hidden'), true);
  p.settings.features({ invoices_enable: 'true', quotes_enable: 'enable' });
  assert.equal(p.$('[data-profile="quotation"]').prop('hidden'), false);
});

test('settings save separate destinations, paper and copies and reload the saved values', async (t) => {
  const p = page(t);
  await p.settings.mount({ invoices_enable: true, quotes_enable: true });
  const invoice = p.$('[data-profile="invoice"]'), quote = p.$('[data-profile="quotation"]');
  invoice.find('[data-setting="printer"]').val('Office');
  invoice.find('[data-setting="paper"]').val('a5');
  quote.find('[data-setting="printer"]').val('Estimates');
  quote.find('[data-setting="copies"]').val('3');
  await p.settings.save();
  assert.equal(p.saved().invoice.paperSize, 'a5');
  assert.equal(p.saved().quotation.printerName, 'Estimates');
  assert.equal(p.saved().quotation.copies, 3);
  assert.deepEqual(p.saved().sales, initial().sales);
  await p.settings.mount({ invoices_enable: true, quotes_enable: true });
  assert.equal(p.$('[data-profile="invoice"] [data-setting="paper"]').val(), 'a5');
  assert.match(p.store.document_print_profiles, /Estimates/);
});

test('saving sales does not erase hidden module settings or quietly change unavailable printers', async (t) => {
  const p = page(t);
  p.w.electronAPI.printer.list = async () => [{ name: 'Counter' }];
  await p.settings.mount({ invoices_enable: false, quotes_enable: false });
  p.$('[data-profile="sales"] [data-setting="paper"]').val('58mm');
  await p.settings.save();
  assert.deepEqual(p.saved().invoice, initial().invoice);
  assert.deepEqual(p.saved().quotation, initial().quotation);
  assert.equal(p.saved().sales[0].pageSize, '58mm');
});

test('browser settings do not promise printer selection and preserve paper choices', async (t) => {
  const p = page(t, false);
  await p.settings.mount({ invoices_enable: true });
  assert.equal(p.$('[data-setting="printer"]').length, 0);
  assert.equal(p.$('[data-profile="invoice"] [data-setting="copies"]').length, 0);
  p.$('[data-profile="invoice"] [data-setting="paper"]').val('a5');
  await p.settings.save();
  await p.settings.ready();
  assert.equal(p.settings.get('invoice').paperSize, 'a5');
});

test('sales send each saved layout and copy count only to its configured printer', async (t) => {
  const p = page(t), prints = [], errors = [];
  const values = initial(); values.sales.push({ name: 'Office', pageSize: 'a5', copies: 2 });
  p.w.electronAPI.printer.getDocumentSettings = async () => clone(values);
  p.w.electronAPI.printer.print = async (html, options) => { prints.push({ html, options: clone(options) }); return { success: true }; };
  p.w.PosnicPro.alert = (_level, msg) => errors.push(msg);
  p.w.PosnicPro.afterPrint = () => {};
  p.w.eval(read('api/src/helpers/receipt-design.js'));
  p.w.eval(read('frontend/static/script/js/core/receipt-designer.js'));
  await p.w.PosnicPro.receiptDesigner.printSale({ branch_name: 'Test Shop', items: [{ item_name: 'Cup', item_price: 20, item_quantity: 1 }], items_total: 20 });
  assert.deepEqual(errors, []);
  assert.deepEqual(prints.map(x => [x.options.printerName, x.options.pageSize, x.options.copies]), [['Counter', '80mm', 1], ['Office', 'a5', 2]]);
  assert.match(prints[0].html, /data-receipt-design="80"/);
  assert.match(prints[1].html, /data-receipt-design="a5"/);
  assert.equal(prints[0].options.strictPrinter, true);
  assert.equal(prints[0].options.thermalRaster, true);
  assert.equal(prints[1].options.thermalRaster, false);
});

test('A4 override uses the sheet profile instead of sending A4 to the thermal printer', async t => {
  const p = page(t), prints = [], errors = [];
  p.w.electronAPI.printer.print = async (_html, options) => { prints.push(clone(options)); return { success: true }; };
  p.w.PosnicPro.alert = (_level, message) => errors.push(message);
  p.w.PosnicPro.afterPrint = () => {};
  p.w.eval(read('api/src/helpers/receipt-design.js'));
  p.w.eval(read('frontend/static/script/js/core/receipt-designer.js'));
  const sale = { branch_name: 'Shop', items: [{ item_name: 'Tea', item_quantity: 1, item_price: 200 }], items_total: 200 };
  await p.w.PosnicPro.receiptDesigner.printSale(sale, 'a4');
  assert.equal(prints.length, 1);
  assert.equal(prints[0].printerName, 'Office');
  assert.equal(prints[0].thermalRaster, false);
  assert.equal(prints[0].pageSize, 'a4');
  const values = initial(); values.invoice.printerName = '';
  p.w.electronAPI.printer.getDocumentSettings = async () => clone(values);
  await p.w.PosnicPro.receiptDesigner.printSale(sale, 'a4');
  assert.equal(prints.length, 1);
  assert.match(errors[0], /Choose a sheet printer/);
});

test('an explicitly chosen sales printer never falls back to the system default', async () => {
  const source = read('src/hardware-manager.js');
  const start = source.indexOf('  async printHTML('), end = source.indexOf('\n  async getDefaultPrinter', start);
  const names = [];
  class Window {
    constructor() { this.webContents = { executeJavaScript: async () => {} }; }
    async loadURL() {}
    isDestroyed() { return true; }
  }
  const method = vm.runInNewContext('({' + source.slice(start, end) + '}).printHTML', {
    BrowserWindow: Window, prepareDocument: require('../src/receipt-page-layout').prepareDocument, hardenPrintWindow() {}, setTimeout() {}, console: { log() {}, warn() {}, error() {} },
  });
  const context = {
    _resolvePrintRoute: () => ({ url: 'data:text/html,test', secure: false }),
    _resolvePrinterName: async () => 'Counter', _waitForPrintPage: async () => {},
    _sendPrintJob: async (_win, opts) => { names.push(opts.deviceName); return { success: false, error: 'Offline' }; },
    _printViaPdfFallback: async (_win, name) => { names.push(name); return { success: false, error: 'Offline' }; },
    _printWithSystemDefaultFallback: async () => { throw new Error('wrong printer'); },
  };
  const result = await method.call(context, '<p>Sample</p>', { printerName: 'Counter', strictPrinter: true });
  assert.equal(result.success, false);
  assert.equal(result.error, 'Offline');
  assert.deepEqual(names, ['Counter', 'Counter', 'Counter']);
  names.length = 0;
  const sale = await method.call(context, '<p>Sample</p>', { printerName: 'Counter', strictPrinter: true, salesReceipt: true });
  assert.equal(sale.success, false);
  assert.deepEqual(names, ['Counter']);
});

test('invoice and quotation PDFs use actual A4, A5 and Letter pages with content inside the paper', () => {
  const { jsPDF } = require('../frontend/static/script/js/jspdf.umd.min.js');
  const source = read('frontend/static/script/js/modules/js/sales.js');
  const from = source.indexOf('PosnicPro.quotes = {'), end = source.indexOf('\n};', from) + 3;
  const PosnicPro = { i18n: { t: (_key, text) => text }, local: { get: () => 'Rs' } };
  vm.runInNewContext(read('frontend/static/script/js/core/document-sheet.js') + '\n' + source.slice(from, end), { PosnicPro });
  const builder = PosnicPro.quotes._buildPdf;
  for (const [paper, width, height] of [['a4', 210, 297], ['a5', 148, 210], ['letter', 215.9, 279.4]]) {
    for (const invoice of [false, true]) {
      const positions = [];
      function PDF(options) {
        const doc = new jsPDF(options), original = doc.text;
        doc.text = function (text, x, y, opts) {
          const lines = Array.isArray(text) ? text : [text];
          for (const line of lines) {
            const size = doc.getTextWidth(line), align = opts && opts.align;
            const left = align === 'right' ? x - size : align === 'center' ? x - size / 2 : x;
            positions.push({ line, left, right: left + size, y });
          }
          return original.apply(doc, arguments);
        };
        return doc;
      }
      const data = { quote_id: 'Q-001', customer_name: 'Sample Customer', customer_address: 'Example street, Example city',
        created_date: '2026-09-19', total: 240, subtotal: 240, terms: 'Sample payment terms. '.repeat(25),
        items: Array.from({ length: 18 }, () => ({ item_name: 'Notebook with recycled paper', qty: 2, unit_price: 12, line_total: 24 })) };
      const doc = builder(PDF, data, { name: 'Sample Shop', email: 'shop@example.com' }, null,
        { paperSize: paper, ...(invoice ? { title: 'INVOICE', number: 'INV-001', headLines: ['Date: 19/09/2026'], afterTotal: [{ label: 'Balance due', value: 'Rs 240.00' }] } : {}) });
      assert.ok(Math.abs(doc.internal.pageSize.getWidth() - width) < 0.01);
      assert.ok(Math.abs(doc.internal.pageSize.getHeight() - height) < 0.01);
      assert.ok(doc.getNumberOfPages() > 1);
      for (const pos of positions) assert.ok(pos.left >= 5 && pos.right <= width - 5 && pos.y <= height - 4,
        paper + ': text outside paper: ' + JSON.stringify(pos));
    }
  }
});

test('item print languages persist independently of each other and printer destinations', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'item-print-languages-')), file = path.join(dir, 'preferences.json');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  const policy = { receipt:'nl', kot:'ar', bilingual:true };
  const profiles = {...initial(),itemLanguages:policy};
  const prefs = {}, handlers = ipc(prefs,file);
  assert.equal(handlers['printer:save-document-settings']({},profiles).success,true);
  assert.deepEqual(documentPrintSettings(JSON.parse(fs.readFileSync(file,'utf8'))).itemLanguages,policy);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).receipt_printer,'Counter');
  assert.equal(handlers['printer:save-document-settings']({},initial()).success,true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')).item_print_languages,policy,'saving from an older screen preserves language choices');
  assert.throws(()=>validateDocumentPrintSettings({...profiles,itemLanguages:{...policy,kot:'../bad'}}));
});


test('API-side bill workers can load device preferences without an Electron dependency', () => {
  const loaded = {exports:{}};
  new Function('require','module','exports',read('src/device-preferences.js'))(name => {
    if (name === 'electron') throw Object.assign(new Error('No Electron in API runtime'), {code:'MODULE_NOT_FOUND'});
    return require(name);
  },loaded,loaded.exports);
  assert.deepEqual(loaded.exports.all(),{});
  assert.equal(loaded.exports.get('item_print_languages'),null);
});


test('saving printers after a kitchen save preserves the latest settings across restart', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hardware-writers-'));
  const file = path.join(dir, 'preferences.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const h = ipc({ receipt_printer: 'Old' }, file);
  const kitchenScreens = { '42': { enabled: true, fontSizePx: 28, branchId: 'shop' } };
  fs.writeFileSync(file, JSON.stringify({ receipt_printer: 'Changed', kitchenScreens, 'hardware.weightMachine': { port: 'COM9' } }));
  assert.equal(h['printer:get-document-settings']().sales[0].name, 'Changed');
  assert.equal(h['printer:save-document-settings']({}, initial()).success, true);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.kitchenScreens, kitchenScreens);
  assert.equal(saved['hardware.weightMachine'].port, 'COM9');
  h['preferences:set']({}, 'print_width', '58mm');
  h['printer:set-default']({}, 'Counter');
  assert.deepEqual(h['preferences:get']({}, 'kitchenScreens'), kitchenScreens);
  const restarted = ipc({}, file);
  assert.equal(restarted['printer:get-document-settings']().sales[0].name, 'Counter');
  assert.deepEqual(restarted['preferences:get']({}, 'kitchenScreens'), kitchenScreens);
});

test('an unreadable preferences file is not replaced with defaults on printer save', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hardware-corrupt-'));
  const file = path.join(dir, 'preferences.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const h = ipc({}, file);
  fs.writeFileSync(file, '{interrupted');
  assert.equal(h['printer:save-document-settings']({}, initial()).success, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{interrupted');
});

test('extension settings disappear on disable and use independent document routing', async t => {
  const p = page(t), jobs = [];
  p.w.electronAPI.printer.print = async (html, options) => { jobs.push({ html, ...clone(options) }); return {success:true}; };
  const extension = {id:'sample.shipping',displayName:'Shipping',enabled:true,installed:true,printProfiles:[{id:'label',label:'Shipping labels',paperSize:'100x150',methods:['html','pdf','save-pdf']}]};
  p.settings.configureExtensions([extension]);
  await p.settings.mount({invoices_enable:true});
  assert.equal(p.$('[data-print-tab="sample.shipping:label"]').length,1);
  p.$('[data-print-tab="sample.shipping:label"]').trigger('click');
  const form = p.$('[data-doc-profile="sample.shipping:label"]');
  form.find('[data-doc-setting="printerName"]').val('Office');
  form.find('[data-doc-setting="method"]').val('pdf');
  form.find('[data-doc-setting="copies"]').val('2');
  assert.equal(await p.settings.save(),true);
  await p.settings.mount({invoices_enable:true});
  p.$('[data-doc-profile="sample.shipping:label"] [data-doc-setting="printerName"]').val('Counter').trigger('change');
  p.settings.configureExtensions([extension]);
  assert.equal(p.$('[data-doc-profile="sample.shipping:label"] [data-doc-setting="printerName"]').val(), 'Counter');
  assert.equal(p.settings.documentProfile('sample.shipping:label').printerName, 'Office');
  await p.settings.printDocument('sample.shipping:label','<p>Last digits 7890</p>');
  assert.equal(jobs[0].printerName,'Office');
  assert.equal(jobs[0].copies,2);
  assert.deepEqual(jobs[0].pageSize,{width:100000,height:150000});
  assert.equal(jobs[0].outputMethod,'pdf');
  assert.equal(jobs[0].strictPrinter,true);
  assert.match(jobs[0].html,/7890/);
  p.w.electronAPI.printer.list = async () => [];
  await assert.rejects(p.settings.printDocument('sample.shipping:label','<p>Test</p>'),/available printer/);
  assert.equal(jobs.length,1);
  await p.settings.printDocument('sample.shipping:label','<p>Test</p>',true);
  assert.equal(jobs[1].outputMethod,'save-pdf');
  p.settings.configureExtensions([{...extension,enabled:false}]);
  assert.equal(p.$('[data-print-tab="sample.shipping:label"]').length,0);
  await assert.rejects(p.settings.printDocument('sample.shipping:label','<p>Test</p>'),/no longer available/);
  assert.deepEqual(p.saved().sales,initial().sales);
});

test('saved document profiles survive old settings clients without losing device data', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'extended-print-')),file=path.join(dir,'preferences.json');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const documents={report:{printerName:'Office',paperSize:'a4',copies:1,method:'save-pdf',landscape:false,scaling:'actual'}};
  const handlers=ipc({},file);
  assert.equal(handlers['printer:save-document-settings']({}, {...initial(),documents}).success,true);
  assert.deepEqual(handlers['printer:get-document-settings']().documents,documents);
  assert.equal(handlers['printer:save-document-settings']({},initial()).success,true);
  assert.deepEqual(handlers['printer:get-document-settings']().documents,documents);
});

test('legacy desktop shipping printer migrates without borrowing the Windows default', async t => {
  const p=page(t),jobs=[];
  p.w.localStorage.setItem('posnic.shipping-label-print',JSON.stringify({printer:'Office',paper:'A5'}));
  p.settings.configureExtensions([{id:'sample.shipping',enabled:true,printProfiles:[{id:'shipping-label',label:'Labels',paperSize:'100x150',methods:['html','pdf','save-pdf']}]}]);
  await p.settings.mount({});
  const form=p.$('[data-doc-profile="sample.shipping:shipping-label"]');
  assert.equal(form.find('[data-doc-setting="printerName"]').val(),'Office');
  assert.equal(form.find('[data-doc-setting="paperSize"]').val(),'a5');
  p.w.electronAPI.printer.print=async(_html,options)=>{jobs.push(options);return{success:true};};
  await p.settings.printDocument('sample.shipping:shipping-label','<p>7890</p>');
  assert.equal(jobs[0].printerName,'Office');
  assert.equal(jobs[0].pageSize.width,148000);
});

for (const [printer, timeout] of [['Microsoft Print to PDF', 120000], ['Counter', 60000]]) {
  test(`${printer} keeps the source window alive for its expected print callback`, async () => {
    const source = read('src/hardware-manager.js');
    const start = source.indexOf('  async _sendPrintJob('), end = source.indexOf('  async _printViaPdfFallback(', start);
    let scheduled, callback;
    const method = vm.runInNewContext('({' + source.slice(start, end) + '})._sendPrintJob', {
      process: {platform: 'win32'}, require: () => ({randomUUID: () => 'test-job'}),
      spooler: {submit: ({submit}) => submit()},
      setTimeout: (_fn, ms) => { scheduled = ms; return 1; }, clearTimeout() {},
    });
    const pending = method.call({}, {webContents: {
      executeJavaScript: async () => {}, print: (_opts, done) => { callback = done; },
    }}, {deviceName: printer});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduled, timeout);
    callback(true);
    assert.equal((await pending).success, true);
  });
}

test('Star receipt preview and sale use the driver once, with deliberate raw overrides preserved', async t => {
  const p = page(t), jobs = [], star = 'Star TSP100 Cutter (TSP143)';
  const api = p.w.electronAPI.printer;
  api.list = async () => [{name: 'Counter'}, {name: star}];
  api.getDefault = async () => ({name:star});
  api.print = async (_, opts) => { jobs.push(opts); return {success:true}; };
  p.w.PosnicPro.alert = (_,msg) => assert.fail(msg);
  p.w.PosnicPro.afterPrint = () => {};
  p.w.eval(read('api/src/helpers/receipt-design.js'));
  p.w.eval(read('frontend/static/script/js/core/receipt-designer.js'));
  p.w.eval(read('api/src/helpers/sale-payment-summary.js'));
  const engine = p.w.PosnicPro.receiptDesigner;
  let preview;
  p.w.PosnicDocumentPreview = {show: opts => { preview = opts; }};
  await p.settings.mount({});
  const row = p.$('[data-profile=sales]');
  const mode = row.find('[data-setting=mode]');
  row.find('[data-setting=printer]').val(star).trigger('change');
  assert.equal(mode.val(), 'driver');
  row.find('[data-print-test]').trigger('click');
  assert.ok(preview,p.$('[data-print-status]').text());
  await preview.onPrint(false);
  await p.settings.save();
  const sale = {branch_name:'Shop', items:[{item_name:'Tea',item_price:2,item_quantity:1}],items_total:2};
  await engine.printSale(sale);
  assert.deepEqual(jobs.map(o => [o.printerName,o.outputMethod,o.thermalRaster,o.copies]),
    [[star,'driver',false,1],[star,'driver',false,1]]);
  p.$('[data-profile=sales] [data-setting=mode]').val('exact').trigger('change');
  await p.settings.save();
  await engine.printSale(sale);
  assert.equal(jobs[2].thermalRaster,true);
  const paper = row.find('[data-setting=paper]');
  assert.equal(row.find('[data-paper-preset]').length,0);
  assert.doesNotMatch(paper.text(), /star|tsp|bahadar/i);
  assert.equal(row.find('[data-star-setup]').length, 0);
  row.find('[data-output="colour"]').val('mono');
  paper.val('80mm').trigger('change');
  paper.val('custom').trigger('change');
  assert.equal(jobs.length,3);
  assert.equal(mode.val(),'driver');
  assert.equal(row.find('[data-setting=paper]').val(),'custom');
  await p.settings.save();
  assert.equal(p.saved().sales[0].receiptLayout.printable,72);
  assert.equal(p.saved().sales[0].receiptOutput.colour,'mono');
  await engine.print('<div>Test</div>', '80', {sample:true,target:{name:'default',copies:1}});
  assert.equal(jobs[3].thermalRaster,false);
  assert.equal(p.settings.receiptMode('TSP143III USB'),'driver');
  assert.equal(p.settings.receiptMode('TSP1000'),'exact');
  assert.equal(p.settings.receiptMode(star,'pdf'),'pdf');
});

test('Hardware Manager keeps the receipt method when editing copies', t => {
  const p = page(t);
  const html = read('src/hardware-manager.html');
  p.$('body').append('<div id="rpPrinterList"></div>');
  const render = p.w.eval('(function(){var _paperSizeCache = null;' +
    html.slice(html.indexOf('function _sizeOptions('),html.indexOf('function _describeTargets(')) +
    'return {render:_renderTargetRows, collect:_collectTargets};})()');
  const target = {name:'printer', copies:1, pageSize:'80mm', printMode:'driver'};
  render.render('rpPrinterList','rp',[{name:'printer'}],[target]);
  p.$('#rpPrinterList input[type=number]').val('2');
  assert.deepEqual(clone(render.collect('rpPrinterList')), [{...target,copies:2}]);
});


test('physical receipt layout survives a local settings reload and invalid geometry fails closed', () => {
  const settings = initial(), target = settings.sales[0];
  const m = { source:'roll', width:80, printable:72, height:0, left:1.5, right:1, top:0, bottom:2, landscape:false };
  Object.assign(target,{printMode:'driver',receiptLayout:m});
  const normalized = validateDocumentPrintSettings(settings);
  assert.deepEqual(documentPrintSettings({receipt_printers:JSON.stringify(normalized.sales)}).sales,settings.sales);
  for (const invalid of [{left:-1},{right:Infinity},{top:NaN},{printable:81},{width:0},{bottom:251},{left:65},{landscape:true},{height:200},{source:'unexpected'}]) {
    target.receiptLayout = {...m,...invalid};
    assert.throws(()=>validateDocumentPrintSettings(settings));
  }
  target.receiptLayout = m;
  for (const mode of ['fast','exact',undefined]) {
    target.printMode = mode;
    assert.throws(()=>validateDocumentPrintSettings(settings));
  }
  target.printMode='pdf';
  target.receiptLayout = {...m,source:'system'};
  assert.throws(()=>validateDocumentPrintSettings(settings));
});

test('exact Windows queue wins over duplicate labels, ambiguous aliases and missing queues are refused', async () => {
  const source=read('src/hardware-manager.js');
  const resolve=vm.runInNewContext('({'+source.slice(source.indexOf('  async _resolvePrinterName('),source.indexOf('  async _waitForPrintPage('))+'})._resolvePrinterName');
  const queues = [{name:'printer',displayName:'Star'}, {name:'Star TSP100',displayName:'Star'}];
  const lookup = name=>resolve.call({listPrinters:async()=>queues},name);
  await assert.rejects(lookup('Star'),/Several printers/);
  await assert.rejects(lookup('Lost'),/not found/);
  queues.push({name:'Star',displayName:'Other'});
  assert.equal(await lookup('Star'),'Star');
});

test('a default that changed to a named receipt queue cannot send two copies', async t => {
  const p=page(t), values=initial(), sent=[];
  values.sales.push({name:'default',pageSize:'80mm',copies:1,printMode:'driver'});
  p.w.electronAPI.printer.getDocumentSettings=async()=>clone(values);
  p.w.electronAPI.printer.getDefault=async()=>({name:'Counter'});
  p.w.electronAPI.printer.print=async html=>{ sent.push(html); return {success:true}; };
  p.w.eval(read('api/src/helpers/receipt-design.js'));
  p.w.eval(read('frontend/static/script/js/core/receipt-designer.js'));
  await assert.rejects(p.w.PosnicPro.receiptDesigner.printSale({items:[]},'standard',false,{propagateFailure:true}),/same queue/);
  assert.equal(sent.length,0);
});

test('manual driver lookup reports forms without issuing a print and handles missing queues',async()=>{
  const {describeQueue}=require('../src/windows-spooler');
  const data=await describeQueue('Counter',(cmd,args,opts,done)=>{
    assert.equal(opts.windowsHide,true);
    assert.equal(opts.timeout,10000);
    done(null,JSON.stringify({driver:'Star',port:'USB001',jobs:1,forms:['72mm x Receipt']}));
  });
  assert.equal(data.port,'USB001');
  assert.deepEqual(data.forms,['72mm x Receipt']);
  await assert.rejects(describeQueue(''));
  await assert.rejects(describeQueue('Missing',(_c,_a,_o,done)=>done(Error('unknown'))),/Windows could not read/);
});


test('driver output preferences round trip exactly and incompatible choices fail',()=>{
  const settings=initial(), target=settings.sales[0];
  const output={colour:'mono',background:false,scale:95,ask:true};
  Object.assign(target,{printMode:'driver',receiptOutput:output});
  const saved=validateDocumentPrintSettings(settings);
  assert.deepEqual(documentPrintSettings({receipt_printers:JSON.stringify(saved.sales)}).sales,settings.sales);
  for (const change of [{scale:49},{scale:101},{scale:NaN},{scale:85.5},{ask:1},{colour:'unsupported'},{background:null}]) {
    target.receiptOutput={...output,...change};
    assert.throws(()=>validateDocumentPrintSettings(settings));
  }
  target.receiptOutput=output;
  for (const mode of ['exact','fast','save-pdf','pdf']) {
    target.printMode=mode;
    assert.throws(()=>validateDocumentPrintSettings(settings));
  }
  target.receiptOutput={...output,ask:false};
  assert.deepEqual(validateDocumentPrintSettings(settings).sales[0].receiptOutput,target.receiptOutput);
});

test('native print cancellation is reported without a second submission', async()=>{
  const source=read('src/hardware-manager.js');
  const code=source.slice(source.indexOf('  async printHTML('),source.indexOf('\n  async getDefaultPrinter'));
  const events=[];
  class Window {
    constructor(){ this.webContents={executeJavaScript:async()=>{}}; }
    async loadURL() {}
    setTitle(){}
    show(){events.push('show');}
    isDestroyed(){return false;}
    destroy(){events.push('destroy');}
  }
  const print=vm.runInNewContext('({'+code+'}).printHTML',{
    BrowserWindow:Window,prepareDocument:require('../src/receipt-page-layout').prepareDocument,
    require:()=>require('../src/receipt-media'),hardenPrintWindow(){},console:{log(){},warn(){},error(){}}
  });
  const result=await print.call({
    _resolvePrintRoute:()=>({url:'data:text/html,test',secure:false}),
    _resolvePrinterName:async()=> 'Counter', _waitForPrintPage:async()=>{},
    _sendPrintJob:async(win,opts)=>{events.push(opts.silent);return {success:false,error:'Print job canceled'};}
  },'<p>Test</p>',{printerName:'Counter',pageSize:'a4',outputMethod:'driver',salesReceipt:true,
    receiptOutput:{colour:'mono',scale:90,ask:true,background:false}});
  assert.equal(result.cancelled,true,result.error);
  assert.deepEqual(events,['show',false,'destroy']);
});
const catalog=require('../frontend/static/script/js/core/printer-catalog');
test('only active driver forms and measured media identify loaded sizes',()=>{
  for(const [info,key,printable] of [
    [{driver:'Star TSP100 Cutter (TSP143)',form:'72mm x Receipt',paperWidthMm:72},'80mm',72],
    [{driver:'Star TSP143IIIU',form:'51mm x Receipt',paperWidthMm:51},'58mm',50.8],
    [{driver:'Xprinter XP-80',form:'Custom size',paperWidthMm:71.9,printableMm:71.9,paperHeightMm:296.9,orientation:'portrait'},'80mm',71.9],
    [{driver:'POS-58-Series Driver',form:'custom',paperWidthMm:48,printableMm:48,paperHeightMm:296.9,orientation:'portrait'},'58mm',48],
    [{driver:'EPSON TM-T20III',paperWidthMm:57.9},'58mm',52.5],
    [{driver:'EPSON TM-T88VI',paperWidthMm:79.8,printableMm:67.7},'80mm',67.7],
    [{name:'Citizen CT-S310II',paperWidthMm:58},'58mm',48],
    [{driver:'BIXOLON SRP-352V',paperWidthMm:80,printableMm:69},'80mm',69],
    [{driver:'Unknown',form:'112mm roll',printableMm:102},'112mm',102],
    [{form:'Letter'},'letter'],[{form:'A4'},'a4'],[{paperWidthMm:148,paperHeightMm:210},'a5']
  ]) {
    const result=catalog.detect(info);
    assert.equal(result.key,key,JSON.stringify(info));
    assert.equal(result.printable,printable);
  }
  for(const info of [{driver:'TSP100',forms:['72mm x Receipt']},{name:'TSP1000',form:'72mm x Receipt'},
    {driver:'Receipt',form:'58mm',paperWidthMm:80},{form:'A4',paperWidthMm:58},{form:'80mm roll',orientation:'landscape'},
    {form:'label',paperWidthMm:58,driver:'Receipt'},{driver:'POS-80C',form:'custom',paperWidthMm:71.9,printableMm:71.9,paperHeightMm:33,orientation:'portrait'},
    {driver:'POS-58-Series Driver',form:'custom',status:'Error',paperWidthMm:48,printableMm:48,paperHeightMm:296.9,orientation:'portrait'},
    {name:'Office',printableMm:72},{driver:'TM-T20III',form:'A4'}])
    assert.equal(catalog.detect(info).key,undefined,JSON.stringify(info));
});
test('detection changes only a draft, supports default queues and respects late manual edits',async t=>{
  const p=page(t), api=p.w.electronAPI.printer;
  api.getDefault=async()=>({name:'Office'});
  api.describeQueue=async name=>name==='Office'?{driver:'EPSON TM-T20III',paperWidthMm:58,printableMm:52.5,supportsColour:false}:{form:'A4'};
  await p.settings.mount({});
  const row=p.$('[data-profile=sales]'), printer=row.find('[data-setting=printer]'), paper=row.find('[data-setting=paper]');
  printer.val('default').trigger('change');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(paper.val(),'custom');
  assert.equal(row.find('[data-media=printable]').val(),'52.5');
  assert.equal(row.find('[data-setting=mode]').val(),'driver');
  assert.equal(p.saved().sales[0].pageSize,'80mm');
  assert.equal(await p.settings.save(),true);
  assert.equal(p.saved().sales[0].receiptLayout.printable,52.5);
  let finish;
  api.describeQueue=()=>new Promise(resolve=>{finish=resolve;});
  printer.val('Counter').trigger('change');
  assert.equal(await p.settings.save(),false);
  paper.val('112mm').trigger('change');
  finish({form:'A4'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(paper.val(),'112mm');
});
test('a slower lookup cannot replace the second printer and a failed lookup offers manual size choices',async t=>{
  const p=page(t),api=p.w.electronAPI.printer;
  let first;
  api.describeQueue=name=>name==='Office'?new Promise(resolve=>{first=resolve;}):Promise.resolve({form:'58mm receipt'});
  await p.settings.mount({});
  const row=p.$('[data-profile=sales]'), printer=row.find('[data-setting=printer]'), paper=row.find('[data-setting=paper]');
  printer.val('Office').trigger('change');
  printer.val('Estimates').trigger('change');
  await new Promise(resolve=>setImmediate(resolve));
  first({form:'A4'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(paper.val(),'58mm');
  api.describeQueue=async()=>{throw Error('offline');};
  printer.val('Counter').trigger('change');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(paper.val(),'58mm');
  assert.equal(row.find('[data-detection] button').length,3);
  row.find('[data-detection] button').last().trigger('click');
  assert.equal(paper.val(),'112mm');
});
test('browser model lookup requires an explicit width and does not send queue details',async t=>{
  const p=page(t,false);
  await p.settings.mount({});
  const row=p.$('[data-profile=sales]');
  assert.equal(row.find('[data-detect]').length,0);
  row.find('[data-model]').val('TM-T20III');
  row.find('[data-find-model]').trigger('click');
  assert.equal(row.find('[data-detection] button').length,2);
  row.find('[data-detection] button').first().trigger('click');
  assert.equal(row.find('[data-media=printable]').val(),'52.5');
  assert.equal(row.find('a[href*="hardware_test"]').attr('href'),'https://github.com/Posnic/POS/issues/new?template=hardware_test.yml');
});

test('driver details stay plain text and paper detection respects explicit thermal mode',async t=>{
  const p=page(t), api=p.w.electronAPI.printer;
  api.describeQueue=async()=>({driver:'<b>POS-80C</b>',form:'custom',paperWidthMm:71.9,paperHeightMm:33});
  await p.settings.mount({});
  const row=p.$('[data-profile=sales]'), mode=row.find('[data-setting=mode]');
  mode.val('fast').trigger('change');
  row.find('[data-detect]').trigger('click');
  await new Promise(resolve=>setImmediate(resolve));
  const note=row.find('[data-detection]');
  assert.match(note.text(),/71[.]9 .* 33 mm/);
  assert.equal(note.find('b').length,0);
  api.describeQueue=async()=>({driver:'EPSON TM-T20III',paperWidthMm:58});
  row.find('[data-detect]').trigger('click');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(mode.val(),'fast');
  assert.equal(row.find('[data-setting=paper]').val(),'80mm');
  assert.match(note.text(),/58 mm/);
});

test('product label test uses a single bounded sample at the selected roll size', async t => {
  const p = page(t);
  let preview, job;
  p.w.PosnicDocumentPreview = {show: options => { preview = options; }};
  p.w.electronAPI.printer.print = async (html,options) => { job = {html,...clone(options)}; return {success:true}; };
  await p.settings.mount({});
  p.$('[data-print-tab="product-label"]').trigger('click');
  const form = p.$('[data-doc-profile="product-label"]');
  form.find('[data-doc-setting="printerName"]').val('Office');
  for (const [w,h] of [[50,30],[72,33],[30,50]]) {
    form.find('[data-doc-setting="widthMm"]').val(w);
    form.find('[data-doc-setting="heightMm"]').val(h);
    form.find('[data-document-test]').trigger('click');
    assert.ok(preview,p.$('[data-print-status]').text());
    await preview.onPrint(true);
    assert.equal(job.productLabel,true);
    assert.equal(job.outputMethod,'save-pdf');
    assert.deepEqual(job.pageSize,{width:w*1000,height:h*1000});
    assert.ok(job.html.includes(preview.html));
    assert.ok(job.html.includes(w+' × '+h+' mm'));
    assert.equal(job.copies,1);
    assert.doesNotMatch(job.html, /<h2>/);
  }
});

test('product label placement previews drafts, saves by printer and prevents clipping', async t => {
  const p = page(t);
  p.w.eval(read('frontend/static/script/js/core/shelf-labels.js'));
  let preview, job;
  p.w.PosnicDocumentPreview={show: opts=>{preview=opts;}};
  p.w.electronAPI.printer.print=async (html,opts)=>{job=clone(opts);return {success:true};};
  await p.settings.mount({});
  p.$('[data-print-tab="product-label"]').trigger('click');
  const set=(key,v)=>p.$('#doc-roll-'+key).val(v).trigger('change');
  const printer = v=>p.$('#print-document-product-label-printerName').val(v).trigger('change');
  printer('Office');
  assert.equal(p.$('#doc-roll-offset').closest('details').prop('open'),false);
  assert.equal(p.$('#doc-roll-position').closest('details').length,0);
  set('rotation',90); set('head-width',72); set('before',2); set('after',3); set('offset',-1);
  p.$('[data-document-test="product-label"]').trigger('click');
  assert.ok(preview,p.$('[data-print-status]').text());
  assert.match(preview.html,/left:10mm;top:12mm;transform-origin:center;transform:rotate\(90deg\)/);
  await preview.onPrint(true);
  assert.deepEqual(job.pageSize,{width:72000,height:55000});
  assert.equal(await p.settings.save(),true,p.$('[data-print-status]').text());
  printer('Counter');
  assert.equal(p.$('#doc-roll-before').val(),'0');
  printer('Office');
  assert.equal(p.$('#doc-roll-offset').val(),'-1');
  set('offset',45);
  assert.equal(await p.settings.save(),false);
  assert.match(p.$('[data-print-status]').text(),/clip/);
  set('offset',0); set('before',-3);
  assert.equal(await p.settings.save(),false);
  printer('Office');
  assert.equal(p.$('#doc-roll-before').val(),'2');
});
