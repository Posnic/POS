const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const source = require('node:fs').readFileSync(require.resolve('../frontend/static/script/js/modules/js/sales.js'), 'utf8');

function setup() {
    const dom = new JSDOM('<div id="sales"><div id="sales_new_productList" class="loader-product"></div><div id="sales_new_categoryList" class="loader-category"></div></div>');
    const $ = require('jquery')(dom.window);
    $.expr.pseudos.visible = el => el.style.display !== 'none';
    const requests = [], errors = [], sales = {};
    let focus;
    const context = {
        $, jQuery: $, document: {hidden: false}, setInterval() {},
        window: {addEventListener(name, cb) { if (name === 'focus') focus = cb; }},
        PosnicPro: {sales, local: {get() {}}, i18n: {t: (_, fallback) => fallback},
            get(url, ok, fail) { requests.push({url, ok, fail}); },
            alert(type, message) { errors.push(message); }}
    };
    function load(start, end = '\n};') {
        const a = source.indexOf(start), b = source.indexOf(end, a);
        assert.ok(a >= 0 && b > a);
        vm.runInNewContext(source.slice(a, b + end.length), context);
    }
    load('PosnicPro.sales.beginShelfLoad =');
    for (const name of ['itemCache', 'loadSalesTilePage', 'itemsMenu', 'categoryMenu', 'recentMenu', 'parkedMenu']) {
        load('PosnicPro.sales.' + name + ' =');
    }
    load('// Read-only invalidation;', '})();');
    sales.itemsMenu.clickEffect = () => {};
    return {sales, $, requests, errors, focus};
}

test('late categories cannot erase the parked sale list or leave a spinner', () => {
    const {sales, $, requests} = setup();
    sales.categoryMenu.listCategories();
    sales.parkedMenu.list();
    requests[0].ok({type:'success', data:[]});
    assert.equal($('#parked_sales_table').length, 1);
    assert.equal($('.loadingSpinner').length, 1);
    requests[1].ok({data:'[]'});
    assert.equal($('.loadingSpinner').length, 0);
});

test('availability changes during a parked request preserve the selected tab', () => {
    const {sales, $, requests, focus} = setup();
    sales.parkedMenu.list();
    focus();
    requests[1].ok({revision:'rev2', hidden:['hidden']});
    assert.equal(requests.length, 2);
    assert.equal(sales.hiddenProducts[0], 'hidden');
    requests[0].ok({data:'[]'});
    assert.equal($('#parked_sales_table').length, 1);
    assert.equal($('.loadingSpinner').length, 0);
});

test('refresh during pagination retries the requested category and offset', () => {
    const {sales, $, requests, focus, errors} = setup();
    sales.itemsMenu.onlineProductList('bread', 96);
    focus();
    requests[1].ok({revision:'rev3', hidden:[]});
    assert.equal(requests[2].url.data.category_id, 'bread');
    assert.equal(requests[2].url.data.offset, 96);
    requests[0].fail({});
    assert.equal($('.loadingSpinner').length, 1);
    requests[2].fail({});
    assert.equal(errors.length, 1);
    assert.equal($('.loadingSpinner').length, 0);
});

test('superseded failures stay quiet and current offline requests end loading', () => {
    const {sales, $, requests, errors} = setup();
    sales.recentMenu.salesList();
    sales.categoryMenu.listCategories();
    requests[0].fail({responseText:'offline'});
    assert.equal(errors.length, 0);
    requests[1].fail({});
    assert.equal(errors.length, 1);
    assert.equal($('.loadingSpinner').length, 0);
});

test('the shelf blocks old tiles during reload and restores their prior state on failure', () => {
    const {sales, $, requests} = setup();
    const shelf = $('#sales_new_productList');
    shelf.html('<div id="item-lists"></div><div id="disabled" inert></div>');
    sales.itemsMenu.onlineProductList('bread', 48);
    assert.equal(shelf.attr('aria-busy'), 'true');
    assert.equal($('#item-lists').is('[inert]'), true);
    sales.itemsMenu.onlineProductList('bread', 96);
    requests[0].fail({});
    assert.equal($('#item-lists').is('[inert]'), true);
    requests[1].fail({});
    assert.equal($('#item-lists').is('[inert]'), false);
    assert.equal($('#disabled').is('[inert]'), true);
    assert.equal(shelf.is('[aria-busy]'), false);
});
