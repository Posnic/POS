import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountDesktop } from '../desktop.mjs';

test('desktop controls follow the active till and release their state listener', async t => {
    const dom = new JSDOM('<title>New sale</title><main><button id="classic"></button></main><div id="notice"></div>');
    const {document} = dom.window;
    t.after(() => dom.window.close());
    const root = document.querySelector('main');
    mountDesktop(root,{})();
    assert.equal(document.querySelector('.modern-titlebar'),null);
    let listener, initial, detached = 0, shops = 0;
    const unmount = mountDesktop(root,{
        window:{
            onMaximizeChange(fn) { listener=fn; return () => detached++; },
            isMaximized() { return new Promise(resolve=>{initial=resolve;}); },
            minimize() { throw Error('Test host unavailable'); }
        },
        install:{
            currentShop:async()=>({multiple:true,name:'Corner shop'}),
            manageShops() { shops++; }
        }
    });
    listener(true);
    initial(false);
    await Promise.resolve();
    const bar = document.querySelector('.modern-titlebar');
    assert.ok(bar.querySelector('[aria-label="Restore down"]'));
    bar.querySelector('[aria-label="Minimise"]').click();
    assert.match(document.querySelector('#notice').textContent,/unavailable/);
    const change = bar.querySelector('button');
    assert.equal(change.hidden,false);
    change.click();
    root.querySelector('button').disabled=true;
    change.click();
    assert.equal(shops,1);
    assert.equal(change.disabled,true);
    unmount();
    assert.equal(detached,1);
    assert.equal(bar.isConnected,false);
});
