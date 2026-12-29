const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/*
 * The keys a cashier uses while a queue waits.
 *
 * The screen-navigation shortcuts were bound through Mousetrap, which ignores
 * keystrokes inside inputs by design. That is right for the bare-letter
 * shortcuts - "s" must type an s in a customer's name - and precisely wrong for
 * the till actions, because the cursor is in the search box almost all the
 * time. So these are a plain keydown handler, and this test holds that apart.
 */
const SOURCE = path.join(__dirname, '..', 'frontend', 'static', 'script', 'js',
  'custom-shortcutkey.js');
const source = fs.readFileSync(SOURCE, 'utf8');

test('navigation ignores dialogs and focused editors, but works on the page', () => {
  const vm = require('node:vm');
  const document = { activeElement: null, querySelector: () => null };
  const mousetrap = { stopCallback: (_event, element) => element.tagName === 'INPUT' };
  const context = { document, Mousetrap: mousetrap, PosnicPro: { userACL: { branch: { write: true } } } };
  const start = source.indexOf('function aclCan(');
  const end = source.indexOf('Mousetrap.bind', start);
  vm.runInNewContext(source.slice(start, end), context);
  assert.equal(context.aclCan('branch', 'write'), true);
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
    document.activeElement = { tagName };
    assert.equal(context.aclCan('branch', 'write'), false);
    assert.equal(context.aclCan('branch', 'write', { ctrlKey: true }), true);
  }
  document.activeElement = { isContentEditable: true };
  assert.equal(context.aclCan('branch', 'write'), false);
  document.activeElement = { tagName: 'BODY' };
  document.querySelector = () => ({});
  assert.equal(context.aclCan('branch', 'write'), false);
  document.querySelector = () => null;
  assert.equal(context.aclCan('branch', 'write'), true);
  assert.equal(context.aclCan('branch', 'read'), false);
  const input = { tagName: 'INPUT' };
  assert.equal(mousetrap.stopCallback({ ctrlKey: true }, input, 'ctrl+1'), false);
  assert.equal(mousetrap.stopCallback({ ctrlKey: false }, input, 's'), true);
  document.querySelector = () => ({});
  assert.equal(context.aclCan('branch', 'write', { ctrlKey: true }), false);
  assert.equal(mousetrap.stopCallback({ ctrlKey: true }, input, 'ctrl+1'), true);
});

test('documented Ctrl+1 navigates from a focused search field', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<input id="search"><div class="tool-container"></div>', {
    url: 'https://shop.example/dashboard.html#/dashboard', runScripts: 'outside-only',
  });
  const w = dom.window;
  w.$ = w.jQuery = require('jquery')(w);
  let route;
  w.hasher = { setHash: (value) => { route = value; } };
  w.PosnicPro = { userACL: { sales: { write: true } } };
  // Load the real always-present account dialogs: a hidden timeout dialog
  // must not claim to be open and suppress every navigation shortcut.
  w.document.body.insertAdjacentHTML('beforeend', fs.readFileSync(
    path.join(__dirname, '..', 'frontend/modals/change_password.html'), 'utf8'));
  assert.equal(w.document.querySelector('.modal.show'), null);
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'frontend/static/script/js/plugins/mousetrap.min.js'), 'utf8'));
  w.eval(source);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise((resolve) => w.setTimeout(resolve, 0));
  try {
    w.Mousetrap.trigger('ctrl+1');
    assert.equal(route, 'sales/new', 'navigation binding loaded');
    route = undefined;
    w.document.getElementById('search').focus();
    const event = new w.KeyboardEvent('keydown', { key: '1', code: 'Digit1', ctrlKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'which', { value: 49 });
    Object.defineProperty(event, 'keyCode', { value: 49 });
    w.document.getElementById('search').dispatchEvent(event);
    assert.equal(route, 'sales/new');
    route = undefined;
    const letter = new w.KeyboardEvent('keypress', { key: 's', code: 'KeyS', bubbles: true, cancelable: true });
    Object.defineProperty(letter, 'which', { value: 115 });
    Object.defineProperty(letter, 'keyCode', { value: 115 });
    w.document.getElementById('search').dispatchEvent(letter);
    assert.equal(route, undefined, 'a bare letter must remain available for typing');
    const modal = w.document.createElement('div');
    modal.className = 'modal show';
    w.document.body.appendChild(modal);
    w.document.getElementById('search').dispatchEvent(event);
    assert.equal(route, undefined, 'a dialog must suppress navigation');
  } finally { dom.window.close(); }
});

