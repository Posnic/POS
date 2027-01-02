'use strict';

/*
 * The public demo's collar holds (DEMO_SHOP_PLAN §4).
 *
 * DEMO_MODE ships in every build, inert without the env flag. These pins
 * hold the load-bearing pieces: every outbound channel checks the flag,
 * the password/user doors carry the guard, runtime-info exposes the flag
 * the pages render from, and the demo face rides both bundles.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('every outbound channel checks the demo flag', () => {
  assert.match(read('api/src/utils/email.js'), /demo-mode.*isDemoMode/s);
  const sms = read('api/src/services/sms.service.js');
  assert.ok((sms.match(/isDemoMode\(\)/g) || []).length >= 4, 'an SMS sender lost its guard');
  assert.match(read('api/src/services/whatsapp.service.js'), /isDemoMode\(\)/);
});

test('the password and user doors carry the guard', () => {
  const settings = read('api/src/routes/settings.routes.js');
  assert.ok((settings.match(/demoGuard/g) || []).length >= 3, 'settings password doors unguarded');
  const users = read('api/src/routes/users.routes.js');
  assert.ok((users.match(/demoGuard/g) || []).length >= 6, 'user mutation doors unguarded');
});

test('runtime-info exposes the flag and the face rides both bundles', () => {
  assert.ok((read('api/app.js').match(/info\.demo = /g) || []).length >= 2);
  const map = JSON.parse(read('frontend/pages_css_js_map.json'));
  for (const page of ['dashboard', 'login']) {
    assert.ok(map[page].js.includes('static/script/js/core/demo-mode.js'), page + ' lost the demo face');
  }
});

test('the refusal says it is the demo, in words', () => {
  assert.match(read('api/src/config/demo-mode.js'), /resets on the hour/);
});

test('the desktop-app pitch is an inline card below the form, never a wall', () => {
  /* Owner's ruling: the old appNudge modal covered the whole viewport - on
     the demo it sat ON TOP of the Enter-as buttons (caught by the external
     smoke, not by review). Now it must be a card inserted after login_form,
     and nothing in its block may take over the screen. */
  const login = read('frontend/login.html');
  const start = login.indexOf('posnic_app_card');
  assert.ok(start !== -1, 'the inline app card vanished from login.html');
  const block = login.slice(login.lastIndexOf('<script>', start), login.indexOf('</script>', start));
  assert.match(block, /insertAdjacentElement\('afterend'/);
  assert.ok(!/position:fixed|inset:0/.test(block), 'the app pitch blocks the view again');
  assert.ok(!login.includes('appNudge'), 'the old blocking appNudge modal is back');
  /* owner: every WEB login carries it; the desktop shell alone skips it */
  assert.match(block, /Electron.*return/);
  assert.ok(!/posnic\.io.*\.test\(location\.hostname\)/.test(block), 'the card is hostname-gated again - it belongs on every web login');
});

test('the signup nudge fires once per browser and sells the no-commitment path', () => {
  const face = read('frontend/static/script/js/core/demo-mode.js');
  /* once EVER: the done-flag is written before the modal is built, so no
     code path can show it twice */
  assert.match(face, /posnic_demo_nudge_done/);
  assert.match(face, /no commitment/i);
  assert.match(face, /Community Edition/);
});

const vm = require('node:vm');

function loginPage(hostname, demo, values = []) {
  const element = () => ({
    children: [], style: {}, setAttribute() {},
    appendChild(child) { this.children.push(child); },
  });
  const form = element();
  const submits = [];
  const fields = {
    username: {}, password: {},
    login_form: { previousElementSibling: { querySelectorAll: () => values.map(textContent => ({ textContent })) } },
    login_button: { parentElement: form, click() { submits.push([fields.username.value, fields.password.value]); } },
  };
  const body = element();
  vm.runInNewContext(read('frontend/static/script/js/core/demo-mode.js'), {
    window: { location: { hostname } },
    document: { body, createElement: element, getElementById: id => fields[id] },
    XMLHttpRequest: class {
      open() {}
      send() { this.responseText = JSON.stringify({ demo }); this.onload(); }
    },
  });
  for (const button of form.children.flatMap(wrap => wrap.children)) button.onclick();
  return { submits, banners: body.children.length };
}

