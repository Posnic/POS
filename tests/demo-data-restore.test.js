const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { blockAt, cssReader, stripComments } = require('./helpers/source-lookup');

/*
 * Putting the sample data back, with something to watch while it happens.
 *
 * Owner ask: "when demo data enabled again. we can do insert data by progress
 * bar."
 *
 * Switching Demo Data off only HIDES, so turning it back on is usually
 * instant - the rows never went anywhere. This is for the shop that removed
 * the samples for good: without it the switch appears to do nothing, because
 * there is nothing left to unhide.
 */

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const settingsJs = stripComments(
  read('frontend', 'static', 'script', 'js', 'modules', 'js', 'settings.js'),
);
const installSvc = stripComments(read('api', 'src', 'services', 'install.service.js'));
const routes = read('api', 'src', 'routes', 'items.routes.js');
const cssRule = cssReader(read('frontend', 'static', 'style', 'css', 'custom.css'));

/*
 * reseedDemoData is bounded by NAME, not brace-matched.
 *
 * Its signature destructures, so matching braces from the marker stops at
 * that pair and returns a few characters. Every assertion against them would
 * fail - and a doesNotMatch would pass while proving nothing.
 */
const reseed = (() => {
  const from = installSvc.indexOf('async reseedDemoData');
  const to = installSvc.indexOf('async _insertBusinessTypeDemoData');
  assert.notStrictEqual(from, -1, 'reseedDemoData is gone');
  assert.ok(to > from, 'reseedDemoData no longer sits above _insertBusinessTypeDemoData');
  return installSvc.slice(from, to);
})();

/* ------------------------------------------------------------------ *
 * When it runs
 * ------------------------------------------------------------------ */

test('it acts only when the switch actually MOVED', () => {
  /*
   * Calling this on every features save would put a progress bar in front of
   * somebody who changed the tax switch, which is its own small insult. Both
   * directions live behind the same guard now: seed on off->on with nothing
   * there, and - since the owner made off a deletion - purge on on->off, but
   * only when the person consented at the moment of unchecking.
   */
  const fn = blockAt(settingsJs, 'PosnicPro.settings.syncDemoDataAfterSave = function (nowOnArg)');
  assert.doesNotMatch(fn, /PosnicPro\.post|installIntroSamples|_seed/, 'saving Features must never install samples');
  assert.match(fn, /if \(!on && was !== false && PosnicPro\.settings\._demoPurgeArmed\)/,
    'the purge must need BOTH the on->off transition AND the consent');
});

