'use strict';

// Run only inside sandbox.cjs with its fresh, temporary Chrome profile.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function bootRecovery(page, fixture) {
  assert.equal(new URL(page.url()).origin, fixture.origin);
  assert.equal(new URL(fixture.origin).hostname, '127.0.0.1');
  await page.waitForFunction(() => location.hash === '#/dashboard');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('posnic_boot_flight') || '{}').booted === true,
    { timeout: 30000 });
  console.log('STATE normal dashboard started');
  const url = new URL('/public/dashboard.html', fixture.origin).href;
  const bundle = await page.evaluate(() => [...document.scripts].find(script =>
    /\/script\/dashboard(?:\.[a-f0-9]+)?\.js/.test(script.src))?.src);
  assert.ok(bundle && new URL(bundle).origin === fixture.origin);
  const before = await fixture.db.collection('sales').countDocuments();
  const keys = ['posnic.parked.cash.v1.test.user.register.INR.2.id', 'posnic.till.return.v1.test.user.register.id',
    'posnic.order-journal.v1:test:id', 'posnic.quick-stock.pending.test.shop.user', 'posnic.kot-v2.draft:test'];
  const tabKeys = ['posnic.counter.invoice.v1.test.user.register', 'posnic.counter.quote.v1.test.user.register'];
  await page.evaluate(async (keys, tabKeys) => {
    for (const key of keys) localStorage.setItem(key, 'synthetic-' + key);
    for (const key of tabKeys) sessionStorage.setItem(key, 'synthetic-' + key);
    sessionStorage.setItem('test-session', 'temporary');
    const request = indexedDB.open('posnic-price-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    await new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('drafts', 'readwrite');
        tx.objectStore('drafts').put('unsaved-price', 'synthetic-shop');
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, keys, tabKeys);
  const client = await page.createCDPSession();
  await client.send('Network.enable');
  await client.send('Network.setBlockedURLs', { urls: [bundle] });
  try {
    await page.setCacheEnabled(false);
    await page.setBypassServiceWorker(true);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#pbh_reset', { visible: true, timeout: 35000 });
    assert.equal(await page.evaluate(() => typeof window.PosnicPro), 'undefined');
    await page.focus('#pbh_reset');
    if (process.env.BOARD) await page.screenshot({ path: path.join(process.env.BOARD, 'reset.png') });
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.keyboard.press('Enter')]);
    const result = await page.evaluate(async (keys, tabKeys) => {
      const draft = await new Promise((resolve, reject) => {
        const open = indexedDB.open('posnic-price-drafts');
        open.onupgradeneeded = () => open.transaction.abort();
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const request = open.result.transaction('drafts').objectStore('drafts').get('synthetic-shop');
          request.onsuccess = () => { open.result.close(); resolve(request.result); };
          request.onerror = () => reject(request.error);
        };
      });
      return {
        draft, signedOut: !localStorage.getItem('branch_id_set') && !sessionStorage.getItem('test-session'),
        local: keys.every(key => localStorage.getItem(key) === 'synthetic-' + key),
        tab: tabKeys.every(key => sessionStorage.getItem(key) === 'synthetic-' + key),
      };
    }, keys, tabKeys);
    assert.deepEqual(result, { draft: 'unsaved-price', signedOut: true, local: true, tab: true });
    assert.equal(await fixture.db.collection('sales').countDocuments(), before);
    console.log('STATE boot reset retained original recovery references and price draft, cleared session, no sale');
  } finally {
    await client.detach();
  }
};