test('function keys work when desktop events expose only a key code', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<button id="holdSaleButton">Hold</button>', {
    url: 'https://shop.example/dashboard.html#/sales/new', runScripts: 'outside-only',
  });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'frontend/static/script/js/jquery.min.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(__dirname, '..', 'frontend/static/script/js/plugins/mousetrap.min.js'), 'utf8'));
  w.PosnicPro = { userACL: { sales: { write: true } } };
  let held = 0;
  w.$('#holdSaleButton').on('click', () => { held += 1; });
  w.eval(source);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise(resolve => w.setTimeout(resolve, 10));
  try {
    w.$(w.document).trigger(w.$.Event('keydown', { which: 115, keyCode: 115 }));
    assert.equal(held, 1);
    w.PosnicPro.userACL.sales.write = false;
    w.$(w.document).trigger(w.$.Event('keydown', { which: 115, keyCode: 115 }));
    assert.equal(held, 1, 'fallback must not bypass permission checks');
    w.PosnicPro.userACL.sales.write = true;
    w.document.body.insertAdjacentHTML('beforeend', '<div class="modal show"></div>');
    w.$(w.document).trigger(w.$.Event('keydown', { which: 115, keyCode: 115 }));
    assert.equal(held, 1, 'fallback must not act behind a dialog');
  } finally { w.close(); }
});

test('the till actions are function keys, not letters', () => {
  // Letters cannot be bound here: the cursor lives in the search box, and a
  // shortcut that eats a keystroke from a product name is worse than no
  // shortcut. Function keys insert nothing.
  for (const key of ['F2', 'F4', 'F8', 'F9']) {
    assert.ok(source.includes(key + ':'), 'no binding for ' + key);
  }
});

test('they are bound outside Mousetrap, which would swallow them', () => {
  const block = source.slice(source.indexOf('var TILL_KEYS'));
  assert.ok(!/Mousetrap\.bind/.test(block.slice(0, block.indexOf('$(document).bind("keydown"'))),
    'till keys must not go through Mousetrap');
});

test('a dialog suppresses them, so one press cannot become two sales', () => {
  // The payment dialog has its own buttons and its own Enter handling.
  assert.match(source, /\.modal\.show/);
});

test('completing and holding a sale still check write permission', () => {
  const block = source.slice(source.indexOf('var TILL_KEYS'), source.indexOf('labelTillButtons'));
  for (const key of ['F4', 'F8', 'F9']) {
    const at = block.indexOf(key + ':');
    assert.ok(block.slice(at, at + 200).includes("needs: 'write'"),
      key + ' must require sales write');
  }
});

test('searching does not, because reading is not writing', () => {
  const block = source.slice(source.indexOf('var TILL_KEYS'), source.indexOf('labelTillButtons'));
  const at = block.indexOf('F2:');
  assert.ok(!block.slice(at, at + 200).includes('needs:'),
    'focusing the search box should not need write access');
});

test('they only fire on the new sale screen', () => {
  assert.match(source, /window\.location\.hash\.slice\(1\) !== '\/sales\/new'/);
});

test('the buttons say which key they are', () => {
  // A shortcut nobody is told about is a shortcut nobody uses. The label goes
  // on the button itself rather than in a manual.
  assert.match(source, /labelTillButtons/);
  assert.ok(source.includes("'#holdSaleButton', 'F4'"));
  assert.ok(source.includes("'#sales_new .change-pay-text', 'F9'"));
});

