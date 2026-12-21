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
    window.document.body.innerHTML=`<select class="select2" id="customer_category"></select>
        <div id="items_new">
          <select class="select2" id="items_category"></select>
          <select class="select2" id="items_variant"><option value="1">Size</option></select>
          <select class="select2" id="items_tax"></select>
          <select class="select2" id="items_unit"><option selected>kg</option></select>
        </div>`;
    const load=path=>fs.readFileSync('frontend/static/script/js/'+path,'utf8');
    window.eval(load('jquery.min.js'));
    window.eval(load('plugins/select2/select2.min.js'));
    const core=load('core/PosnicPro.js');
    const init=core.indexOf('function __posnicDashboardSelects(');
    window.eval(core.slice(init,core.indexOf('\n}',init)+2));
    const view=load('view.js');
    window.eval(view.match(/function setLocalValue\(\)\s*\{[^;]*;/)[0]+'} setLocalValue();');
    const $=window.jQuery;
    assert.ok($('#customer_category').data('select2'));
    const calls=[];
    const mounted=()=>$('#items_new .select2-container').length;
    let icons=0;
    window.PosnicPro={items:Object.fromEntries(pickers.map(name=>['loadSelect'+name,()=>calls.push(name)]))};
    window.PosnicPro.items.drawIconChoices=()=>icons++;
    assert.ok(start>=0 && end>start);
    window.eval('(function(){'+source.slice(start,end)+'})();');
    return {calls, mounted, ready() {
        assert.equal(icons,1);
        assert.equal(mounted(),4);
        assert.equal($('#items_unit').select2('data')[0].text,'kg');
        assert.equal($('#items_variant').val(),'1');
        assert.equal($('#items_tax').data('select2').options.get('placeholder'),'Choose a Tax');
    }, visit(path) {
        window.history.replaceState(null,'','#/'+path);
        window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    }};
}

test('checkout and F6 can alternate without hydrating the old editor, then initialize once',t=>{
    const {calls,visit,mounted,ready}=fixture(t,'sales/new');
    assert.equal(mounted(),0);
    visit('items/new/sale');
    visit('sales/new');
    assert.deepEqual(calls,[]);
    assert.equal(mounted(),0);
    visit('receivings/new');
    assert.deepEqual(calls,pickers);
    visit('sales/new');
    visit('receivings/new');
    assert.deepEqual(calls,pickers);
    ready();
});

test('ordinary receiving startup still has the item pickers immediately',t=>{
    const {calls,visit,ready}=fixture(t,'receivings/new');
    ready();
    assert.deepEqual(calls,pickers);
    visit('sales/new');
    visit('items');
    assert.deepEqual(calls,pickers);
});
