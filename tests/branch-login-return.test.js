const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'frontend', name), 'utf8');
const session = read('layouts/session-context.html').split('<script>')[1].split('</script>')[0];
const guard = read('dashboard.html').split('<script>')[1].split('</script>')[0];

for (const hash of ['#/branches/new', '#/branches/0123456789abcdef01234567/edit']) {
  test('sign-in retains the local form ' + hash, () => {
    const navigation = [];
    const ctx = {
      document: { cookie: '', documentElement: {style:{}} },
      window: { location: { hash, replace: target => navigation.push(target) }, addEventListener() {} }
    };
    vm.runInNewContext(session + guard, ctx);
    assert.deepEqual(navigation, ['login.html' + hash]);
    assert.equal(ctx.posnicDashboardPath(), 'dashboard.html' + hash);
    assert.equal(ctx.document.documentElement.style.display, 'none');
  });
}

test('ordinary login ignores unrelated or malformed branch destinations', () => {
  const ctx = { window: {location:{}} };
  vm.runInNewContext(session,ctx);
  for (const hash of ['', '#/sales/new', '#/branches/', '#/branches/new?next=other',
    '#/branches/abc/edit', '#/branches/new/extra', '#/branches/0123456789abcdef01234567/delete']) {
    ctx.window.location.hash = hash;
    assert.equal(ctx.posnicDashboardPath(), 'dashboard.html#/dashboard');
  }
});

test('first-run completion returns once to the requested form, normal setup still opens sales', () => {
  const code = read('static/script/js/modules/js/settings.js');
  const start = code.indexOf('    startSelling: function');
  const method = code.slice(start, code.indexOf('\n    },',start)+7);
  for (const target of ['', '#/branches/new', '#/branches/0123456789abcdef01234567/edit']) {
    const calls = [];
    const features = { _introBranch: target };
    const ctx = {PosnicPro:{features}, hasher:{setHash:hash=>calls.push(hash)},
      $:()=>({length:0}), setTimeout:go=>go()};
    vm.runInNewContext('({' + method + '}).startSelling()', ctx);
    assert.deepEqual(calls,[target.slice(2)||'sales/new']);
    assert.equal(features._introBranch,'');
  }
});

test('setup poll after the settings reply retains the original branch destination', () => {
  const code = read('static/script/js/modules/js/settings.js');
  const start = code.indexOf('    maybeShowIntro: function');
  const method = code.slice(start, code.indexOf('\n    },', start) + 7);
  for (const hash of ['#/branches/new', '#/branches/0123456789abcdef01234567/edit', '#/dashboard']) {
    const location = {hash};
    const features = {_blob: () => ({first_run_decided:false}), renderIntro() {}};
    const ctx = {window:{location}, PosnicPro:{features},
      hasher:{setHash:route => { location.hash = '#/' + route; }},
      $:() => ({length:1, prop() {}, modal() {}})};
    const check = vm.runInNewContext(session + '({' + method + '}).maybeShowIntro', ctx);
    check();
    assert.equal(location.hash, '#/settings/modules');
    check();
    assert.equal(features._introBranch, hash.startsWith('#/branches/') ? hash : '');
  }
});
