'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
const remove = source.slice(source.indexOf('    removeAddsalesLineRowItems:'), source.indexOf('    /*delete confirmation*/', source.indexOf('    removeAddsalesLineRowItems:')));

for (const scenario of ['enabled', 'disabled', 'unavailable', 'customer', 'dialog', 'navigation', 'another item', 'other control']) {
    test('last sale line focus with ' + scenario, async t => {
        const dom = new JSDOM(`<input id="sales_new_item_name"><input id="customer">
            <div id="touch_row_1"><button class="sale-line-del">Remove</button><input id="quantity"></div>`,
            {url:'https://pos.test/dashboard.html#/sales/new', runScripts:'outside-only'});
        t.after(() => dom.window.close());
        const w = dom.window;
        const $ = w.$ = require('jquery')(w);
        $.expr.pseudos.visible = el => !el.hidden;
        let resolve, reject;
        const preference = new Promise((ok,fail) => { resolve=ok; reject=fail; });
        w.db = {
            saleAutoFocus:{get:()=>preference},
            customerDisplay:{where:()=>({equals:()=>({delete(){}})})}
        };
        const sales = w.eval('({' + remove + '})');
        w.PosnicPro = {sales};
        Object.assign(sales, {SaleTableLineItems:{1:{}}, addLineTable:[],
            calculation:{salesTableRowCart(){}}, customerViewDisplay(){}, setDefaults(){}});
        $(scenario === 'other control' ? '#quantity' : '.sale-line-del').trigger('focus');
        sales.removeAddsalesLineRowItems('1');
        assert.equal($('#touch_row_1').length,0);
        if (scenario === 'customer') $('#customer').trigger('focus');
        if (scenario === 'dialog') $('body').append('<div class="modal show"></div>');
        if (scenario === 'navigation') w.location.hash = '#/sales/other/edit';
        if (scenario === 'another item') sales.addLineTable.push({});
        if (scenario === 'unavailable') reject(Error('Device storage unavailable'));
        else resolve({addSale:scenario !== 'disabled'});
        await new Promise(done => setImmediate(done));
        assert.equal(w.document.activeElement, scenario === 'enabled' ? $('#sales_new_item_name')[0] :
            scenario === 'customer' ? $('#customer')[0] : w.document.body);
    });
}
