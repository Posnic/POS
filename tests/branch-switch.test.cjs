const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

test('successful switching refreshes an already-open branch list or navigates to it', () => {
    const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/settings.js'), 'utf8');
    const method = source.slice(source.indexOf('    changeRegisterBranch: function'), source.indexOf('    removePopupBranchImage: function'));
    for (const hash of ['branches', 'items']) {
        const calls = [];
        const noop = () => {};
        const chain = new Proxy(noop, { get: () => chain, apply: () => chain });
        const values = { branch_id_set: 'old' };
        const PosnicPro = new Proxy({
            saleBranchRevision: 0,
            post: (_params, success) => success({ type: 'success', data: { branch_name: 'New branch' } }),
            local: { get: key => values[key], set: (key, value) => { values[key] = value; }, setVolatile: noop },
            branches: { branchClearform: noop, loadList: () => calls.push(['refresh', values.branch_id_set]) },
            settings: { viewSettings: noop }, sales: { clear: chain, itemsMenu: chain },
            i18n: { t: (_key, fallback) => fallback },
        }, { get: (target, key) => key in target ? target[key] : chain });
        const context = { PosnicPro, $: chain, document: {}, db: chain, setLocalValue: noop,
            hasher: { getHash: () => hash, setHash: value => calls.push(['navigate', value]) } };
        Object.assign(PosnicPro.settings, vm.runInNewContext('({' + method + '})', context));
        PosnicPro.settings.listBranchName('new');
        assert.equal(PosnicPro.saleBranchRevision, 1);
        assert.equal(PosnicPro.branchSwitchPending, false);
        assert.deepEqual(calls, hash === 'branches' ? [['refresh', 'new']] : [['navigate', 'branches']]);
    }
});

