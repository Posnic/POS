'use strict';
const assert = require('node:assert/strict');

// Use a separate database and cache owned only by this disposable test origin.
// Close the handle so that a destructive boot cannot hide behind a blocked delete.
exports.seed = async page => {
    await page.evaluate(async () => {
        const cache = await caches.open('checkout-fixture');
        await cache.put('/fixture-offline', new Response('kept'));
        await new Promise((resolve, reject) => {
            const request = indexedDB.open('checkout-fixture', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('draft').put('kept', 'cart');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => { request.result.close(); resolve(); };
        });
    });
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1024, height: 768, screenWidth: 1024, screenHeight: 768, deviceScaleFactor: 1, mobile: false
    });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    // The isolated page owns this session until it closes. Detaching at
    // startup would silently revert to a fine pointer during checkout.
    return cdp;
};

exports.verify = async page => {
    const state = await page.evaluate(async () => {
        const cache = (await caches.match('/fixture-offline', { cacheName: 'checkout-fixture' }))?.text();
        const present = (await indexedDB.databases()).some(d => d.name === 'checkout-fixture');
        const draft = present && await new Promise((resolve, reject) => {
            const request = indexedDB.open('checkout-fixture');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                const get = db.transaction('draft').objectStore('draft').get('cart');
                get.onsuccess = () => resolve(get.result);
                get.onerror = () => reject(get.error);
                db.close();
            };
        });
        return { safeMode: !!window.__mobileSafeMode, draft: draft === 'kept', cache: await cache === 'kept' };
    });
    assert.ok(await page.evaluate(()=>matchMedia('(pointer: coarse)').matches && navigator.maxTouchPoints>0));
    console.log('Touch checkout storage', state);
    assert.deepEqual(state, { safeMode: true, draft: true, cache: true });
};