test('Develop shortcuts use the login card published by nginx, independent of row order', () => {
  const card = read('scripts/sandbox/nginx-develop.conf').split('\n').find(line => line.includes('admin@develop.posnic.io'));
  const [password, ...emails] = Array.from(card.matchAll(/<code[^>]*>([^<]+)<\/code>/g), m => m[1]);
  const roles = ['admin', 'manager', 'cashier'];
  const seed = read('scripts/sandbox/seed.js');
  for (const role of roles) {
    const row = seed.split('\n').find(line => line.includes(role + '@develop.posnic.io'));
    assert.ok(row && row.includes(password), 'seed and card disagree for ' + role);
  }
  assert.deepEqual(loginPage('develop.posnic.io', true, [password, ...emails.reverse()]), {
    submits: roles.map(role => [role + '@develop.posnic.io', password]), banners: 0,
  });
});

test('Develop never guesses missing demo fields and ordinary shops have no shortcuts', () => {
  assert.deepEqual(loginPage('develop.posnic.io', true).submits, []);
  assert.deepEqual(loginPage('develop.posnic.io', true, ['example', 'cashier@develop.posnic.io']).submits,
    [['cashier@develop.posnic.io', 'example']]);
  assert.deepEqual(loginPage('shop.posnic.io', false), { submits: [], banners: 0 });
  assert.deepEqual(loginPage('demo.posnic.io', true), {
    submits: ['admin', 'manager', 'cashier'].map(role => [role, role]), banners: 1,
  });
});

test('a timed demo invitation waits for the dashboard and never covers a sale or return', t => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<body></body>', {
    url: 'https://test.invalid/public/dashboard.html#/sales/new',
    pretendToBeVisual: true, runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  const timers = [];
  w.setTimeout = (run, delay) => timers.push({ run, delay });
  w.XMLHttpRequest = class {
    open() {}
    send() { this.responseText = JSON.stringify({demo:true}); this.onload(); }
  };
  w.eval(read('frontend/static/script/js/core/demo-mode.js'));
  const prompt = () => w.document.getElementById('posnic_demo_nudge_close');
  const tick = () => {
    assert.equal(timers.length,1);
    timers.shift().run();
  };
  assert.ok(timers[0].delay > 170000);
  for (const route of ['sales/new','sales/123/edit','sales/123/return','settings']) {
    w.history.replaceState({}, '', '#/' + route);
    tick();
    assert.equal(prompt(),null);
    assert.equal(w.localStorage.getItem('posnic_demo_nudge_done'),null);
    assert.equal(timers[0].delay,30000);
  }
  w.history.replaceState({}, '', '#/dashboard');
  const field = w.document.body.appendChild(w.document.createElement('input'));
  field.focus();
  tick();
  assert.equal(prompt(),null);
  field.blur();
  const drawer = w.document.createElement('div');
  drawer.className = 'infobar-settings-sidebar sidebarview';
  drawer.setAttribute('role','dialog');
  drawer.setAttribute('aria-modal','true');
  drawer.getBoundingClientRect = () => ({top:0,left:0,bottom:600,right:400,width:400,height:600});
  w.document.body.appendChild(drawer);
  tick();
  assert.equal(prompt(),null);
  drawer.classList.remove('sidebarview');
  tick();
  assert.ok(prompt());
  assert.equal(w.localStorage.getItem('posnic_demo_nudge_done'),'1');
  w.history.replaceState({}, '', '#/sales/new');
  w.dispatchEvent(new w.Event('hashchange'));
  assert.equal(prompt(),null);
  assert.equal(timers.length,0);
});
