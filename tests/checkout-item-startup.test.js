'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync('frontend/static/script/js/modules/js/items.js', 'utf8');
const start = source.indexOf('    function inCheckout()');
const end = source.indexOf('    var defaultsupplierData', start);
const pickers = ['Category','Supplier','Variant','Tax','Unit'];

function fixture(t, route, pack={}) {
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
    window.eval(core.slice(core.indexOf('PosnicPro.i18n = {'),core.indexOf('PosnicPro.i18n.load().then(function () { PosnicPro.i18n.apply();')));
    window.PosnicPro.i18n._dict=pack;
    window.eval('PosnicPro.items.pickerOptions='+source.match(/pickerOptions: (function[\s\S]*?\n    \}),/)[1]);
    window.PosnicPro.items.drawIconChoices=()=>icons++;
    assert.ok(start>=0 && end>start);
    window.eval('(function(){'+source.slice(start,end)+'})();');
    return {calls, mounted, ready() {
        assert.equal(icons,1);
        assert.equal(mounted(),4);
        assert.equal($('#items_unit').select2('data')[0].text,'kg');
        assert.equal($('#items_variant').val(),'1');
        for(const [field,key,fallback] of [
            ['category','lang_choose_a_category_2','Choose a category'],
            ['variant','lang_choose_a_variant','Choose a Variant'],
            ['tax','lang_module_tax','Tax']
        ]){
            const control=$('#items_'+field);
            const expected=pack[key]||fallback;
            assert.equal(control.data('select2').options.get('placeholder'),expected);
            control.val(null).trigger('change.select2');
            const label=control.next().find('.select2-selection__placeholder');
            assert.equal(label.text(),expected);
            window.PosnicPro.i18n.restore();
            assert.equal(label.text(),fallback);
            window.PosnicPro.i18n.apply();
            assert.equal(label.text(),expected);
        }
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

for(const locale of ['ta','ar']){
    test('deferred item pickers display the active '+locale+' translations',t=>{
        const pack={};
        const {visit,ready}=fixture(t,'sales/new',pack);
        Object.assign(pack,require('../languages/'+locale+'.json'));
        visit('receivings/new');
        ready();
    });
}

test('ordinary receiving startup still has the item pickers immediately',t=>{
    const {calls,visit,ready}=fixture(t,'receivings/new');
    ready();
    assert.deepEqual(calls,pickers);
    visit('sales/new');
    visit('items');
    assert.deepEqual(calls,pickers);
});