test('F9 opens payment through the visible Pay control without submitting a sale', () => {
  const at = source.indexOf('F9:');
  const action = source.slice(at, source.indexOf('\n        }', at));
  assert.match(action, /change-pay-text:visible/);
  assert.doesNotMatch(action, /cartOrderSubmit/);
});

/*
 * Two handlers answering the same key.
 *
 * Ctrl+L was bound to Expenses here and to the lock in lock-screen.js, on
 * separate document listeners, so both ran: the till locked and the page
 * navigated behind it, and whoever unlocked found a different screen with the
 * cart gone. Nothing errors when this happens, which is why it needs a test
 * rather than a careful reading.
 */
const LOCK_SOURCE = fs.readFileSync(
  path.join(__dirname, '..', 'frontend', 'static', 'script', 'js', 'core', 'lock-screen.js'),
  'utf8');

test('Ctrl+L belongs to the lock and to nothing else', () => {
  assert.ok(/e\.key === 'l' \|\| e\.key === 'L'/.test(LOCK_SOURCE),
    'the lock should still claim Ctrl+L');
  assert.ok(!/Mousetrap\.bind\(\[[^\]]*'ctrl\+l'/.test(source),
    'navigation must not also claim Ctrl+L');
});

test('the keys the shell claims are not also claimed by the page', () => {
  /*
   * An accelerator in the Electron menu is handled before the page sees the
   * key, so a page binding on the same combination is simply dead on the
   * desktop while still working in a browser - which is the kind of difference
   * that gets reported as "the shortcut works on my laptop".
   */
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const shellKeys = [...main.matchAll(/accelerator: 'CmdOrCtrl\+([A-Z])'/g)]
    .map((m) => 'ctrl+' + m[1].toLowerCase());

  const pageKeys = [...source.matchAll(/Mousetrap\.bind\(\[([^\]]+)\]/g)]
    .flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/['"]/g, '')));

  const clash = shellKeys.filter((k) => pageKeys.includes(k));
  assert.deepStrictEqual(clash, [],
    'these keys are claimed by both the menu and the page: ' + clash.join(', '));
});


test('F3 and F6 open existing create forms with both permissions and no sale submission', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<input id="search"><div id="cart">Unsaved sale</div>', {
    url: 'https://shop.example/#/sales/new', runScripts: 'outside-only'
  });
  const w = dom.window;
  w.$ = w.jQuery = require('jquery')(w);
  const routes = [];
  w.hasher = { setHash: value => routes.push(value) };
  w.PosnicPro = { userACL: { sales: { write: true }, customer: { write: true }, item: { write: true } } };
  w.Mousetrap = { bind() {}, stopCallback() {} };
  w.eval(source);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise(resolve => w.setTimeout(resolve, 10));
  try {
    const press = (key, extra = {}) => w.$(w.document).trigger(w.$.Event('keydown', { key, ...extra }));
    w.document.getElementById('search').focus();
    press('F3'); press('F6');
    assert.deepEqual(routes, ['sales/customers/new', 'items/new/sale']);
    assert.equal(w.document.getElementById('cart').textContent, 'Unsaved sale');
    routes.length = 0;
    w.PosnicPro.userACL.customer.write = false; press('F3');
    w.PosnicPro.userACL.item.write = false; press('F6');
    w.PosnicPro.userACL.customer.write = true;
    press('F3', { repeat: true }); press('F3', { ctrlKey: true });
    w.document.body.insertAdjacentHTML('beforeend', '<div class="infobar-settings-sidebar sidebarshow"></div>');
    press('F3');
    assert.deepEqual(routes, []);
  } finally { dom.window.close(); }
});


