'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
async function open(t, failure) {
  const dom = new JSDOM(fs.readFileSync('frontend/modules/extensions.html', 'utf8'),
    { runScripts: 'outside-only', url: 'https://example.test' });
  const w = dom.window;
  t.after(() => w.close());
  const item = { id: 'example.orders', version: '1.0.0' };
  const calls = [];
  let pending = failure ? { ...item, error: failure } : null;
  let shop = 'shop1';
  w.$ = () => ({ hide() {}, show() {} });
  w.electronAPI = { restartForExtension: async data => { calls.push({ ...data }); return false; } };
  w.PosnicPro = { i18n: { t: (_, fallback) => fallback }, HideSideBarModal() {}, local: { get: () => shop }, request(p, ok) {
    if (p.url.endsWith('/status')) ok({ available: true, pending, busy: !!pending });
    else if (p.url.endsWith('/stage')) ok(item);
    else if (p.url.endsWith('/activate')) { calls.push('activate'); pending = item; ok(item); }
    else ok({ canManage: true, extensions: [], pending });
  } };
  w.eval(fs.readFileSync('frontend/static/script/js/modules/js/extensions.js', 'utf8'));
  await w.PosnicPro.extensions.showDataTablePage(failure ? undefined : 'installation');
  const button = label => [...w.document.querySelectorAll('button')].find(b => b.textContent === label);
  return { w, calls, button, switchShop() { shop = 'shop2'; } };
}
test('desktop verifies first, queues once and allows restart later without another upload', async t => {
  const { w, calls, button, switchShop } = await open(t);
  const input = w.document.querySelector('input[type=file]');
  assert.ok(input.closest('details').open);
  Object.defineProperty(input, 'files', { value: [{ name: 'package.zip', size: 50 }] });
  input.dispatchEvent(new w.Event('change'));
  const verify = button('Verify package');
  await verify.onclick();
  assert.deepEqual(calls, []);
  const apply = button('Install and restart…');
  await Promise.all([apply.onclick(), apply.onclick()]);
  assert.deepEqual(calls, ['activate', { id: 'example.orders', version: '1.0.0', branchId: 'shop1' }]);
  const restart = button('Restart Posnic');
  await restart.onclick();
  assert.equal(calls.length, 3);
  switchShop();
  await restart.onclick();
  assert.equal(calls.length, 3);
});
test('failed activation explains the problem on both tabs without a restart loop', async t => {
  const { w, calls, button } = await open(t, {
    message: 'Ask the publisher for a compatible upgrade.', code: 'extension_state_version_incompatible', retryable: false,
  });
  assert.match(w.document.body.textContent, /compatible upgrade/);
  await button('Review installation').onclick();
  assert.match(w.document.body.textContent, /extension_state_version_incompatible/);
  assert.ok(button('Cancel queued installation'));
  assert.ok(!button('Restart Posnic'));
  assert.deepEqual(calls, []);
});
test('only an unchanged request confirmed in the main till can restart Posnic', async t => {
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'extension-confirm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const request = { id: 'example.orders', version: '1.0.0', branchId: 'shop1' };
  const file = path.join(root, '.activation-request.json');
  fs.writeFileSync(file, JSON.stringify(request));
  const sender = { mainFrame: {} };
  const owner = { webContents: sender, isDestroyed: () => false };
  const event = { sender, senderFrame: sender.mainFrame };
  let count = 0, busy = true;
  const dialog = { showMessageBox: async () => ({ response: 1 }) };
  const handler = require('../src/extension-restart')({
    window: () => owner, root: () => root, busy: () => busy, dialog, restart: () => count++,
  });
  await assert.rejects(handler(event, request), /unavailable/);
  busy = false;
  await assert.rejects(handler({ ...event, senderFrame: {} }, request), /unavailable/);
  await assert.rejects(handler(event, { ...request, branchId: 'shop2' }), /unavailable/);
  assert.equal(await handler(event, request), false);
  dialog.showMessageBox = async () => {
    fs.writeFileSync(file, JSON.stringify({ ...request, packageDigest: 'changed' }));
    return { response: 0 };
  };
  await assert.rejects(handler(event, request), /changed/);
  assert.equal(count, 0);
  dialog.showMessageBox = async () => ({ response: 0 });
  assert.equal(await handler(event, request), true);
  assert.equal(count, 1);
});
