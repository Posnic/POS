'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { getRequestDeviceId } = require('../api/src/utils/device-id.util');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'frontend/static/script/js', file), 'utf8');
const ajax = read('core/ajax.js');
const users = read('modules/js/users.js');
const sales = read('modules/js/sales.js');
const registers = read('modules/js/registers.js');

function loadClient(storage = new Map(), userAgent = 'Electron/40') {
  const requests = [];
  const context = {
    PosnicPro: {}, API_URL: '/api/', navigator: { userAgent },
    window: { crypto: webcrypto, addEventListener() {}, location: { hash: '#/sales/new' } },
    localStorage: {
      getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
    },
    setTimeout() {}, console: { log() {} },
    $: { ajax: (options) => { requests.push(options); return { done() {}, fail() {} }; } },
  };
  vm.runInNewContext(ajax, context);
  const request = () => {
    context.PosnicPro.request({ url: 'sales/sale' }, () => {});
    const header = requests.at(-1).headers['X-Device-Id'];
    return getRequestDeviceId({ headers: { 'x-device-id': header, 'user-agent': userAgent }, ip: 'new-network' });
  };
  return { context, request, requests };
}

test('register identity survives an app update and restart', () => {
  const storage = new Map();
  const before = loadClient(storage, 'Electron/39').request();
  const after = loadClient(storage, 'Electron/40').request();
  assert.equal(after, before);
  assert.notEqual(loadClient(new Map()).request(), before, 'a separate till must have a separate lock');
});

test('a malformed saved device ID is replaced once', () => {
  const client = loadClient(new Map([['posnic_request_device_id', '[object Object]']]));
  const first = client.request();
  assert.equal(client.request(), first);
  assert.match(client.requests[0].headers['X-Device-Id'], /^[a-f0-9]{32}$/);
});

test('unavailable browser storage does not change identity on every request', () => {
  const client = loadClient({ get() { throw new Error('storage blocked'); }, set() { throw new Error('storage blocked'); } }, 'Mozilla/5.0');
  assert.equal(client.request(), client.request());
});

function registerScreen({ moduleOn = true, branchHasNoRegisters = 'false' } = {}) {
  const state = new Map([
    ['branch_id_set', 'branch-1'], ['userRegisterStatus', 'Open'],
    ['register_id', 'register-1'], ['cash_register_id', 'cached-session'],
    ['branch_has_no_registers', branchHasNoRegisters],
  ]);
  const indexed = [];
  const shown = [];
  const requests = [];
  const context = {
    PosnicPro: {
      users: {}, sales: { mountSalesperson() {}, _loadPriceLists() {} },
      local: { get: (key) => state.get(key), set: (key, value) => state.set(key, value) },
      shiftWidget: { _setting: (key) => key === 'cash_register_enable' ? moduleOn : false },
      i18n: { t: (_, fallback) => fallback }, alert() {},
      get: (params, callback) => requests.push({ params, callback }),
    },
    db: { currentregister: { put: (record) => { indexed.push(record); return Promise.resolve(); } } },
    window: { location: '' },
    $: (selector) => ({ val(value) { if (value !== undefined) state.set(selector, value); return state.get(selector); }, toggle() {}, show() { shown.push([selector, 'show']); }, hide() {},
      attr(name, value) { state.set(selector + '@' + name, value); return this; },
      find() { return { remove() {} }; }, modal(action) { shown.push([selector, action]); } }),
  };
  const restore = users.slice(users.indexOf('    restoreRegisterSession: function'), users.indexOf('    selectedRegisterActiveBranchUser: function'));
  vm.runInNewContext('PosnicPro.users = {' + restore + '};', context);
  context.PosnicPro.users.fillRegisterSelect = (_, list) => { context.offered = list; };
  const defaults = sales.slice(sales.indexOf('PosnicPro.sales.setSaleDefaults = function'), sales.indexOf('    // For normal new sales'));
  vm.runInNewContext(defaults + '};', context);
  return { context, state, indexed, shown, requests };
}