test('sale create shortcuts resolve through the real router to the intended module', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('', { url: 'https://shop.example/#/sales/new', runScripts: 'outside-only' });
  const w = dom.window;
  w.$ = w.jQuery = require('jquery')(w);
  const opened = [];
  w.PosnicPro = { local: { get: () => '' }, items: { triggerAddNew: () => opened.push('item') }, customers: { triggerModules: () => opened.push('customer') } };
  w.hasher = { initialized: { add() {} }, changed: { add() {} }, init() {}, getHash: () => 'sales/new' };
  for (const file of ['signals.min.js', 'crossroads.min.js', 'routes.js']) {
    w.eval(fs.readFileSync(path.join(__dirname, '../frontend/static/script/js', file), 'utf8'));
  }
  w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise(resolve => w.setTimeout(resolve, 10));
  try {
    w.crossroads.parse('sales/customers/new');
    w.crossroads.parse('items/new/sale');
    assert.deepEqual(opened, ['customer', 'item']);
  } finally { dom.window.close(); }
});

test('sale guide filters live actions, protects the cart and respects permissions', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(__dirname, '../frontend/modules/sales_write.html'), 'utf8');
  const dom = new JSDOM(html + fs.readFileSync(path.join(__dirname, '../frontend/modals/shortcuts.html'), 'utf8'), { url: 'https://shop.example/#/sales/new', runScripts: 'outside-only' });
  const w = dom.window;
  try {
    const d = w.document;
    const $ = w.$ = w.jQuery = require('jquery')(w);
    $.expr.pseudos.visible = el => ['sales_new_customer_name', 'sale_add_discount'].includes(el.id);
    const dialog = d.querySelector('#sale_keys');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    let discounts = 0;
    let submits = 0;
    $('#sale_add_discount').on('click', event => { event.preventDefault(); discounts++; });
    w.PosnicPro = { userACL: { sales: { write: true } }, sales: { addSale: { cartOrderSubmit() { submits++; } } } };
    w.Mousetrap = { bind() {}, stopCallback() {} };
    w.eval(source);
    d.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
    await new Promise(resolve => w.setTimeout(resolve, 20));
    const press = (key, extra = {}) => d.dispatchEvent(new w.KeyboardEvent('keydown', {
      key, altKey: true, bubbles: true, cancelable: true, ...extra
    }));
    press('c');
    assert.equal(d.activeElement.id, 'sales_new_customer_name');
    press('5', { repeat: true });
    press('5', { isComposing: true });
    press('5', { ctrlKey: true });
    press('5', { altKey: false });
    assert.equal(discounts, 0);
    press('5');
    assert.equal(discounts, 1);
    press('/');
    assert.ok(dialog.open);
    assert.doesNotMatch(dialog.textContent, /Add customer|Quick sale/);
    press('F9', { altKey: false });
    assert.equal(submits, 0);
    $('#sale_keys input').val('discount').trigger('input');
    const results = d.querySelectorAll('#sale_keys_list button:not([hidden])');
    assert.equal(results.length, 1);
    results[0].click();
    assert.equal(discounts, 2);
    assert.equal(dialog.open, false);
    const tender = $('#infobar-settings-sidebar-tender-details').addClass('sidebarview');
    $('#payment_id').html('<button class="btn-payment-method">Card</button>');
    $.expr.pseudos.visible = () => true;
    press('1');
    assert.equal(d.activeElement.textContent, 'Card');
    press('F9', { altKey: false });
    press('Enter', { ctrlKey: true, altKey: false, keyCode: 13 });
    assert.equal(submits, 0);
    tender.removeClass('sidebarview');
    let payments = 0;
    $('#sales_new .change-pay-text').on('click', event => { event.preventDefault(); payments++; });
    press('F9', { altKey: false });
    assert.equal(payments, 1);
    assert.equal(submits, 0);
    w.PosnicPro.userACL.sales.write = false;
    press('5');
    assert.equal(discounts, 2);
  } finally { w.close(); }
});

