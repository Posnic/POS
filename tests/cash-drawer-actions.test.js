const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const create = require('../src/cash-drawer-actions');
function fixture(
  config = {
    method: 'printer',
    printerName: 'Drawer printer',
    pin: 1,
    autoOpenOnSale: true,
  },
) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'posnic-drawer-test-'),
  );
  const calls = [];
  const manager = {
    loadCashDrawerConfig: () => config,
    openCashDrawerViaPrinter: async (...args) => {
      calls.push(args);
      return { success: true };
    },
  };
  return {
    directory,
    calls,
    manager,
    config,
    actions: create(manager, directory),
  };
}
test('auto drawer uses its own printer without a receipt; duplicate and restart do not resend', async () => {
  const f = fixture();
  await Promise.all([
    f.actions.afterSale('sale-1'),
    f.actions.afterSale('sale-1'),
  ]);
  await create(f.manager, f.directory).afterSale('sale-1');
  assert.deepEqual(f.calls, [['Drawer printer', 1]]);
  await f.actions.afterSale('sale-2');
  assert.equal(f.calls.length, 2);
});
test('disabled auto opening has no side effect; manual opening remains available', async () => {
  const f = fixture();
  f.config.autoOpenOnSale = false;
  await f.actions.afterSale('sale-1');
  assert.equal(f.calls.length, 0);
  await f.actions.manual();
  assert.equal(f.calls.length, 1);
  f.config.autoOpenOnSale = true;
  await f.actions.afterSale('sale-1');
  assert.equal(f.calls.length, 2);
});
test('manual access is checked again on every command, independently of auto opening', async () => {
  const f = fixture();
  f.config.manualOpen = false;
  assert.equal((await f.actions.manual()).skipped, true);
  await f.actions.afterSale('auto-only');
  assert.equal(f.calls.length, 1);
  f.config.autoOpenOnSale = false;
  await f.actions.manual();
  await f.actions.afterSale('both-off');
  assert.equal(f.calls.length, 1);
  f.config.manualOpen = true;
  await f.actions.manual();
  assert.equal(f.calls.length, 2);
});

test('sale drawer icon needs a configured desktop, permission and manual access', async t => {
  const { JSDOM } = require('jsdom');
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
  const { window: w } = new JSDOM(read('modules/sales_write.html'), { runScripts: 'outside-only' });
  t.after(() => w.close());
  w.$ = require('jquery')(w);
  w.PosnicPro = { userACL: { sales: { write: true } } };
  const core = read('static/script/js/core/PosnicPro.js');
  const permission = core.match(/posCan: function \(action\) \{[\s\S]*?\n    \}/)[0];
  w.PosnicPro.local = { get: () => 'cashier' };
  w.PosnicPro.authority = { moduleAdmin: () => false };
  w.eval('PosnicPro.' + permission.replace('posCan:', 'posCan ='));
  const src = read('static/script/js/modules/js/sales.js');
  w.eval(src.slice(0, src.indexOf('/* Array Declaration */')) + '};');
  const sales = w.PosnicPro.sales;
  const icon = w.document.querySelector('.sale-header-time #sale_open_drawer');
  assert.equal(icon.getAttribute('aria-label'), 'Open cash drawer');
  assert.ok(icon.querySelector('svg'));
  await sales.refreshDrawer();
  assert.equal(icon.hidden, true);
  let config = {}, calls = 0;
  w.electronAPI = { cashDrawer: {
    loadConfig: async () => config, manual: () => { calls++; }
  } };
  await sales.refreshDrawer();
  assert.equal(icon.hidden, true);
  config = { method: 'printer', printerName: 'Till' };
  await sales.refreshDrawer();
  assert.equal(icon.hidden, false);
  await sales.openDrawer();
  w.PosnicPro.userACL.pos = { no_sale_open_drawer: false };
  await sales.openDrawer();
  assert.equal(calls, 1, 'recheck manual access even before the icon refreshes');
  await sales.refreshDrawer();
  assert.equal(icon.hidden, true);
  let paid;
  w.electronAPI.cashDrawer.afterSale = id => { paid = id; };
  await sales.openDrawer('paid-sale');
  assert.equal(paid, 'paid-sale');
  w.PosnicPro.userACL.pos.no_sale_open_drawer = true;
  await sales.refreshDrawer();
  assert.equal(icon.hidden, false);
  config.manualOpen = false;
  await sales.refreshDrawer();
  assert.equal(icon.hidden, true);
  await sales.openDrawer();
  assert.equal(calls, 1);
  config = { method: 'serial', port: 'COM4' };
  await sales.refreshDrawer();
  assert.equal(icon.hidden, false);
  w.PosnicPro.userACL.sales.write = false;
  await sales.refreshDrawer();
  assert.equal(icon.hidden, true);
});

