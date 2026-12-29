/*
 * A failed boot must never be a silent white page.
 *
 * Owner, after recovering one by clearing his own browser data: "i dont
 * [want] users to face these kind of errors." The white page he recovered
 * from had every request answering 200 and its only witness in a console
 * nobody had open; the working fix - clear this origin's data - is something
 * no shopkeeper could guess.
 *
 * The watchdog lives INLINE in dashboard.html's head, dependency-free, so it
 * still works when the bundle itself is what died - which is precisely the
 * failure it exists for. These tests hold that inline script to its rules.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(
  path.join(__dirname, '..', 'frontend', 'dashboard.html'), 'utf8');

const script = (() => {
  const at = html.indexOf('posnic_boot_help');
  assert.ok(at > -1, 'the watchdog is gone from dashboard.html');
  const start = html.lastIndexOf('<script>', at);
  const end = html.indexOf('</script>', at);
  return html.slice(start + '<script>'.length, end);
})();

test('the watchdog compiles on its own', () => {
  // eslint-disable-next-line no-new-func
  new Function(script);
});

test('it depends on nothing the bundle provides', () => {
  /* jQuery, PosnicPro, moment - all arrive with the bundle, and the bundle
     failing to arrive is the scenario. */
  const stripped = script.replace(/\/\*[\s\S]*?\*\//g, '');
  /* Plain substring checks: the jQuery marker written as a regex string
     lost a backslash on the way in and threw "Unterminated group" - a guard
     that crashes reads as a failing dependency check while checking nothing. */
  for (const dep of ['PosnicPro', 'jQuery', '$(', 'moment.', 'hasher.']) {
    assert.ok(!stripped.includes(dep), `the watchdog leans on ${dep}`);
  }
});

test('it captures both error channels and reports once', () => {
  assert.match(script, /addEventListener\('error'/);
  assert.match(script, /addEventListener\('unhandledrejection'/);
  assert.match(script, /if \(reported\) \{ return; \}/);
  assert.match(script, /api\/client-errors/);
});

test('booted means ANY sidebar painted - the layout carries one per section', () => {
  /* One .vertical-menu per section (dashboard, sale, Manage, reports), one
     shown at a time. Measuring only the FIRST declared settings routes dead
     forever: the watchdog itself was the owner's "crash", every 15 seconds,
     only on the module page, over a page that was fine underneath. */
  assert.match(script, /querySelectorAll\('\.vertical-menu, \.vertical-menu-icon'\)/);
  const menus = [{ offsetHeight: 0 }, { offsetHeight: 0 }];
  const ready = readiness(menus);
  assert.equal(ready(), false);
  menus[1].offsetHeight = 400;
  assert.equal(ready(), true);
  menus[1].offsetHeight = 0;
  assert.equal(ready(), true, 'a later phone breakpoint cannot revoke startup');
});

function readiness(menus, sale = null) {
  const code = script.slice(script.indexOf('var workspacePainted'), script.indexOf('function resetData'));
  return require('node:vm').runInNewContext(code + '\nbooted', {
    document: { querySelectorAll: () => menus, querySelector: () => sale },
  });
}

test('mobile sale startup needs visible content and stays ready in tender', () => {
  assert.equal(readiness([])(), false);
  const sale = { offsetHeight: 0 };
  const ready = readiness([], sale);
  assert.equal(ready(), false);
  sale.offsetHeight = 44;
  assert.equal(ready(), true);
  sale.offsetHeight = 0;
  assert.equal(ready(), true);
});

test('the card announces itself and never fakes a dead page', () => {
  assert.match(script, /\[watchdog\] boot card shown/);
  /* translucent backdrop: a false alarm must not LOOK like a white page */
  assert.match(script, /rgba\(244,245,247,\.9\)/);
});

test('the recovery card offers the fix the owner performed by hand', () => {
  assert.doesNotMatch(script, /localStorage\.clear\(\)/);
  assert.match(script, /localStorage\.removeItem\(key\)/);
  assert.match(script, /sessionStorage\.clear\(\)/);
  assert.match(script, /indexedDB/);
  assert.match(script, /location\.reload\(\)/);
  // and an honest sentence about what resetting costs
  assert.match(script, /signs this browser out/);
});

test('a slow connection gets patience, not a scare', () => {
  /* Keep waiting dismisses and re-arms - fifteen seconds on hotel wifi is
     not a broken till. */
  assert.match(script, /pbh_wait/);
  assert.match(script, /setTimeout\(function \(\) \{ if \(!booted\(\)\) \{ show\(\); \} \}, 20000\)/);
  assert.match(script, /\}, 15000\)/);
});

test('the reporter can never add a second failure', () => {
  const reportFn = script.slice(script.indexOf('function report'), script.indexOf('window.addEventListener'));
  assert.match(reportFn, /try \{/);
  assert.match(reportFn, /catch \(e\)/);
});

/*
 * The journal - "i want to know exact exception and or coding part of cause."
 * And the lesson its first real capture taught: the owner pasted twelve
 * copies of two missing images. Noise must collapse and must never evict
 * the real exception.
 */
test('the card carries View details, Copy, and a live journal', () => {
  assert.match(script, /pbh_details/);
  assert.match(script, /pbh_copy/);
  assert.match(script, /detailsText\(\)/);
  /* resource failures - the old blind spot - are captured too, in the
     CAPTURE phase where they actually fire */
  assert.match(script, /failed to load/);
  assert.match(script, /\}, true\);/);
});