test('personal keys isolate cashiers and branches, protect defaults and recheck page access', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(__dirname, '../frontend/modals/shortcuts.html'), 'utf8');
  const dom = new JSDOM(html + '<div id="items" class="page_loader"><button id="example">Remove product</button></div>', {
    url: 'https://shop.example/#/sales/new', runScripts: 'outside-only'
  });
  const w = dom.window;
  try {
    const $ = w.$ = w.jQuery = require('jquery')(w);
    $.expr.pseudos.visible = () => true;
    const dialog = $('#sale_keys')[0];
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    const local = { userid: 'a', branch_id_set: 'one' };
    const scope = 'posnic.keys.v1.["a","one"]';
    const extension = 'page:keyboard-sale.ext-wrap';
    // Classic uses Alt+W for weight. It must preserve the Modern assignment.
    w.localStorage.setItem(scope, JSON.stringify({ [extension]: 'Alt+W' }));
    const routes = [];
    let pages = [{ hash: 'items', name: 'Products' }];
    w.PosnicPro = { userACL: { sales: { write: true }, customer: { write: true } },
      local: { get: k => local[k] }, palette: { shortcutPages: () => pages } };
    w.hasher = { setHash: value => routes.push(value) };
    w.Mousetrap = { bind() {}, stopCallback() {} };
    w.eval(source);
    w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
    await new Promise(resolve => w.setTimeout(resolve, 20));
    const key = (key, altKey = false) => $(w.document).trigger($.Event('keydown', { key, altKey }));
    const prompt = $('<div class="swal2-container"><div class="swal2-modal swal2-show"></div></div>').appendTo('body');
    key('/', true);
    assert.equal(dialog.open, false);
    prompt.children().removeClass('swal2-show').addClass('swal2-hide').hide();
    key('/', true);
    assert.equal($('#keys_manage').text(), 'Edit shortcuts');
    $('#sale_keys input').val('Add customer').trigger('input');
    $('#keys_manage').click();
    assert.equal($('#keys_action').val(), 'F3');
    assert.equal($('#keys_editor').prop('hidden'), false);
    const record = (key, options = {}) => $('#keys_choice')[0].dispatchEvent(
      new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
    assert.equal($('#keys_choice')[0].readOnly, true);
    assert.equal(w.document.activeElement.id, 'keys_choice');
    assert.equal($('#keys_choice').val(), '');
    assert.equal($('#keys_current').text(), 'F3');
    assert.equal($('#keys_save').prop('disabled'), true);
    record('k', { ctrlKey: true });
    assert.equal($('#keys_save').prop('disabled'), true);
    record('F9');
    assert.equal($('#keys_save').prop('disabled'), true);
    record('F7');
    $('#keys_save').click();
    assert.match($('#keys_result').text(), /saved/);
    assert.equal(JSON.parse(w.localStorage.getItem(scope))[extension], 'Alt+W');
    const customerRow = $('#sale_keys_list button').filter((_, el) => el.textContent.includes('Add customer'));
    assert.equal(customerRow.find('kbd').text(), 'F7');
    assert.match(customerRow.find('small').text(), /F3/);
    $('#keys_manage').click();
    assert.equal($('#keys_editor').prop('hidden'), true);
    assert.equal($('#sale_keys input').val(), 'Add customer');
    assert.equal($('#sale_keys_list kbd').text(), 'F7');
    assert.equal(routes.length, 0);
    $('#keys_manage').click();
    $('#keys_group').val('nav').trigger('change');
    $('#keys_choice').val('F7').trigger('change');
    assert.equal($('#keys_save').prop('disabled'), true);
    record('j', { ctrlKey: true, shiftKey: true });
    assert.equal($('#keys_choice').val(), 'Ctrl+Shift+J');
    $('#keys_save').click();
    dialog.close();
    const custom = () => w.document.dispatchEvent(new w.KeyboardEvent('keydown', {
      key: 'J', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true
    }));
    key('F3'); key('F7'); custom();
    assert.deepEqual(routes, ['sales/customers/new', 'items']);
    pages = [];
    custom();
    local.userid = 'b';
    key('F7'); key('j', true);
    local.userid = 'a';
    local.branch_id_set = 'two';
    key('F7');
    assert.equal(routes.length, 2);
    local.branch_id_set = 'one';
    w.history.replaceState(null, '', '#/items');
    key('F7');
    assert.equal(routes.length, 2);
    let clicks = 0;
    $('#example').click(() => clicks++);
    key('/', true);
    $('#sale_keys_list button').first().click();
    assert.equal(w.document.activeElement.id, 'example');
    assert.equal(clicks, 0);
    w.PosnicPro.showKeys(true);
    $('#keys_group').val('page').trigger('change');
    record('z');
    $('#keys_save').click();
    dialog.close();
    $('#example').trigger('blur');
    const input = $('<input>').appendTo(w.document.body).trigger('focus');
    input[0].dispatchEvent(new w.KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true }));
    assert.equal(w.document.activeElement, input[0]);
    input.trigger('blur');
    key('z');
    assert.equal(w.document.activeElement.id, 'example');
    assert.equal(clicks, 0);
    w.PosnicPro.showKeys(true);
    $('#keys_action').val('F3').trigger('change');
    $('#keys_reset').click();
    assert.equal(JSON.parse(w.localStorage.getItem(scope))[extension], 'Alt+W');
    dialog.close();
    w.history.replaceState(null, '', '#/sales/new');
    key('F3'); key('F7');
    assert.equal(routes.length, 3);
  } finally { w.close(); }
});

