const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(require.resolve('../frontend/static/script/js/' + file), 'utf8');
const users = read('modules/js/users.js');
const ajax = read('core/ajax.js');

test('branch discovery ignores the previous login without dropping scope on sales', () => {
    const code = ajax.slice(ajax.indexOf('var activeBranch ='), ajax.indexOf("if (typeof billingWindowId"));
    for (const url of ['users/verify', 'users/ssoAuth', 'users/ssoClientLogin', 'users/logOut', 'users/userBranchSelection', 'users/userDefaultBranchSet', 'users/changeBranch', 'sales', 'items']) {
        const headers = {};
        vm.runInNewContext(code, { params: { url }, headers, PosnicPro: { local: { get: () => 'old' } } });
        assert.equal(headers['X-Branch-Id'], url.startsWith('users/') ? undefined : 'old', url);
    }
});

async function login(saved, count = 2, rows, failure) {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<form id="Branch_selection_form"><div class="multi_branch_selection"></div></form>');
    const $ = require('jquery')(dom.window);
    const selected = [], cache = {};
    const response = { data: { sid: 'user', branchId: 'new', branchCount: count,
        print_type: [{ branch_id: { $oid: 'new' }, printing_size: 80 }] } };
    const PosnicPro = {
        users: { selectedUserBranchDisplay: (id, settings) => { selected.push(id); Object.assign(cache, settings); } },
        local: { get: () => null }, i18n: { t: (key, fallback) => fallback },
        get: (params, cb, fail) => {
            assert.equal(params.url, 'users/userBranchSelection');
            if (failure) { failure = false; return fail(); }
            const ids = rows || ['new', 'other'];
            cb({ data: { branch_id: ids.map(id => ({ branch_access: id, branch_name: id })) } });
        }
    };
    const context = vm.createContext({ PosnicPro, $, response,
        db: { currentbranch: { get: () => Promise.resolve(saved) } } });
    const method = users.slice(users.indexOf('    selectedBranch: function'), users.indexOf('    logoutCheck: function'));
    vm.runInContext('Object.assign(PosnicPro.users, {' + method + '});', context);
    const lookup = users.split('// A saved branch is a preference')[1].split('                    } else {')[0];
    await vm.runInContext(lookup.slice(lookup.indexOf('db.currentbranch')), context);
    return { selected, $, cache, PosnicPro, response };
}

test('stale preference explains recovery and only opens an explicit choice', async () => {
    for (const saved of [undefined, { user_id: 'user', branch_id: 'removed' }, { user_id: 'previous', branch_id: 'new' }]) {
        const { selected, $ } = await login(saved);
        assert.deepEqual(selected, []);
        assert.equal($('.list-group button').length, 2);
        assert.equal($('p.border').length, saved?.branch_id === 'removed' ? 1 : 0);
        $('.list-group button').last().trigger('click');
        assert.deepEqual(selected, ['other']);
    }
});

test('a valid preference keeps printing settings and stale single-branch choices require confirmation', async () => {
    const result = await login({ user_id: 'user', branch_id: 'new' });
    assert.deepEqual(result.selected, ['new']);
    assert.equal(result.cache.printing_size, 80);
    assert.deepEqual((await login(undefined, 1)).selected, ['new']);
    const stale = await login({ user_id: 'user', branch_id: 'removed' }, 1, ['new']);
    assert.deepEqual(stale.selected, []);
    stale.$('.list-group button').trigger('click');
    assert.deepEqual(stale.selected, ['new']);
});

test('empty membership and temporary failure offer refresh and another sign-in', async () => {
    const { $ } = await login(undefined, 2, [], true);
    assert.match($('.multi_branch_selection').text(), /Retry/);
    $('.btn-outline-primary').trigger('click');
    assert.match($('.multi_branch_selection').text(), /administrator/);
    assert.match($('.multi_branch_selection').text(), /Back to sign in/);
});

test('a branch removed during selection is excluded until refresh without opening an alternative', async () => {
    const { $, selected, PosnicPro, response } = await login();
    PosnicPro.users.selectedBranch(response, null, 'new', true);
    assert.equal($('.list-group button').length, 1);
    assert.match($('.list-group').text(), /other/);
    assert.deepEqual(selected, []);
    $('.btn-outline-primary').trigger('click');
    assert.equal($('.list-group button').length, 2);
    assert.deepEqual(selected, []);
});

test('branch picker handles labels as text, partial filtering, arrow keys and Escape', async () => {
    const ids = Array.from({ length: 13 }, (_, i) => 'Shop ' + i);
    ids.push('<b>West</b>');
    const { $, selected } = await login(undefined, ids.length, ids);
    assert.equal($('.list-group b').length, 0);
    const input = $('input');
    input.val('HoP 1').trigger('input');
    assert.equal($('.list-group button:not([hidden])').length, 4);
    input.trigger($.Event('keydown', { key: 'ArrowDown' }));
    assert.equal($(':focus span').first().text(), 'Shop 1');
    $(':focus').trigger($.Event('keydown', { key: 'Escape' }));
    assert.equal(input.val(), '');
    assert.deepEqual(selected, []);
    input.val('op 12').trigger('input').trigger($.Event('keydown', { key: 'Enter' }));
    assert.deepEqual(selected, ['Shop 12']);
});

test('branch wording waits for the dashboard when a previous operator is cached', () => {
    let login = true, requests = 0;
    const noop = () => {};
    const PosnicPro = { local: { get: () => 'cached' }, i18n: { apply: noop, code: () => 'en' },
        get: () => { requests++; } };
    vm.runInNewContext(read('core/wording-profiles.js'), {
        PosnicPro, setTimeout: noop, setInterval: noop, location: { origin: 'https://example.test' },
        window: { addEventListener: noop },
        document: { addEventListener: noop, getElementById: id => login && id === 'login_form' }
    });
    PosnicPro.wording.refresh();
    assert.equal(requests, 0);
    login = false;
    PosnicPro.wording.refresh();
    assert.equal(requests, 1);
});

test('Enter on branch controls never resubmits the login form', () => {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<form id="login_form"><input id="username"><input id="password"><button type="button" id="login_button"></button></form><button id="branch"></button>');
    const $ = require('jquery')(dom.window);
    const html = fs.readFileSync(require.resolve('../frontend/login.html'), 'utf8');
    const start = html.indexOf("$('#login_form').on('keydown'");
    assert.ok(start > 0);
    const end = html.indexOf('});', start);
    let attempts = 0;
    $('#login_button').on('click', () => attempts++);
    vm.runInNewContext(html.slice(start, end + 3), { $ });
    for (const [target, options, total] of [
        ['branch', {}, 0], ['password', { isComposing: true }, 0],
        ['username', { repeat: true }, 0], ['username', {}, 1], ['password', {}, 2]
    ]) {
        dom.window.document.getElementById(target).dispatchEvent(new dom.window.KeyboardEvent('keydown',
            { key: 'Enter', bubbles: true, cancelable: true, ...options }));
        assert.equal(attempts, total);
    }
    dom.window.close();
});