test('explicit sale recovery rechecks a stale module flag without opening a register', () => {
  const screen = registerScreen({ moduleOn: false });
  screen.context.window.location = { hash: '#/sales/new', search: '?checkRegister=1' };
  screen.context.PosnicPro.sales.setSaleDefaults();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.requests[0].params.url, 'branches/userRegisterBranchSelect');
  screen.requests[0].callback({ type: 'success', data: openRegister(true) });
  assert.deepEqual(screen.shown, [['#salesRegisterModal', 'show']]);
  assert.equal(screen.state.get('cash_register_id'), 'cached-session');
});

const openRegister = (resumeRequired) => ({
  open_register: { register_status: 'Opened', resume_required: resumeRequired,
    cash_register_id: 'server-session', register_id: 'register-1', register_name: 'Main' },
  register_data: [{ register_id: 'register-1', register_name: 'Main', in_use: true, in_use_by_me: true }],
});

test('cached Open state is rechecked; a stale lock opens register selection before checkout', () => {
  const screen = registerScreen();
  screen.context.PosnicPro.sales.setSaleDefaults();
  assert.equal(screen.requests.length, 1);
  screen.requests[0].callback({ type: 'success', data: openRegister(true) });
  assert.equal(screen.state.get('userRegisterStatus'), 'Closed');
  assert.equal(screen.indexed.at(-1).register_status, 'closed');
  assert.deepEqual(screen.shown, [['#salesRegisterModal', 'show']]);
  assert.equal(screen.state.get('#sales_coupon_more@aria-expanded'), 'false');
  assert.equal(screen.state.get('cash_register_id'), 'cached-session', 'a refused session must not be silently replaced');
});

test('a verified same-device session restores without another opening float or register prompt', () => {
  const screen = registerScreen();
  screen.context.PosnicPro.sales.setSaleDefaults();
  screen.requests[0].callback({ type: 'success', data: openRegister(false) });
  assert.equal(screen.state.get('userRegisterStatus'), 'Open');
  assert.equal(screen.state.get('cash_register_id'), 'server-session');
  assert.equal(screen.indexed.at(-1).register_status, 'open');
  assert.equal(screen.shown.length, 0);
});

test('unverified legacy responses never mark a register ready', () => {
  const screen = registerScreen();
  assert.equal(screen.context.PosnicPro.users.restoreRegisterSession(openRegister(undefined)), false);
});

test('a register response from the previous branch cannot restore its session', () => {
  const screen = registerScreen();
  screen.context.PosnicPro.sales.setSaleDefaults();
  screen.state.set('branch_id_set', 'branch-2');
  screen.requests[0].callback({ type: 'success', data: openRegister(false) });
  assert.equal(screen.indexed.length, 0);
});

test('shops with Cash Register off still go straight to selling', () => {
  const screen = registerScreen({ moduleOn: false });
  screen.context.PosnicPro.sales.setSaleDefaults();
  assert.equal(screen.requests.length, 0);
  assert.equal(screen.shown.length, 0);
});

test('login restores only a verified lock and offers selection for a stale one', () => {
  for (const required of [false, true]) {
    const screen = registerScreen();
    const source = users.slice(users.indexOf('    selectedRegisterActiveBranchUser: function'), users.indexOf('    loginregisterSelectFormSubmit: function'));
    vm.runInNewContext('Object.assign(PosnicPro.users, {' + source + '});', screen.context);
    screen.context.PosnicPro.users.createCookie = () => {};
    screen.context.PosnicPro.users.selectedRegisterActiveBranchUser('branch-1');
    screen.requests[0].callback({ type: 'success', data: openRegister(required) });
    assert.equal(screen.context.window.location, required ? '' : 'dashboard.html#/dashboard');
    assert.equal(screen.state.get('userRegisterStatus'), required ? 'Closed' : 'Open');
    assert.equal(screen.shown.some(([selector]) => selector === '#registerselect_form'), required);
  }
});

