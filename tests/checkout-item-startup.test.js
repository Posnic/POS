'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync('frontend/static/script/js/modules/js/items.js', 'utf8');
const start = source.indexOf('    function inCheckout()');
const end = source.indexOf('    var defaultsupplierData', start);
const pickers = ['Category','Supplier','Variant','Tax','Unit'];

function fixture(t, route) {
    const {window} = new JSDOM('', {url:'https://test.invalid/dashboard.html#/'+route, runScripts:'outside-only'});
    t.after(()=>window.close());
    const calls=[];
    window.PosnicPro={items:Object.fromEntries(pickers.map(name=>['loadSelect'+name,()=>calls.push(name)]))};
    assert.ok(start>=0 && end>start);
    window.eval('(function(){'+source.slice(start,end)+'})();');
    return {calls, visit(path) {
        window.history.replaceState(null,'','#/'+path);
        window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    }};
}

test('checkout and F6 can alternate without hydrating the old editor, then initialize once',t=>{
    const {calls,visit}=fixture(t,'sales/new');
    visit('items/new/sale');
    visit('sales/new');
    assert.deepEqual(calls,[]);
    visit('receivings/new');
    assert.deepEqual(calls,pickers);
    visit('sales/new');
    visit('receivings/new');
    assert.deepEqual(calls,pickers);
});

test('ordinary receiving startup still has the item pickers immediately',t=>{
    const {calls,visit}=fixture(t,'receivings/new');
    assert.deepEqual(calls,pickers);
    visit('sales/new');
    visit('items');
    assert.deepEqual(calls,pickers);
});