test('creation keys focus only, follow the visible page, and keep dialogs isolated', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM(`<div class="page_loader" id="purchaseorders_new">
    <input id="po_item_search"><input id="po_supplier_name"><input class="po-line-qty">
    <button id="po_save_ordered">Create</button></div>
    <div id="kot_v2" class="page_loader" hidden>
    <button class="kv2-table">A</button><button class="kv2-table">B</button></div>
    <dialog id="captain-payments"><button data-action="record" class="cp-primary">Record</button></dialog>`
    + fs.readFileSync(path.join(__dirname, '../frontend/modals/shortcuts.html'), 'utf8'),
    { url:'https://shop.example/#/purchaseorders/new', runScripts:'outside-only' });
  const w = dom.window, d = w.document;
  try {
    const $ = w.$ = w.jQuery = require('jquery')(w);
    $.expr.pseudos.visible = el => !el.closest('[hidden]');
    w.Mousetrap = { bind() {}, stopCallback() {} };
    w.PosnicPro = {userACL:{}, palette:{shortcutPages:()=>[{hash:'items/new',name:'Add Item'},{hash:'sales',name:'History'}]}};
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    let clicks = 0;
    $('button').on('click', () => clicks++);
    w.eval(source);
    d.dispatchEvent(new w.Event('DOMContentLoaded',{bubbles:true}));
    await new Promise(resolve => w.setTimeout(resolve,20));
    const press = (key, opts={}) => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...opts}));
    press('F2'); assert.equal(d.activeElement.id,'po_item_search');
    press('F3'); assert.equal(d.activeElement.id,'po_supplier_name');
    press('F7'); assert.equal(d.activeElement.className,'po-line-qty');
    press('F9',{repeat:true}); assert.equal(d.activeElement.className,'po-line-qty');
    press('F9'); assert.equal(d.activeElement.id,'po_save_ordered');
    press('m',{altKey:true});
    assert.equal($('#keys_group').val(),'create');
    assert.equal($('#sale_keys_list button').length,1);
    assert.match($('#sale_keys_list').text(),/Add Item/);
    d.getElementById('sale_keys').close();
    d.getElementById('purchaseorders_new').hidden = true;
    d.getElementById('kot_v2').hidden = false;
    press('F7'); assert.equal(d.activeElement.textContent,'A');
    press('ArrowRight'); assert.equal(d.activeElement.textContent,'B');
    d.getElementById('kot_v2').hidden = true;
    d.body.insertAdjacentHTML('beforeend', '<div id="items_v2" class="page_loader"><div class="iv2-tab-panel" hidden><input id="iv2-barcode"></div></div>');
    w.PosnicPro.itemsV2Workspace = {reveal(input) { input.parentElement.hidden = false; }};
    press('F6'); assert.equal(d.activeElement.id,'iv2-barcode');
    const payment = d.getElementById('captain-payments');
    payment.open = true; d.activeElement.blur();
    press('F9'); assert.equal(d.activeElement.dataset.action,'record');
    assert.equal(clicks,0);
  } finally { w.close(); }
});