test('Cash Register offers Resume even when the browser still remembers Open', () => {
  let rendered = '';
  const context = {
    PosnicPro: { registers: {}, local: { get: () => 'Open' } },
    $: (selector) => ({ text: (value) => ({ html: () => value }), html: (value) => {
      if (selector === '#register_overview_body') rendered = value;
    } }),
  };
  const source = registers.slice(registers.indexOf('    renderOverview: function'), registers.indexOf('    /* Row\'s Open/Resume'));
  vm.runInNewContext('PosnicPro.registers = {' + source + '};', context);
  const row = { register_id: 'r1', register_name: 'Main', in_use: true, in_use_by_me: true };
  context.PosnicPro.registers.renderOverview({ register_data: [{ ...row, resume_required: true }] });
  assert.match(rendered, /Resume/);
  context.PosnicPro.registers.renderOverview({ register_data: [{ ...row, resume_required: false }] });
  assert.doesNotMatch(rendered, /Resume/);
  context.PosnicPro.registers.renderOverview({ register_data: [{ ...row, resume_required:false, resume_session_id:'original' }] }, true);
  assert.match(rendered, /Resume/);
});

test('a late checkout response cannot cover register history or its detail view', () => {
  for (const hash of ['#/registerreport', '#/registerreport/previous/details']) {
    const screen = registerScreen();
    screen.context.window.location = { hash: '#/sales/new' };
    screen.context.PosnicPro.sales.setSaleDefaults();
    screen.context.window.location.hash = hash;
    screen.requests[0].callback({ type: 'success', data: openRegister(true) });
    screen.context.PosnicPro.sales.setSaleDefaults();
    assert.equal(screen.requests.length, 1);
    assert.equal(screen.shown.length, 0);
  }
});

test('background sales startup cannot cover Cash Register or replace its new session', () => {
  const screen = registerScreen();
  screen.context.window.location = { hash: '#/sales/new' };
  screen.context.PosnicPro.sales.setSaleDefaults();
  screen.context.window.location.hash = '#/settings/cashregister';
  screen.requests[0].callback({ type: 'success', data: openRegister(true) });
  screen.context.PosnicPro.sales.setSaleDefaults();
  assert.equal(screen.requests.length, 1);
  assert.equal(screen.shown.length, 0);
  assert.equal(screen.indexed.length, 0);
});

test('history dismisses the checkout picker even while Bootstrap is opening it', async t => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(__dirname, '../frontend/modules/sales_write.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.invalid/#/registerreport' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(read('jquery.min.js'));
  w.eval(read('bootstrap.min.js'));
  const $ = w.jQuery;
  w.PosnicPro = {
    local: { get: () => 'branch' }, sales: {}, registerroot: { loadedBranch: 'branch' },
    dashboard: { datePicker() {} }, registerproductreport: { registerProductTabClick() {} },
    HideSideBarModal() {}
  };
  const source = read('modules/js/report_registers.js');
  w.eval(source.slice(0, source.indexOf('PosnicPro.registerproductreport =')));
  const picker = $('#salesRegisterModal');
  const hidden = new Promise(resolve => picker.one('hidden.bs.modal', () => resolve(true)));
  picker.modal('show');
  w.PosnicPro.registerreport.showDataTablePage();
  assert.equal(await Promise.race([hidden, new Promise(resolve => w.setTimeout(() => resolve(false), 1500))]), true);
  assert.equal($('.modal-backdrop').length, 0);
  assert.equal($('body').hasClass('modal-open'), false);
});

