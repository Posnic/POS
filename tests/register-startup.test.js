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
      get: (params, callback, failure) => requests.push({ params, callback, failure }),
    },
    db: { currentregister: { put: (record) => { indexed.push(record); return Promise.resolve(); } } },
    window: { location: '' },
    $: (selector) => ({ val(value) { if (value !== undefined) state.set(selector, value); return state.get(selector); }, toggle() {}, show() { shown.push([selector, 'show']); }, hide() {},
      find() { return { remove() {} }; }, modal(action) { shown.push([selector, action]); } }),
  };
  const restore = users.slice(users.indexOf('    restoreRegisterSession: function'), users.indexOf('    selectedRegisterActiveBranchUser: function'));
  vm.runInNewContext('PosnicPro.users = {' + restore + '};', context);
  context.PosnicPro.users.fillRegisterSelect = (_, list) => { context.offered = list; };
  const defaults = sales.slice(sales.indexOf('PosnicPro.sales.setSaleDefaults = function'), sales.indexOf('    // For normal new sales'));
  vm.runInNewContext(defaults + '};', context);
  return { context, state, indexed, shown, requests };
}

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

test('branch login checks the new till even with a previous drawer in storage', async () => {
  for (const cached of ['closed', 'open', 'close', undefined]) {
    const screen = registerScreen();
    const { context, requests } = screen;
    const section = (start, end) => users.slice(users.indexOf('    ' + start + ': function'), users.indexOf('    ' + end + ': function'));
    const source = section('selectedUserBranchDisplay', 'userVerify') +
      section('selectedRegisterActiveBranchUser', 'loginregisterSelectFormSubmit');
    vm.runInNewContext('Object.assign(PosnicPro.users, {' + source + '});', context);
    context.PosnicPro.users.createCookie = () => {};
    for (const name of ['customerDisplay', 'currentbranch', 'saleAutoFocus', 'recevingAutoFocus']) {
      context.db[name] = { put() {} };
    }
    context.db.currentregister.get = async () => cached && { register_status: cached, register_id: 'other-drawer' };
    context.PosnicPro.users.selectedUserBranchDisplay('branch-2');
    assert.equal(requests[0].params.url, 'users/userDefaultBranchSet');
    requests[0].callback({ data: { branch_id: 'branch-2' } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(context.window.location, '', cached);
    assert.equal(requests.length, 2);
    assert.equal(requests[1].params.url, 'branches/userRegisterBranchSelect');
    assert.equal(requests[1].params.data.id, 'branch-2');
    const available = [{ register_id: 'another', register_name: 'North' }];
    requests[1].callback({ type: 'success', data: { cash_register_enable: true, register_data: available } });
    assert.equal(context.window.location, '');
    assert.equal(context.offered, available);
    assert.equal(screen.state.get('userRegisterStatus'), 'Closed');
  }
});

test('register lookup recovers once after failed login setup and ignores a late branch reply', () => {
  for (const scenario of ['offline', 'missing', 'changed', 'disabled']) {
    const screen = registerScreen();
    const { context, requests, state } = screen;
    const source = users.slice(users.indexOf('    selectedRegisterActiveBranchUser: function'), users.indexOf('    loginregisterSelectFormSubmit: function'));
    vm.runInNewContext('Object.assign(PosnicPro.users, {' + source + '});', context);
    context.PosnicPro.users.createCookie = () => {};
    let recoveries = 0;
    context.PosnicPro.users.selectedRegisterActiveBranchUser('branch-1', () => recoveries++);
    if (scenario === 'changed') {
      state.set('branch_id_set', 'branch-2');
      requests[0].callback({ type: 'success', data: openRegister(false) });
      assert.equal(screen.indexed.length, 0);
    } else if (scenario === 'offline') requests[0].failure({ status: 503, responseText: 'Service unavailable' });
    else if (scenario === 'missing') requests[0].callback({ type: 'success', data: {} });
    else requests[0].callback({ type: 'success', data: { cash_register_enable: false } });
    assert.equal(recoveries, ['offline', 'missing'].includes(scenario) ? 1 : 0);
    assert.equal(requests.length, 1);
    assert.equal(context.window.location, scenario === 'disabled' ? 'dashboard.html#/dashboard' : '');
  }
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
});

test('register picker reopens after Escape and pins the selected local shift', () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<select id="choose_register_model"></select><input id="opening_float" value="0">', { runScripts: 'outside-only' });
  try {
    const win = dom.window;
    win.eval(read('jquery.min.js'));
    win.eval(read('plugins/select2/select2.min.js'));
    let sent;
    win.PosnicPro = { i18n: { t: (_, fallback) => fallback }, request: params => { sent = JSON.parse(params.data); } };
    const picker = users.slice(users.indexOf('    fillRegisterSelect:'), users.indexOf('    restoreRegisterSession:'));
    const start = users.indexOf('    loginregisterSelectFormSubmit:');
    const submit = users.slice(start, users.indexOf('\n    },', start) + 7);
    win.eval('PosnicPro.users = {' + picker + submit + '};');
    const rows = Array.from({ length: 14 }, (_, i) => ({ register_name: 'Counter ' + (i + 1), register_id: String(i + 1) }));
    Object.assign(rows[2], { in_use: true, read_only: true });
    Object.assign(rows[11], { in_use: true, in_use_by_me: true, resume_session_id: 'original' });
    const $ = win.jQuery;
    const field = $('select');
    win.PosnicPro.users.fillRegisterSelect(field, rows);
    field.select2('open');
    assert.equal($('.select2-results__option').length, 14);
    assert.equal(field[0].options[2].disabled, true);
    $('.select2-search__field').trigger($.Event('keydown', { which: 27 }));
    assert.equal(field.val(), '1');
    field.select2('open');
    $('.select2-search__field').val('TeR 12').trigger('input');
    assert.equal($('.select2-results__option').length, 1);
    $('.select2-search__field').trigger($.Event('keydown', { which: 13 }));
    assert.equal(field.val(), '12');
    win.PosnicPro.users.loginregisterSelectFormSubmit();
    assert.equal(sent.resume_session_id, 'original');
    assert.equal(sent.register_name, 'Counter 12');
    field.select2('destroy');
  } finally {
    dom.window.close();
  }
});

test('register history invalidates an outstanding check even after returning to sales', () => {
  const screen = registerScreen();
  const { sales } = screen.context.PosnicPro;
  sales.setSaleDefaults();
  // Register history increments this when it dismisses the picker.
  sales.registerCheckId = (sales.registerCheckId || 0) + 1;
  screen.requests[0].callback({ type: 'success', data: openRegister(true) });
  assert.deepEqual(screen.shown, []);
  assert.deepEqual(screen.indexed, []);
});

test('a delayed register response cannot undo a newer session on the same till', () => {
  const screen = registerScreen();
  screen.context.PosnicPro.sales.setSaleDefaults();
  screen.context.PosnicPro.sales.setSaleDefaults();
  screen.requests[1].callback({ type: 'success', data: openRegister(false) });
  screen.requests[0].callback({ type: 'success', data: openRegister(true) });
  assert.equal(screen.state.get('userRegisterStatus'), 'Open');
  assert.equal(screen.indexed.length, 1);
  assert.deepEqual(screen.shown, []);
});

test('sales checks leave settings, registers and shift reports alone', () => {
  for (const hash of ['#/settings/modules', '#/registers', '#/registerreport/closed']) {
    const screen = registerScreen();
    screen.context.window.location = { hash: '#/sales/new' };
    screen.context.PosnicPro.sales.setSaleDefaults();
    screen.context.window.location.hash = hash;
    screen.requests[0].callback({ type: 'success', data: openRegister(true) });
    assert.deepEqual(screen.shown, []);
    assert.deepEqual(screen.indexed, []);
    screen.context.PosnicPro.sales.setSaleDefaults();
    assert.equal(screen.requests.length, 1);
  }
});