test('KeyTips reflect personal keys, stay scoped to tender and dismiss without taking focus', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="sales_new" class="page_loader"><input id="sales_new_item_name"><button id="holdSaleButton">Hold</button><button id="clearSaleButton" disabled>Clear</button></div>' +
    '<div id="infobar-settings-sidebar-tender-details"><div id="payment_id"><button class="btn-payment-method">Card</button></div></div>' +
    fs.readFileSync(path.join(__dirname, '../frontend/modals/shortcuts.html'), 'utf8'),
    { url:'https://shop.example/#/sales/new', runScripts:'outside-only', pretendToBeVisual:true });
  const w = dom.window, d = w.document;
  try {
    const $ = w.$ = w.jQuery = require('jquery')(w);
    $.expr.pseudos.visible = el => !el.closest('[hidden]');
    w.HTMLElement.prototype.getBoundingClientRect = function () {
      const left = this.id === 'holdSaleButton' ? 220 : 50;
      return {left,right:left+100,width:100,height:40,top:100,bottom:140};
    };
    const dialog = d.getElementById('sale_keys');
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    w.PosnicPro = {userACL:{sales:{write:true}},local:{get:k=>k==='userid'?'u':'b'}};
    w.Mousetrap = { bind() {}, stopCallback() {} };
    const profile = 'posnic.keys.v1.["u","b"]';
    w.localStorage.setItem(profile, JSON.stringify({F2:'F10'}));
    w.eval(source);
    d.dispatchEvent(new w.Event('DOMContentLoaded',{bubbles:true}));
    await new Promise(resolve => w.setTimeout(resolve,20));
    const press = key => d.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const badges = () => [...d.querySelectorAll('#posnic-keytips kbd')].map(el => el.textContent);
    const input = d.getElementById('sales_new_item_name');
    input.focus();
    press('F1');
    assert.deepEqual(badges(),['F10','F4']);
    assert.equal(d.activeElement,input);
    assert.equal(press('Escape'),false);
    assert.deepEqual(badges(),[]);
    w.PosnicPro.showKeys(false);
    d.getElementById('keys_show_tips').click();
    assert.equal(dialog.open,false);
    assert.deepEqual(badges(),['F10','F4']);
    press('F10');
    assert.deepEqual(badges(),[]);
    assert.equal(d.activeElement,input);
    $('#infobar-settings-sidebar-tender-details').addClass('sidebarview');
    press('F1');
    assert.deepEqual(badges(),['Alt+1']);
    assert.equal(d.querySelector('#posnic-keytips kbd').style.top,'136px');
    press('F1');
    assert.deepEqual(badges(),[]);
    $('#infobar-settings-sidebar-tender-details').removeClass('sidebarview');
    w.localStorage.setItem(profile,JSON.stringify({F2:'F1'}));
    press('F1');
    assert.deepEqual(badges(),[]);
    w.PosnicPro.showKeys(true);
    assert.equal(d.getElementById('keys_f1_hint').hidden,true);
  } finally { w.close(); }
});