test('an immediate open response dismisses the real Bootstrap dialog and backdrop', async () => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.join(__dirname, '../frontend/modules/settings_write.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const w = dom.window;
  try {
    w.$ = w.jQuery = require('jquery')(w);
    w.eval(read('bootstrap.min.js'));
    const methods = registers.slice(registers.indexOf('    promptOpen: function'), registers.indexOf('    showDelete: function'));
    const state = new Map([['branch_id_set', 'counter']]);
    w.db = { currentregister: { put() {} } };
    w.PosnicPro = {
      local: { get: (key) => state.get(key), set: (key, value) => state.set(key, value) },
      request: (_, done) => done({ type: 'success', data: 'saved-shift' }),
      users: { registerMenuDetails() {} }, alert() {},
    };
    const floats = users.slice(users.indexOf('    openingFloatError: function'), users.indexOf('    fillRegisterSelect: function'));
    w.eval('Object.assign(PosnicPro.users, {' + floats + '});');
    w.PosnicPro.i18n = { t: (_, text) => text };
    w.eval('PosnicPro.registers = {' + methods + 'renderOverview() {}}');
    const screen = w.PosnicPro.registers;
    screen._overviewRows = [{ register_id: 'till', register_name: 'Test' }];
    screen.promptOpen(0);
    assert.equal(w.document.querySelectorAll('.modal-backdrop').length, 1);
    const field = w.$('#register_open_float');
    for (const bad of ['-35', '12,345', '12,34.56', '12e2', ' ', '1 000', '12.']) {
      field.val(bad).trigger('input');
      screen.confirmOpen();
      assert.equal(field.val(), bad);
      assert.equal(field.attr('aria-invalid'), 'true');
      assert.equal(w.document.activeElement, field[0]);
      assert.equal(state.has('cash_register_id'), false);
    }
    for (const bad of ['1,400', '1.234,56', '١٬٤٠٠', '1 000', '1e2', '-1', '12.', '', null]) {
      assert.equal(w.PosnicPro.users.registerAmountText(bad), null);
    }
    for (const [raw, canonical] of [[0,'0'], ['௧௪௦.௫௦','140.50'], ['۱۴۰٫۵','140.5'], ['12,50','12.50'], ['٣٥٫٥٠','35.50'], ['.5','0.5'], ['१२.५०','12.50']]) {
      field.val(raw).trigger('input');
      assert.equal(w.PosnicPro.users.readOpeningFloat(field), canonical);
      assert.equal(field.attr('aria-invalid'), undefined);
    }
    screen.confirmOpen();
    await new Promise((resolve) => w.setTimeout(resolve, 100));
    assert.equal(state.get('cash_register_id'), 'saved-shift');
    assert.equal(w.document.querySelectorAll('.modal-backdrop').length, 0);
    assert.equal(w.document.body.classList.contains('modal-open'), false);
  } finally {
    w.close();
  }
});

test('a cached empty outlet cannot suppress a fresh check and a disabled outlet never prompts', () => {
  const screen = registerScreen({branchHasNoRegisters:'true'});
  screen.context.PosnicPro.sales.setSaleDefaults();
  assert.equal(screen.requests.length,1);
  screen.requests[0].callback({type:'success',data:{...openRegister(true),cash_register_enable:false}});
  assert.equal(screen.shown.length,0);
  assert.equal(screen.state.get('cash_register_id'),'');
});

test('multiple owned sessions need an exact verified device match to restore', () => {
  const screen = registerScreen();
  const restore = screen.context.PosnicPro.users.restoreRegisterSession;
  const row = { in_use_by_me:true, register_id:'register-1', resume_session_id:'cached-session', resume_required:false };
  const data={open_register:null, register_data:[row,{...row,register_id:'other',resume_session_id:'other'}]};
  assert.equal(restore(data),true);
  assert.equal(screen.state.get('register_id'),'register-1');
  row.resume_required=true;
  assert.equal(restore(data),false);
});

test('switching outlets invalidates pending checks and cannot adopt a different device lock', () => {
  const {context,state,requests}=registerScreen();
  const settings=read('modules/js/settings.js');
  vm.runInNewContext('PosnicPro.settings = {' + settings.slice(settings.indexOf('    changeRegisterBranch: function'),settings.indexOf('    listBranchName: function')) + '};',context);
  const change=context.PosnicPro.settings.changeRegisterBranch;
  change('branch-2');
  assert.equal(state.get('cash_register_id'),'');
  assert.equal(state.get('userRegisterStatus'),'Closed');
  change('branch-3');
  requests[0].callback({type:'success',data:openRegister(false)});
  assert.equal(state.get('cash_register_id'),'');
  requests[1].callback({type:'success',data:openRegister(true)});
  assert.equal(state.get('userRegisterStatus'),'Closed');
  change('branch-4');
  requests[2].callback({type:'success',data:openRegister(false)});
  assert.equal(state.get('cash_register_id'),'server-session');
});

