const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(require.resolve('../frontend/static/script/js/' + file), 'utf8');
const users = read('modules/js/users.js');
const ajax = read('core/ajax.js');

test('branch discovery ignores the previous login without dropping scope on sales', () => {
    const code = ajax.slice(ajax.indexOf('var activeBranch ='), ajax.indexOf("if (typeof billingWindowId"));
    for (const url of ['users/verify', 'users/userBranchSelection', 'users/userDefaultBranchSet', 'users/changeBranch', 'sales', 'items']) {
        const headers = {};
        vm.runInNewContext(code, { params: { url }, headers, PosnicPro: { local: { get: () => 'old' } } });
        assert.equal(headers['X-Branch-Id'], url.startsWith('users/') ? undefined : 'old', url);
    }
});

async function login(saved, count = 2) {
    const selected = [], rows = [], cache = {};
    const response = { data: { sid: 'user', branchId: 'new', branchCount: count,
        print_type: [{ branch_id: { $oid: 'new' }, printing_size: 80 }] } };
    const chain = { show() {}, hide() {}, html() {}, append: html => rows.push(html),
        each: fn => response.data.print_type.forEach((x, i) => fn(i, x)) };
    const PosnicPro = {
        users: { selectedUserBranchDisplay: id => selected.push(id) },
        i18n: { t: () => '' }, local: { set: (k, v) => { cache[k] = v; } },
        get: (url, cb) => {
            assert.equal(url, 'users/userBranchSelection');
            cb({ data: { branch_id: ['new', 'other'].map(id => ({ branch_access: id, branch_name: id })) } });
        }
    };
    const context = vm.createContext({ PosnicPro, $: () => chain, response,
        db: { currentbranch: { get: () => Promise.resolve(saved) } } });
    const method = users.slice(users.indexOf('    selectedBranch: function'), users.indexOf('    userAccessBranch: function'));
    vm.runInContext('Object.assign(PosnicPro.users, {' + method + '});', context);
    const lookup = users.split('// A saved branch is a preference')[1].split('                    } else {')[0];
    await vm.runInContext(lookup.slice(lookup.indexOf('db.currentbranch')), context);
    return { selected, rows, cache };
}

test('a missing, stale or different operator preference leaves the branch choice open', async () => {
    for (const saved of [undefined, { user_id: 'user', branch_id: 'removed' }, { user_id: 'previous', branch_id: 'new' }]) {
        const result = await login(saved);
        assert.deepEqual(result.selected, []);
        assert.equal(result.rows.length, 2);
        assert.equal(result.cache.branch_id_set, undefined);
    }
});

test('a valid preference keeps print settings and a single branch supersedes stale storage', async () => {
    const result = await login({ user_id: 'user', branch_id: 'new' });
    assert.deepEqual(result.selected, ['new']);
    assert.equal(result.cache.printing_size, 80);
    assert.deepEqual((await login({ user_id: 'user', branch_id: 'removed' }, 1)).selected, ['new']);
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
