'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/sales.js'), 'utf8');
const method = source.slice(source.indexOf('PosnicPro.sales.openPaidDrawer ='), source.indexOf('PosnicPro.sales._num ='));
const id = '123456789012345678901234';

for (const enabled of [true, false]) for (const print of [true, false]) {
  test('drawer enabled ' + enabled + ', automatic print ' + print, async () => {
    const calls = [];
    const drawer = {
      loadConfig: async () => ({ printerName: 'Counter', pin: 1, autoOpenOnSale: enabled }),
      openViaPrinter: async (...args) => { calls.push(args); return { success: true }; },
    };
    const PosnicPro = { sales: {} };
    vm.runInNewContext(method, { PosnicPro, window: { electronAPI: { cashDrawer: drawer } } });
    const send = PosnicPro.sales.openPaidDrawer;
    const data = { drawerSale: id, sales_id: id, print };
    await send({ ...data, duplicate: true });
    await send({ sales_id: id });
    assert.deepEqual(calls, []);
    await Promise.all([send(data), send(data)]);
    assert.deepEqual(calls, enabled ? [['Counter', 1]] : []);
  });
}
test('a disconnected printer warns once and never retries a pulse', async () => {
  let calls = 0;
  const warnings = [];
  const cashDrawer = {
    loadConfig: async () => ({ printerName: 'Counter', autoOpenOnSale: true }),
    openViaPrinter: async () => { calls++; throw Error('offline'); },
  };
  const PosnicPro = { sales: {}, alert: (...args) => warnings.push(args), i18n: { t: (_, fallback) => fallback } };
  vm.runInNewContext(method, { PosnicPro, window: { electronAPI: { cashDrawer } } });
  for (let i = 0; i < 2; i++) await PosnicPro.sales.openPaidDrawer({ drawerSale: id, sales_id: id });
  assert.equal(calls, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0][1], /Sale saved/);
});