test('login skips a disabled register even with an old open session', () => {
  const screen = registerScreen();
  const source = users.slice(users.indexOf('    selectedRegisterActiveBranchUser: function'), users.indexOf('    loginregisterSelectFormSubmit: function'));
  vm.runInNewContext('Object.assign(PosnicPro.users, {' + source + '});', screen.context);
  screen.context.PosnicPro.users.createCookie = () => {};
  screen.context.PosnicPro.users.selectedRegisterActiveBranchUser('branch-1');
  screen.requests[0].callback({ type: 'success', data: {...openRegister(false), cash_register_enable:false} });
  assert.equal(screen.context.window.location,'dashboard.html#/dashboard');
  assert.equal(screen.state.get('cash_register_id'),'');
  assert.equal(screen.state.get('userRegisterStatus'),'Closed');
});

test('both register links respect the switch, preserve close-out and initialize once', () => {
  const source = registers.slice(registers.indexOf('    canShowPane: function'), registers.indexOf('    paneInit: function'));
  const settings = read('modules/js/settings.js');
  const section = settings.match(/^    openSection: function[\s\S]*?^    },/m)[0];
  const calls = [];
  let enabled = false, status = 'Closed';
  const context = { PosnicPro: {
    shiftWidget: {_setting: () => enabled}, local: {get: () => status}
  }, $: selector => ({
    length: 1, is: () => true, hasClass: () => false, addClass() {}, removeClass() {},
    css: () => !enabled && selector === '#v-pills-cashregister-tab' ? 'none' : 'block',
    0: {click() { calls.push(selector); }}
  }) };
  vm.runInNewContext('PosnicPro.registers = {' + source + '};', context);
  vm.runInNewContext('PosnicPro.settings = {' + section + 'restoreCoreTab() {}};', context);
  for (const open of [context.PosnicPro.registers.showDataTablePage, () => context.PosnicPro.settings.openSection('cashregister')]) {
    enabled = false;
    open();
    assert.deepEqual(calls.splice(0), ['#v-pills-general-tab']);
    status = 'Open';
    open();
    assert.deepEqual(calls.splice(0), ['#v-pills-cashregister-tab']);
    status = 'Closed';
    enabled = true;
    open();
    assert.deepEqual(calls.splice(0), ['#v-pills-cashregister-tab']);
  }
});