test('switching off deletes only with consent, and a failed save deletes nothing', () => {
  /*
   * Owner: "when demo data switched off, existing data needs to deleted with
   * confirmation. just ask user concent." The consent ARMS the deletion; the
   * deletion runs only after the save SUCCEEDS - both call sites sit inside
   * success handlers - so a save that failed cannot delete data whose switch
   * is, as far as the server knows, still on. Cancel re-checks the box and
   * leaves no trace.
   */
  const confirm = blockAt(settingsJs, 'PosnicPro.settings.confirmDemoOff = function (checkbox, alsoRevert)');
  assert.match(confirm, /_demoPurgeArmed = true/);
  assert.match(confirm, /prop\('checked', true\)/);
  assert.match(confirm, /\}, function \(\) \{/, 'SweetAlert v6 rejects on cancel - both handlers required');
  /* The words the owner asked for: what is removed, what is kept, and -
     after a shop found sample purchases still there - purchases named among
     them rather than left to be guessed at. */
  assert.match(confirm, /products, sales, purchases, quotes, customers and suppliers/);
  assert.match(confirm, /including mixed sales/);
  assert.match(confirm, /Sales containing only your own products stay/);

  const sync = blockAt(settingsJs, 'PosnicPro.settings.syncDemoDataAfterSave = function (nowOnArg)');
  assert.match(sync, /PosnicPro\.delete\(\{ url: 'items\/demo'/);
});

test('the demo switch asks at the moment of unchecking, in every doorway', () => {
  /* The Features card (which #fp_master mirrors) and the welcome's own
     toggle. A doorway without the question is a doorway that deletes
     silently. */
  assert.match(settingsJs, /this\.id === 'module_demo_data_enable' && !this\.checked/);
  assert.match(settingsJs, /confirmDemoOff\(this, \['#fp_master'\]\)/);
  assert.match(settingsJs, /'#fi_module_demo_data_enable', function/);
});

test('the Demo Data page has a reset button that reuses the guarded swap', () => {
  /* "inside have reset button to have fresh data again withing same
     industry" - the existing delete-then-seed run pointed at the installed
     trade, so it inherits every protection that flow has. */
  const reset = blockAt(settingsJs, 'reset: function ()');
  assert.match(reset, /self\._current \|\| \$\('#demo_pack_choice'\)\.val\(\)/);
  assert.match(reset, /self\._run\(key\)/);
  assert.match(settingsJs, /'#demo_pack_reset', function/);
  /* Enabled only when samples are installed: a shop with none has nothing to
     refresh, and a Reset that "works" there is the install button wearing a
     misleading name. Found surviving mutation. */
  assert.match(settingsJs, /\$\('#demo_pack_reset'\)\.prop\('disabled', !self\._current\)/);
});

test('the previous state is captured when settings load', () => {
  /* off->on cannot be told from on->on without knowing what it was. */
  assert.match(settingsJs, /_demoWasOn = data\.module_demo_data_enable !== false/);
});

test('intro handles an existing pack quietly on current and legacy servers only', () => {
  const fn = blockAt(settingsJs, 'PosnicPro.settings.installIntroSamples = function (options)');
  const calls = [];
  const progress = { open() {}, close: (msg, ok) => calls.push([msg, ok]) };
  const settings = { demoProgress: progress };
  const duplicate = 'The sample data is already here - switch Demo Data on to see it.';
  let success, failure;
  const post = (params, done, fail) => {
    assert.deepStrictEqual(Array.from(params.quietStatuses), [400]);
    assert.strictEqual(params.url, 'items/demo');
    assert.deepStrictEqual(JSON.parse(params.data), { keepExisting: true });
    success = done;
    failure = fail;
  };
  require('node:vm').runInNewContext(fn, { PosnicPro: { settings, post } });
  settings.installIntroSamples({ title: 'Samples' });
  success({ type: 'success', data: { alreadyPresent: true }, message: 'Ready' });
  failure({ status: 400, responseText: JSON.stringify({ message: duplicate }) });
  failure({ status: 400, responseJSON: { message: 'Branch already closed' } });
  failure({ status: 403, responseJSON: { message: duplicate } });
  failure({ status: 400, responseText: 'null' });
  assert.deepStrictEqual(calls, [
    ['Ready', true], [null, true], ['Branch already closed', false],
    [duplicate, false], ['Could not add the sample data', false],
  ]);
});

/* ------------------------------------------------------------------ *
 * The bar
 * ------------------------------------------------------------------ */

test('the bar never reaches the end on its own', () => {
  /*
   * The server does the work in one request and cannot report a percentage.
   * A bar that marches to 100% and then sits there says the work is finished
   * when it is not, which is worse than showing no bar at all.
   */
  const mod = blockAt(settingsJs, 'PosnicPro.settings.demoProgress = {');
  assert.match(mod, /Math\.min\(90/, 'the crawl is not capped below 100');
  const close = blockAt(settingsJs, 'close: function (message, ok)');
  assert.match(close, /_set\(100/, 'the end is never reached even on the answer');
});

test('the ticker is stopped when the work finishes', () => {
  /* A left-running interval would keep moving a bar on a hidden modal, and
     the next open would start from wherever it had crept to. */
  const close = blockAt(settingsJs, 'close: function (message, ok)');
  assert.match(close, /clearInterval/);
});

test('the steps say what is being added, not just that something is', () => {
  const mod = blockAt(settingsJs, 'PosnicPro.settings.demoProgress = {');
  for (const word of ['products', 'sales', 'quotes']) {
    assert.match(mod, new RegExp(word, 'i'), `the steps never mention ${word}`);
  }
});

test('the bar is styled and respects reduced motion', () => {
  assert.match(cssRule('.demo-progress-bar {', '.demo-progress-track {'), /width/);
  assert.match(
    read('frontend', 'static', 'style', 'css', 'custom.css'),
    /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.demo-progress-bar \{ transition: none; \}/,
    'the bar keeps sliding for people who asked it not to',
  );
});

/* ------------------------------------------------------------------ *
 * The server side
 * ------------------------------------------------------------------ */

test('existing samples return success before any new rows are inserted', () => {
  const existing = blockAt(reseed, 'if (already)');
  assert.match(existing, /status: true/);
  assert.match(existing, /alreadyPresent: true/);
  assert.ok(reseed.indexOf('if (already)') < reseed.indexOf('this._insertBusinessTypeDemoData('));
});

test('deleted samples do not count as present', () => {
  /* Removing demo data soft-deletes the items. If those still counted, a shop
     that cleared the samples could never get them back. */
  const fn = reseed;
  assert.match(fn, /del_status: \{ \$nin/, 'binned items still block a re-seed');
});

test('the shop gets back the pack it had, not the default', () => {
  const fn = reseed;
  assert.match(fn, /previous && previous\.demo_pack/, 'the previous pack is ignored');
});

test('it reuses the shop’s own supplier, unit and tax', () => {
  /* Otherwise the samples arrive with a second set of everything beside the
     shop's own. */
  const fn = reseed;
  for (const c of ['suppliers', 'unit', 'grouptax']) {
    assert.ok(fn.includes(`collection('${c}')`), `${c} is not read from the shop`);
  }
});

test('the endpoint exists and is a POST', () => {
  /* DELETE /demo removes, POST /demo restores - one noun, two verbs. */
  assert.match(routes, /router\.post\('\/demo', bindController\(itemsController\.reseedDemoData\)\)/);
  assert.match(routes, /router\.delete\('\/demo', bindController\(itemsController\.purgeDemoData\)\)/);
});

test('a late onboarding response on Return Sale does not trigger the shared error toast', () => {
  const alerts = [];
  const status = [];
  const settings = { demoProgress: { open() {}, close: (msg, ok) => status.push([msg, ok]) } };
  const client = { settings, alert: (type, msg) => alerts.push([type, msg]) };
  let reject;
  const $ = () => ({ remove() {} });
  $.ajax = () => ({ done() {}, fail(fn) { reject = fn; } });
  const context = {
    PosnicPro: client, API_URL: '/api/', $, navigator: { userAgent: 'Electron/43' },
    window: { addEventListener() {}, location: { pathname: '/dashboard.html', hash: '#/setup' } },
    localStorage: { getItem() {}, setItem() {} }, console: { log() {}, error() {} }, setTimeout() {},
  };
  const vm = require('node:vm');
  vm.runInNewContext(read('frontend', 'static', 'script', 'js', 'core', 'ajax.js'), context);
  vm.runInNewContext(blockAt(settingsJs, 'PosnicPro.settings.installIntroSamples = function (options)'), context);
  settings.installIntroSamples({ title: 'Samples' });
  context.window.location.hash = '#/sales/return';
  reject({ status: 400, responseJSON: {
    type: 'error', message: 'The sample data is already here - switch Demo Data on to see it.',
  } });
  assert.deepStrictEqual(alerts, []);
  assert.deepStrictEqual(status, [[null, true]]);
  client.post({ url: 'sales/return', data: '{}' }, () => {}, () => {});
  reject({ status: 400, responseJSON: { type: 'error', message: 'Invalid quantity' } });
  assert.deepStrictEqual(alerts, [['error', 'Invalid quantity']]);
});
