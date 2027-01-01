'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderer } = require('./helpers/extension-renderer.cjs');

test('connector status keeps a pending stop visible and offers retry only on failure', async t => {
  const page = await renderer(t, { width: 960, height: 700 });
  const markup = fs.readFileSync('frontend/modules/settings_write.html', 'utf8');
  const table = markup.indexOf('<table', markup.indexOf('id="int-sub-connectors"'));
  const script = fs.readFileSync('frontend/static/script/js/modules/js/settings.js', 'utf8');
  const start = script.indexOf('PosnicPro.integrations = {');
  assert.ok(table > 0 && start > 0);
  await page.setContent(markup.slice(table, markup.indexOf('</table>', table) + 8));
  await page.addStyleTag({ path: 'frontend/static/style/css/bootstrap.min.css' });
  await page.evaluate(() => {
    window.PosnicPro = {};
    window.$ = selector => ({ html: value => { document.querySelector(selector).innerHTML = value; } });
    window.fixture = [
      { name: 'shipping', installed: true, version: '1.2.3', managed: true, state: 'stop-failed', enabled: false },
      { name: 'orders', installed: true, version: '1.0.0', managed: true, state: 'stopping', enabled: false },
      { name: 'inventory', installed: true, version: '1.2.0', managed: true, state: 'stopped', enabled: false },
      { name: 'messages', installed: true, version: '1.0.0', state: 'disabled', enabled: false },
    ];
    // The isolated desktop preload may already supply the real bridge.
    window.testBridge = { connectors: { status: async () => ({ connectors: window.fixture }) } };
  });
  await page.addScriptTag({ content: script.slice(start, script.indexOf('\n};', start) + 3)
    .replaceAll('window.electronAPI', 'window.testBridge') });
  await page.evaluate(() => PosnicPro.integrations.loadConnectors());
  const rows = page.locator('#int_connectors_body tr');
  assert.equal(await rows.count(), 4);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Connector-stop-status.png') });
  assert.match(await rows.nth(0).innerText(), /Stop unconfirmed/);
  const retry = rows.nth(0).getByRole('button', { name: 'Retry stop' });
  assert.equal(await retry.getAttribute('data-name'), 'shipping');
  assert.equal(await retry.getAttribute('class').then(c => c.includes('int-conn-disable')), true);
  assert.match(await rows.nth(1).innerText(), /Stopping/);
  assert.equal(await rows.nth(1).getByRole('button').count(), 0);
  assert.equal(await rows.nth(2).getByRole('button').count(), 0);
  assert.equal(await rows.nth(3).getByRole('button', { name: 'Turn on' }).count(), 1);
  await page.evaluate(() => { window.fixture[1].state = 'stop-failed'; });
  const nextRetry = rows.nth(1).getByRole('button', { name: 'Retry stop' });
  await nextRetry.waitFor({ timeout: 3500 });
  assert.equal(await nextRetry.getAttribute('data-name'), 'orders');
  await nextRetry.focus();
  assert.ok(await nextRetry.evaluate(button => document.activeElement === button));
});