test('shortcut editing sits beside the profile guide and stays out of settings headings', () => {
  const { JSDOM } = require('jsdom');
  const layout = file => fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8');
  const dom = new JSDOM(layout('layouts/header.html'));
  const doc = dom.window.document;
  const row = doc.querySelector('.userbox button[data-key-guide]').closest('li');
  const edit = row.querySelector('button[data-key-settings]');
  const guide = row.querySelector('button[data-key-guide]');
  assert.ok(guide.querySelector('svg[aria-hidden=true]'));
  assert.equal(guide.title, 'View shortcut keys');
  assert.equal(edit.title, 'Edit shortcuts');
  assert.equal(row.querySelectorAll('button[data-toggle=tooltip]').length, 2);
  assert.equal(edit.getAttribute('aria-label'), 'Edit shortcuts');
  assert.equal(doc.querySelectorAll('[data-key-settings]').length, 1);
  assert.doesNotMatch(layout('modules/settings_write.html'), /data-key-settings/);
  dom.window.close();
});


function checkoutProfile() {
  const local = { userid: 'test', branch_id_set: 'one' };
  const store = new Map();
  const context = { window: {}, localStorage: {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
  } };
  const file = path.join(__dirname, '../frontend/modern/till-keys.js');
  require('node:vm').runInNewContext(fs.readFileSync(file, 'utf8'), context);
  const keys = context.window.createTillKeys(['F2', 'F3', 'F9'], { get: key => local[key] });
  return { keys, local, store, scope: keys.profile() };
}

test('Modern save and reset preserve inactive Classic and optional shortcuts', () => {
  const { keys, local, store, scope } = checkoutProfile();
  const profile = { 'Alt+W': 'F13', 'Alt+7': 'F14', F8: 'F15', 'page:items': 'F17' };
  store.set(scope, JSON.stringify(profile));
  assert.equal(keys.mapping().has('Alt+7'), false);
  assert.equal(keys.save(scope, 'F2', 'F16'), true);
  assert.deepEqual(JSON.parse(store.get(scope)), { ...profile, F2: 'F16' });
  assert.equal(keys.save(scope, 'F2', null), true);
  assert.deepEqual(JSON.parse(store.get(scope)), profile);
  assert.equal(keys.mapping().get('F2'), 'F2');
  local.branch_id_set = 'two';
  assert.equal(keys.save(scope, 'F2', 'F20'), false);
  assert.equal(store.size, 1);
});

test('inactive assignments cannot be silently reused by another shared action', () => {
  const { keys, store, scope } = checkoutProfile();
  const saved = JSON.stringify({ 'Alt+W': 'F13' });
  store.set(scope, saved);
  assert.ok(keys.check('F2', 'F13').owner);
  assert.equal(keys.save(scope, 'F2', 'F13'), false);
  assert.equal(store.get(scope), saved);
});

test('Modern preserves an unreadable profile instead of replacing it on save', () => {
  const { keys, store, scope } = checkoutProfile();
  for (const damaged of ['{', '[]', 'null']) {
    store.set(scope, damaged);
    assert.equal(keys.save(scope, 'F2', 'F13'), false);
    assert.equal(store.get(scope), damaged);
  }
});

test('programmable keys F13 to F24 and international chords survive profile reload', () => {
  const { keys, scope } = checkoutProfile();
  for (let index = 13; index <= 24; index++) {
    const key = 'F' + index;
    assert.equal(keys.save(scope, 'F2', keys.chord({ key })), true);
    assert.equal(keys.mapping().get('F2'), key);
  }
  assert.equal(keys.save(scope, 'F2', 'F25'), false);
  assert.equal(keys.save(scope, 'F2', keys.chord({ key: 'Ж', altKey: true })), true);
  assert.equal(keys.mapping().get('F2'), 'Alt+Ж');
  assert.equal(keys.chord({ key: 'Ж', isComposing: true }), '');
  assert.equal(keys.chord({ key: 'x', getModifierState: key => key === 'AltGraph' }), '');
});