test('uncertain spool submission is not retried automatically', async () => {
  const f = fixture();
  f.manager.openCashDrawerViaPrinter = async () => {
    f.calls.push('attempt');
    return { success: false, error: 'timeout' };
  };
  assert.equal((await f.actions.afterSale('sale-1')).success, false);
  await create(f.manager, f.directory).afterSale('sale-1');
  assert.equal(f.calls.length, 1);
});
test('missing printer and invalid sale ID never dispatch', async () => {
  const f = fixture();
  assert.equal((await f.actions.afterSale('')).success, false);
  f.config.printerName = '';
  assert.equal((await f.actions.afterSale('sale-1')).success, false);
  assert.equal(f.calls.length, 0);
});
test('manual double click coalesces while a command is pending', async () => {
  const f = fixture();
  let done;
  f.manager.openCashDrawerViaPrinter = () =>
    new Promise((r) => {
      f.calls.push('manual');
      done = r;
    });
  const first = f.actions.manual();
  await f.actions.manual();
  done({ success: true });
  await first;
  assert.equal(f.calls.length, 1);
});
test('printing and reprinting never dispatch a second drawer command, including older bridges', () => {
  const s = fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/core/PosnicPro.js'), 'utf8');
  const printing = s.slice(s.indexOf('printReceiptRaw:'), s.indexOf('printView:'));
  assert(printing.includes('printer.printReceipt(sale, opts)'));
  assert.doesNotMatch(printing, /opts\.openDrawer|cashDrawer\./);
});

test('sale-success hooks open independently of printing, excluding KOT edits and returns', () => {
  const vm = require('node:vm');
  const code = fs.readFileSync(
    path.join(__dirname, '../frontend/static/script/js/modules/js/sales.js'),
    'utf8',
  );
  const hook = code
    .split('\n')
    .find((line) =>
      line.includes("toLowerCase() === 'add' && response.data.sales_id"),
    );
  assert(hook);
  for (const process of [undefined, null, '', 'Add', 'add', 'KOT', 'PartialReturn', 'FullReturn', 'Edit']) {
    const opened = [];
    vm.runInNewContext(hook, {
      PosnicPro: {
        sales: { saleProcess: process, openPaidDrawer: (data) => opened.push(data.sales_id) },
      },
      response: { data: { sales_id: 'saved-sale', print: false } },
    });
    assert.equal(opened.length, !process || process.toLowerCase() === 'add' ? 1 : 0, String(process));
  }
  const settlement = code
    .split('\n')
    .find((line) =>
      line.includes(
        'completingParkedSale) PosnicPro.sales.openPaidDrawer',
      ),
    );
  assert(settlement);
  for (const mode of [
    [true, false],
    [false, true],
    [false, false],
  ]) {
    const opened = [];
    vm.runInNewContext(settlement, {
      PosnicPro: { sales: { openPaidDrawer: (data) => opened.push(data.sales_id) } },
      isKotPaymentOnlyFlow: mode[0],
      completingParkedSale: mode[1],
      response: { data: { sales_id: 'settled' } },
    });
    assert.equal(opened.length, mode.some(Boolean) ? 1 : 0);
  }
});