test('identical captures collapse; resource noise gets half the book at most', () => {
  const noteFn = script.slice(script.indexOf('function note'), script.indexOf('function report'));
  assert.match(noteFn, /times \+= 1/);
  assert.match(noteFn, /resources >= 6\) \{ return; \}/);
  assert.match(noteFn, /journal\.length >= 12\) \{ return; \}/);
  /* and the repeat count is visible in the details */
  assert.match(script, /×/);
});

test('the journal rides the beacon so the cause is readable remotely', () => {
  const reportFn = script.slice(script.indexOf('function report'), script.indexOf('function detailsText'));
  assert.match(reportFn, /journal: journal\.slice\(0, 3\)/);
});

test('no partial ships a phantom image - //:0 and src="" fetch the page itself', () => {
  /* An empty src resolves to the DOCUMENT URL; //:0 was a "blank" that
     errors on every render. Both filled the journal's first outing. */
  const glob = fs.readdirSync(path.join(__dirname, '..', 'frontend', 'modules'));
  for (const f of glob.filter((n) => n.endsWith('.html'))) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'modules', f), 'utf8');
    assert.ok(!src.includes('src="//:0"'), f + ' ships the //:0 phantom image');
    assert.ok(!src.includes('src=""'), f + ' ships an empty img src');
  }
  const settings = fs.readFileSync(
    path.join(__dirname, '..', 'frontend', 'static', 'script', 'js', 'modules', 'js', 'settings.js'), 'utf8');
  assert.ok(!settings.includes('//:0'), 'settings.js sets the //:0 phantom again');
});

test('a new dashboard build resets local probes without sending a crash report', () => {
  const start = html.lastIndexOf("document.addEventListener('DOMContentLoaded'", html.indexOf("getItem('posnic_css_seen')"));
  const end = html.indexOf('});', start);
  assert.ok(start >= 0 && end > start);
  const state = new Map([['posnic_css_seen', 'old']]);
  const reports = [];
  const context = {
    K: 'posnic_boot_flight',
    document: {
      querySelector: () => ({getAttribute: name => name + '.new'}),
      addEventListener: (_, run) => run(),
    },
    localStorage: {
      getItem: key => state.get(key),
      setItem: (key, value) => state.set(key, value),
    },
    beaconMsg: message => reports.push(message),
  };
  const load = () => require('node:vm').runInNewContext(html.slice(start, end + 3), context);
  load();
  assert.equal(state.get('posnic_css_seen'), 'href.new+src.new');
  assert.equal(state.get('posnic_boot_flight_cdeaths'), '0');
  assert.equal(state.get('posnic_fn_probe'), '0');
  assert.equal(state.get('posnic_fresh_boot'), '1');
  state.set('posnic_boot_flight_cdeaths', '2');
  load();
  assert.equal(state.get('posnic_boot_flight_cdeaths'), '2');
  assert.deepEqual(reports, []);
});

test('a delayed table workspace dismisses startup help on narrow tills without a sidebar',()=>{
  const begin=script.indexOf('var workspacePainted');
  const end=script.indexOf('function resetData',begin);
  const heading={offsetHeight:0};
  const ready=require('node:vm').runInNewContext(script.slice(begin,end)+';booted',{
    document:{querySelectorAll:()=>[],querySelector:q=>q.includes('#kot_v2 .kv2-heading')?heading:null}
  });
  assert.equal(ready(),false);
  heading.offsetHeight=48;
  assert.equal(ready(),true);
  heading.offsetHeight=0;
  assert.equal(ready(),true);
  let tick,removed=false;
  require('node:vm').runInNewContext(script.slice(script.indexOf('var bootedPoll'),script.lastIndexOf('}());')),{
    booted:ready,setInterval:fn=>{tick=fn;},clearInterval(){},
    document:{getElementById:id=>id==='posnic_boot_help'?{remove(){removed=true;}}:null}
  });
  tick();
  assert.equal(removed,true);
});

test('browser cache reset retains original pending payments and kitchen drafts without copying them',()=>{
  const names=['login','posnic.payment:shop:east:815','cache','posnic.kot-v2.draft:shop:east:owner','language'];
  const store=new Map(names.map(key=>[key,key+'-fixture']));
  const localStorage={get length(){return store.size;},key:i=>[...store.keys()][i],removeItem:key=>store.delete(key)};
  const reset=script.slice(script.indexOf('function resetData'),script.indexOf('function show()',script.indexOf('function resetData')));
  let signedOut=false,reloaded=false;
  require('node:vm').runInNewContext(reset+';resetData()',{
    localStorage,sessionStorage:{clear(){signedOut=true;}},indexedDB:null,location:{reload(){reloaded=true;}}
  });
  assert.deepEqual([...store.keys()],[names[1],names[3]]);
  assert.ok(signedOut && reloaded);
});