function setup(record, options = {}) {
    const dom = new JSDOM('<div id="header_branch_switcher" hidden><span id="header_current_branch"></span><button id="header_branch_button"></button><div id="header_branch_list"><input id="header_branch_search"><div id="header_branch_options"></div><div id="header_branch_empty"></div></div></div><div id="branch_register_swipe"></div>', { runScripts: 'outside-only' });
    dom.window.eval(fs.readFileSync(require.resolve('../frontend/static/script/js/jquery.min.js'), 'utf8'));
    const $ = dom.window.jQuery;
    const values = { branch_id_set: 'a', branchname: 'First', ...options.values };
    const calls = [];
    $.fn.modal = function (action) { calls.push(['modal', action]); return this; };
    const PosnicPro = {
        i18n: { t: (_key, fallback) => fallback },
        lazyPhoneInput() {},
        local: { get: key => values[key], set: (key, value) => { values[key] = value; } },
        settings: { listBranchName: id => calls.push(['switch', id]) },
        alert: (type, message) => calls.push(['alert', type, message])
    };
    const context = { PosnicPro, $, document: dom.window.document, billingWindowId: options.windowId, db: { currentregister: { get: () => options.fail ? Promise.reject(Error('unavailable')) : Promise.resolve(record) } } };
    vm.runInNewContext(fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/branches.js'), 'utf8'), context);
    const settings = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/settings.js'), 'utf8');
    const guard = settings.slice(settings.indexOf('    canLeaveSale: function'), settings.indexOf('    listBranchName: function'));
    vm.runInNewContext('Object.assign(PosnicPro.settings, {' + guard + '});', context);
    const core = fs.readFileSync(require.resolve('../frontend/static/script/js/core/PosnicPro.js'), 'utf8');
    const method = core.slice(core.indexOf('    renderBranchSwitcher: function'), core.indexOf('    getBranchTaxList: function'));
    vm.runInNewContext('Object.assign(PosnicPro, {' + method + '});', context);
    return { PosnicPro, $, values, calls, dom };
}

test('switch works on a fresh profile without a current-register row', async () => {
    const s = setup(undefined);
    await s.PosnicPro.branches.showChange('b');
    assert.deepEqual(s.calls, [['switch', 'b']]);
    assert.equal(s.values.changebranchid, 'b');
});
test('open register requires the existing close-register flow', async () => {
    for (const [record, values] of [[{ register_status: 'open' }, {}], [undefined, { userRegisterStatus: 'Open' }]]) {
        const s = setup(record, { values });
        await s.PosnicPro.branches.showChange('b');
        assert.deepEqual(s.calls, [['modal', 'show']]);
    }
});
test('register read failure does not silently switch', async () => {
    const s = setup(undefined, { fail: true });
    await s.PosnicPro.branches.showChange('b');
    assert.equal(s.calls[0][0], 'alert');
    assert.equal(s.calls.some(c => c[0] === 'switch'), false);
});
test('current branch is a no-op and branch-bound windows cannot switch', async () => {
    const s = setup({ register_status: 'close' });
    await s.PosnicPro.branches.showChange('a');
    assert.equal(s.calls.length, 0);
    const bound = setup(undefined, { windowId: 'window-1' });
    await bound.PosnicPro.branches.showChange('b');
    assert.equal(bound.calls[0][0], 'alert');
});
test('header lists assigned branches safely, marks current and switches selected branch', async () => {
    const s = setup({ register_status: 'close' });
    s.PosnicPro.renderBranchSwitcher([{ id: 'a', branch_name: 'First' }, { id: 'b', branch_name: '<img src=x onerror=alert(1)>' }]);
    assert.equal(s.$('#header_branch_switcher').prop('hidden'), false);
    assert.equal(s.$('#header_branch_list button').length, 2);
    assert.equal(s.$('#header_branch_list img').length, 0);
    assert.equal(s.$('#header_branch_list button').first().attr('aria-current'), 'true');
    s.$('#header_branch_list button').last().trigger('click');
    await Promise.resolve();
    assert.deepEqual(s.calls, [['switch', 'b']]);
    s.values.branch_id_set = 'b';
    s.PosnicPro.renderBranchSwitcher([{ id: 'a', branch_name: 'First' }, { id: 'b', branch_name: 'Second' }]);
    assert.equal(s.$('#header_current_branch').text(), 'Second');
});
test('single-branch users and branch-bound windows have no switcher', () => {
    const s = setup(undefined);
    s.PosnicPro.renderBranchSwitcher([{ id: 'a', branch_name: 'First' }, { id: 'a', branch_name: 'First' }]);
    assert.equal(s.$('#header_branch_switcher').prop('hidden'), true);
    const bound = setup(undefined, { windowId: 'window-1' });
    bound.PosnicPro.renderBranchSwitcher([{ id: 'a' }, { id: 'b' }]);
    assert.equal(bound.$('#header_branch_switcher').prop('hidden'), true);
});

test('header filters assigned branches and only requests the selected switch once after refresh', () => {
    const s = setup(undefined);
    const data = Array.from({length: 20}, (_, i) => ({id: String(i + 1), branch_name: 'Market ' + (i + 1)}));
    const attempts = [];
    s.PosnicPro.branches.showChange = id => attempts.push(id);
    s.PosnicPro.renderBranchSwitcher(data);
    const input = s.$('#header_branch_search');
    input.val('KET 19').trigger('input');
    s.PosnicPro.renderBranchSwitcher(data);
    assert.equal(s.$('#header_branch_list button:not([hidden])').text(), 'Market 19');
    input.trigger(s.$.Event('keydown', {key: 'Enter'}));
    assert.deepEqual(attempts, ['19']);
    input.val('absent').trigger('input').trigger(s.$.Event('keydown', {key: 'Enter'}));
    assert.equal(s.$('#header_branch_empty').prop('hidden'), false);
    assert.deepEqual(attempts, ['19']);
});

test('branch search skips idle measurements but preserves placeholders, changes and typing', () => {
    const dom = new JSDOM('<select multiple data-placeholder="Choose branch"></select>', { runScripts: 'outside-only' });
    const win = dom.window;
    for (const file of ['jquery.min.js', 'plugins/select2/select2.min.js']) {
        win.eval(fs.readFileSync(require.resolve('../frontend/static/script/js/' + file), 'utf8'));
    }
    const $ = win.jQuery;
    const source = fs.readFileSync(require.resolve('../frontend/static/script/js/core/PosnicPro.js'), 'utf8');
    const method = source.slice(source.indexOf('    prepareBranchSearch:'), source.indexOf('    setBranchDropdownOption:'));
    const api = vm.runInNewContext('({' + method + '})', { $, document: win.document });
    const field = $('select');
    for (let i = 1; i <= 12; i++) field.append(new win.Option('Outlet ' + i, String(i)));
    field.select2({ placeholder: 'Choose branch' });
    const selection = field.data('select2').selection;
    const original = selection.resizeSearch;
    let measurements = 0;
    selection.resizeSearch = function () { measurements++; return original.apply(this, arguments); };
    api.prepareBranchSearch(field[0]);
    const resize = selection.resizeSearch;
    api.prepareBranchSearch(field[0]);
    assert.equal(selection.resizeSearch, resize);
    field.val(['2', '12']).trigger('change');
    assert.equal(measurements, 0);
    assert.equal(selection.$search[0].style.width, '0.75em');
    assert.deepEqual(Array.from(field.val()), ['2', '12']);
    assert.equal($('.select2-selection__choice').length, 2);
    selection.$search.val('let 1');
    selection.resizeSearch();
    assert.equal(measurements, 1);
    selection.$search.val('');
    field.val([]).trigger('change');
    assert.equal(selection.$search.attr('placeholder'), 'Choose branch');
    assert.equal(measurements, 2);
    field.select2('destroy');
    win.close();
});

test('a managed till requests a label once and cannot grant itself a location', async () => {
    const dom = new JSDOM('<ul><li><a id="logout">Sign out</a></li></ul>', {runScripts:'outside-only'});
    const win=dom.window;
    win.eval(fs.readFileSync(require.resolve('../frontend/static/script/js/jquery.min.js'), 'utf8'));
    const $=win.jQuery;
    win.HTMLDialogElement.prototype.showModal=function () {this.open=true;};
    const source=fs.readFileSync(require.resolve('../frontend/static/script/js/core/PosnicPro.js'),'utf8');
    const method=source.slice(source.indexOf('    offlineBranchRequest:'),source.indexOf('    // Select2 4.0.6'));
    const requests=[];
    const PosnicPro={i18n:{t:(_,english)=>english},post: (body,done)=>requests.push({body,done})};
    const api=vm.runInNewContext('({'+method+'})',{$,document:win.document,PosnicPro});
    let calls=0;
    win.electronAPI={cloud:{openWebPOS: async (...args) => {
        assert.equal(args.length,0);
        if (++calls===1) throw Error('offline');
        return true;
    }}};
    api.offlineBranchRequest(undefined);
    assert.equal($('#offline_branch_request').length,0);
    api.offlineBranchRequest('available');
    $('#offline_branch_request button').trigger('click');
    const open=$('dialog button:contains("Open Web POS")');
    assert.equal(open.length,1);
    open.trigger('click').trigger('click');
    await new Promise(resolve=>setImmediate(resolve));
    assert.match($('dialog').text(),/Could not open Web POS/);
    assert.equal(calls,1);
    open.trigger('click');
    await new Promise(resolve=>setImmediate(resolve));
    assert.match($('dialog').text(),/Continue in your browser/);
    assert.equal(calls,2);
    assert.equal(requests.length,0);
    $('dialog input').val('   ');
    $('dialog form').trigger('submit');
    assert.equal(requests.length,0);
    $('dialog input').val('  South  ');
    $('dialog form').trigger('submit').trigger('submit');
    assert.equal(requests.length,1);
    assert.equal(requests[0].body.url,'users/offline-branch-request');
    assert.deepEqual(JSON.parse(requests[0].body.data),{label:'South'});
    requests[0].done({type:'success',data:{status:'queued'}});
    assert.match($('dialog').text(),/Queued on this till/);
    PosnicPro.get=(url,done)=>{
        assert.equal(url,'branches/getBranchList');
        done({offlineRequest:'declined'});
    };
    $('dialog button:contains("Check status")').trigger('click');
    assert.match($('dialog').text(),/owner declined/);
    assert.equal(requests.length,1);
    assert.equal($('dialog input').length,0);
    $('dialog').remove();
    api.offlineBranchRequest('sent');
    $('#offline_branch_request button').trigger('click');
    assert.match($('dialog').text(),/Sent to the owner/);
    $('dialog').remove();
    api.offlineBranchRequest('declined');
    $('#offline_branch_request button').trigger('click');
    assert.match($('dialog').text(),/owner declined/);
    assert.equal($('dialog input').length,0);
    assert.equal($('#logout').length,1);
    win.close();
});

test('an unfinished sale stays on its till through header, register confirmation and settings', async () => {
    const { PosnicPro, $, calls, values, dom } = setup({ register_status: 'open' });
    const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/settings.js'), 'utf8');
    const methods = source.slice(source.indexOf('    changeBranch: function'), source.indexOf('    removePopupBranchImage: function'));
    Object.assign(PosnicPro.settings, vm.runInNewContext('({' + methods + '})', { PosnicPro, $ }));
    const posts = [];
    let reject;
    PosnicPro.post = (params, success, failure) => {
        posts.push(JSON.parse(params.data).branch_no);
        reject = failure;
    };
    const picker = $('<select id="branch_name"><option>a</option><option>b</option></select>').appendTo('body');
    const lines = [];
    lines['item-id'] = { quantity: 3 };
    for (const sales of [{ SaleTableLineItems: lines }, { submissionInProgress: true }, { charges: [{ amount: 2 }] }]) {
        PosnicPro.sales = sales;
        await PosnicPro.branches.showChange('b');
        PosnicPro.settings.listBranchName('b');
        picker.val('b');
        PosnicPro.settings.changeBranch('b');
        assert.equal(picker.val(), 'a');
        assert.equal(values.changebranchid, undefined);
        assert.equal(calls.length, 3);
        assert.ok(calls.every(([action, type, text]) => action === 'alert' && type === 'warning' && /hold the sale/.test(text)));
        calls.length = 0;
    }
    assert.deepEqual(posts, []);
    assert.equal(lines['item-id'].quantity, 3);
    PosnicPro.sales = { SaleTableLineItems: [], charges: [] };
    PosnicPro.settings.changeBranch('b');
    PosnicPro.settings.listBranchName('b');
    assert.deepEqual(posts, ['b']);
    assert.equal(PosnicPro.branchSwitchPending, true);
    reject({ status: 403, responseJSON: { message: 'Denied' } });
    assert.equal(PosnicPro.branchSwitchPending, false);
    assert.equal(picker.val(), 'a');
    assert.equal(calls.at(-1)[2], 'Denied');
    PosnicPro.settings.listBranchName('b');
    assert.deepEqual(posts, ['b', 'b']);
    PosnicPro.get = (params, done) => {
        assert.equal(params.url, 'users/userBranchSelection');
        assert.equal(params.data.recoverSwitch, 1);
        done({ type: 'success', data: { active_branch: { branch_id: 'a' } } });
    };
    reject({ status: 0 });
    assert.equal(PosnicPro.branchSwitchPending, false);
    dom.window.close();
});

test('lost branch reply pauses checkout until a read confirms the selected branch, without replay', async () => {
    const { PosnicPro, $, dom } = setup(null);
    const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/settings.js'), 'utf8');
    const block = source.slice(source.indexOf('    postBranchChange: function'), source.indexOf('    canLeaveSale: function'));
    let writes = 0, reads = 0, refresh;
    const applied = [];
    const swal = options => {
        assert.equal(options.showCancelButton, true);
        assert.equal(options.confirmButtonText, 'Refresh');
        assert.equal(options.cancelButtonText, 'Logout');
        assert.equal(options.allowOutsideClick, false);
        assert.equal(options.allowEscapeKey, false);
        return new Promise(resolve => { refresh = resolve; });
    };
    Object.assign(PosnicPro.settings, vm.runInNewContext('({' + block + '})', { PosnicPro, $, swal }));
    PosnicPro.post = (params, success, failure) => { writes++; failure({ status: 502 }); };
    PosnicPro.get = (params, success, failure) => {
        assert.equal(params.url, 'users/userBranchSelection');
        if (++reads === 1) return failure({ status: 0 });
        success({ type: 'success', data: { active_branch: { branch_id: 'b' } } });
    };
    PosnicPro.settings.postBranchChange('b', r => applied.push(r.data.branch_id));
    assert.equal(PosnicPro.branchSwitchPending, true);
    assert.deepEqual(applied, []);
    refresh(true);
    await Promise.resolve();
    assert.equal(PosnicPro.branchSwitchPending, false);
    assert.equal(writes, 1);
    assert.equal(reads, 2);
    assert.equal(PosnicPro.saleBranchRevision, 1);
    assert.deepEqual(applied, ['b']);
    dom.window.close();
});