for (const salesPicker of [false, true]) {
  test((salesPicker ? 'Checkout' : 'Login') + ' keeps opening cash with its drawer only while choosing', () => {
    const { JSDOM } = require('jsdom');
    const selectId = salesPicker ? 'sales_choose_register_model' : 'choose_register_model';
    const openId = salesPicker ? 'sales_open_register' : 'open_register_log';
    const amountId = salesPicker ? 'sales_opening_float' : 'opening_float';
    const dom = new JSDOM('<div><select id="' + selectId + '"></select></div>' +
      '<div class="form-group"><input id="' + amountId + '" value="0.00"></div>' +
      '<button id="' + openId + '"></button>', { runScripts: 'outside-only' });
    const w = dom.window;
    try {
      const $ = w.$ = require('jquery')(w);
      let branch = 'a', rows;
      w.PosnicPro = {
        local: { get: () => branch },
        i18n: { t: (_, fallback) => fallback },
        get: (_, ok) => ok({ type: 'success', data: { register_data: rows } }),
      };
      w.eval('PosnicPro.users = {' + users.slice(users.indexOf('    openingFloatError: function'),
        users.indexOf('    restoreRegisterSession: function')) + '};');
      const field = $('#' + selectId), amount = $('#' + amountId);
      const choose = id => field.val(id).trigger('change');
      const refresh = () => $('.register-refresh').trigger('click');
      const front = { register_id: 'front', register_name: 'Front' };
      const back = { register_id: 'back', register_name: 'Back' };
      rows = [front, back];
      w.PosnicPro.users.fillRegisterSelect(field, rows);
      amount.val('١٢٫٥٠').trigger('input');
      choose('back');
      assert.equal(amount.val(), '0.00');
      amount.val('35,25').trigger('input');
      rows = [back, front];
      refresh();
      assert.equal(amount.val(), '35,25');
      choose('front');
      assert.equal(amount.val(), '١٢٫٥٠');
      choose('back');
      assert.equal(amount.val(), '35,25');
      rows = [front, { ...back, in_use: true }];
      refresh();
      assert.equal(amount.val(), '0.00');
      assert.equal($('#' + openId).prop('disabled'), true);
      rows = [front, back];
      refresh();
      assert.equal(amount.val(), '0.00');
      choose('front');
      assert.equal(amount.val(), '١٢٫٥٠');
      amount.val('12.').trigger('input');
      assert.equal(w.PosnicPro.users.readOpeningFloat(amount), null);
      choose('back');
      assert.equal(amount.attr('aria-invalid'), undefined);
      assert.equal(amount.val(), '0.00');
      choose('front');
      assert.equal(amount.val(), '12.');
      assert.equal(w.PosnicPro.users.readOpeningFloat(amount), null);
      amount.val('12.50').trigger('input');
      rows = [{ ...front, in_use: true, in_use_by_me: true, resume_session_id: 'existing' }, back];
      refresh();
      assert.equal(amount.val(), '0.00');
      assert.equal($('#' + openId).text(), 'Resume');
      rows = [front, back];
      refresh();
      assert.equal(amount.val(), '0.00');
      amount.val('88').trigger('input');
      rows = [back];
      refresh();
      assert.equal(field.val(), null);
      assert.equal(amount.val(), '0.00');
      assert.equal($('#' + openId).prop('disabled'), true);
      choose('back');
      amount.val('76').trigger('input');
      branch = 'b';
      w.PosnicPro.users.fillRegisterSelect(field, rows);
      assert.equal(amount.val(), '0.00');
    } finally {
      dom.window.close();
    }
  });

  test((salesPicker ? 'Checkout' : 'Login') + ' distinguishes a refused opening from a lost reply', () => {
    const { JSDOM } = require('jsdom');
    const selectId = salesPicker ? 'sales_choose_register_model' : 'choose_register_model';
    const openId = salesPicker ? 'sales_open_register' : 'open_register_log';
    const amountId = salesPicker ? 'sales_opening_float' : 'opening_float';
    const dom = new JSDOM('<div><select id="' + selectId + '">' +
      '<option value="one" data-name="Front">Front</option></select>' +
      '<div class="register-inuse-note" role="status"></div></div>' +
      '<input id="' + amountId + '" value="100.125">' +
      '<button id="' + openId + '"></button><button class="register-refresh"></button>',
      { runScripts: 'outside-only' });
    const w = dom.window;
    try {
      const $ = w.$ = w.jQuery = require('jquery')(w);
      const field = $('#' + selectId);
      let reject;
      let branch = 'branch-a';
      w.PosnicPro = {
        local: { get: () => branch },
        i18n: { t: (key, fallback) => key === 'lang_you_do_not_have_permission_for_that' ? 'Permission refused' : fallback },
        request: (params, ok, fail) => { reject = fail; },
      };
      const method = (name, next) => users.slice(users.indexOf('    ' + name + ': function'),
        users.indexOf('    ' + next + ': function'));
      w.eval('PosnicPro.users = {' + method('openingFloatError', 'fillRegisterSelect') +
        method('canOpenRegister', 'restoreRegisterSession') +
        method('submitSelectedRegister', 'registerMenuDetails') + '};');
      const note = $('.register-inuse-note');
      for (const [status, message, expected] of [
        [403, 'Unauthorized', 'Permission refused'],
        [403, 'Select your current outlet.', 'Select your current outlet.'],
        [409, 'Already open', 'Already open'],
        [0, '', 'Check the register status before trying again.'],
        [503, 'Proxy failed', 'Check the register status before trying again.'],
      ]) {
        field.data('registerBranch', branch).data('registerPicker', () => {}).prop('disabled', false);
        w.PosnicPro.users.submitSelectedRegister(field, () => assert.fail('failed opening marked successful'));
        reject({ status, responseJSON: { message } });
        assert.equal(note.text(), expected);
        assert.equal($('#' + amountId).val(), '100.125');
        assert.equal($('#' + openId).prop('disabled'), true);
        assert.equal(w.document.activeElement, $('.register-refresh')[0]);
      }
      branch = 'branch-b';
      reject({ status: 403, responseJSON: { message: 'Unauthorized' } });
      assert.equal(note.text(), 'Check the register status before trying again.');
    } finally { w.close(); }
  });
}
