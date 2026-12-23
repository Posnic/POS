const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/sales.js'), 'utf8');
function setup() {
    const { window } = new JSDOM('<div id="sales_new"><input id="query"><div id="sales_new_productList" class="loader-product"></div></div>', { pretendToBeVisual: true });
    const $ = require('jquery')(window);
    $.expr.pseudos.visible = el => el.style.display !== 'none';
    $.fn.number = function () {};
    const requests = [];
    const sales = { categoryMenu: { listCategories() {} }, draft: [{ price: 40 }] };
    let branch = 'shop', tick;
    const P = { sales, get: (params, done, fail) => requests.push({params, done, fail}),
        local: {get: key => key === 'branch_id_set' ? branch : ''}, resolveTile: () => ({}) };
    const start = source.indexOf('PosnicPro.sales.itemCache =');
    const stop = source.indexOf('    /* One tile for the whole family',start);
    const watcher = source.slice(source.indexOf('// Poll only the displayed page'), source.indexOf("$(window).on('focus.saleDrawer'"));
    new Function('PosnicPro','$','window','document','setInterval','PosnicBillingSearch',
        source.slice(start,stop) + '};\n' + watcher)(P,$,window,window.document,(fn,ms) => {
            assert.equal(ms,15000); tick=fn;
        },require('../api/src/helpers/billing-search'));
    sales.itemsMenu.variantPop = {close() {}};
    sales.itemsMenu.clickEffect = () => {};
    const respond = price => requests.shift().done({type:'success',data:{items:price ? [{id:'x',name:'Tea',selling_price:price}] : []}});
    sales.itemsMenu.onlineProductList('drinks',0);
    respond(40);
    return {sales, $, window, requests, tick, respond, switchShop: () => { branch='other'; }};
}
test('new sale refreshes a changed price without touching the draft, focus, page or scroll', () => {
    const {sales,$,requests,tick,respond,window} = setup();
    const panel = $('#sales_new_productList').scrollTop(95);
    $('#query').val('Tea').trigger('focus');
    const original = $('#item-lists')[0];
    tick(); tick();
    assert.equal(requests.length,1);
    assert.equal(requests[0].params.data.category_id,'drinks');
    respond(40);
    assert.equal($('#item-lists')[0],original);
    sales.itemCache._map.x = {at:Date.now()};
    window.dispatchEvent(new window.Event('online'));
    respond(65);
    assert.match($('.price').text(),/65\.00/);
    assert.equal(panel.scrollTop(),95);
    assert.equal(window.document.activeElement.id,'query');
    assert.deepEqual(sales.draft,[{price:40}]);
    assert.equal(sales.itemCache._map.x,undefined);
});
test('failure retries, removal and addition sync, stale branch response ignored', () => {
    const {requests,tick,respond,$,switchShop} = setup();
    tick(); assert.equal(requests[0].params.timeout,12000); requests.shift().fail();
    assert.match($('.price').text(),/40\.00/);
    tick(); respond(null);
    assert.equal($('.price').length,0);
    tick(); respond(75);
    assert.match($('.price').text(),/75\.00/);
    tick(); switchShop(); respond(99);
    assert.match($('.price').text(),/75\.00/);
});
test('hidden tabs, variant selection and parked orders are left alone', () => {
    const {sales,requests,tick,respond,$} = setup();
    $('#sales_new').hide(); tick(); $('#sales_new').show();
    sales.itemsMenu.variantPop._gid = 'size'; tick();
    assert.equal(requests.length,0);
    sales.itemsMenu.variantPop._gid = null; tick();
    $('#item-lists').replaceWith('<div id="item-lists">Parked</div>');
    respond(88); tick();
    assert.equal($('#item-lists').text(),'Parked');
    assert.equal(requests.length,0);
});
