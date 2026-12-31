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
    dashboardLoaded: true, document: { querySelectorAll: () => menus, querySelector: () => sale },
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
  assert.match(script, /discardExcept\(localStorage,/);
  assert.doesNotMatch(script, /sessionStorage\.clear\(\)/);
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
    dashboardLoaded:true,document:{querySelectorAll:()=>[],querySelector:q=>q.includes('#kot_v2 .kv2-heading')?heading:null}
  });
  assert.equal(ready(),false);
  heading.offsetHeight=48;
  assert.equal(ready(),true);
  heading.offsetHeight=0;
  assert.equal(ready(),true);
  let tick;
  const events=[];
  require('node:vm').runInNewContext(script.slice(script.indexOf('var bootedPoll'),script.lastIndexOf('}());')),{
    booted:ready,setInterval:fn=>{tick=fn;},clearInterval(){},
    document:{getElementById:id=>id==='posnic_boot_help'?{open:true,close(){events.push('close');},remove(){events.push('remove');}}:null}
  });
  tick();
  assert.deepEqual(events,['close','remove']);
});

test('browser cache reset retains original pending payments and kitchen drafts without copying them',()=>{
  const names=['login','posnic.payment:shop:east:815','cache','posnic.kot-v2.draft:shop:east:owner','language'];
  const store=new Map(names.map(key=>[key,key+'-fixture']));
  const localStorage={get length(){return store.size;},key:i=>[...store.keys()][i],removeItem:key=>store.delete(key)};
  const reset=script.slice(script.indexOf('function resetData'),script.indexOf('function show()',script.indexOf('function resetData')));
  let signedOut=false,reloaded=false;
  require('node:vm').runInNewContext(reset+';resetData()',{
    localStorage,sessionStorage:{length:1,key:()=> 'login',removeItem:key=>{signedOut=key==='login';}},indexedDB:null,location:{reload(){reloaded=true;}}
  });
  assert.deepEqual([...store.keys()],[names[1],names[3]]);
  assert.ok(signedOut && reloaded);
});


test('recovery retains scoped transaction references, documents and drafts but removes session data', async () => {
  const keep = ['posnic.invoice.pending.v1:scope', 'posnic.order-journal.v1:scope:id', 'posnic.parked.cash.v1.branch.user.register.INR.2.sale',
    'posnic.till.return.v1.branch.user.register.sale', 'posnic.quick-stock.pending.shop.branch.user',
    'posnic.item-v2.draft:scope', 'posnic.payment:scope', 'posnic.kot-v2.draft:scope'];
  const tab = ['posnic.counter.invoice.v1.branch.user.register', 'posnic.counter.quote.v1.branch.user.register'];
  const fake = keys => {
    const values = new Map(keys.map(k => [k, 'original ' + k]));
    return { values, get length(){return values.size;}, key:i=>[...values.keys()][i],
      removeItem:key=>values.delete(key), clear:()=>values.clear() };
  };
  const localStorage = fake([...keep, 'user', 'session', 'posnic.order-journal.v1x', 'posnic.outlet.window.id']);
  const sessionStorage = fake([...tab, 'session', 'posnic.register.fromSale.v1', 'posnic.counter.invoice.v2.bad']);
  const removed = [];
  const indexedDB = {
    databases: async () => [{ name:'posnic-price-drafts',version:1 },{ name:'posnicpro',version:20 },
      { name:'posnicpro-outlet-0123456789abcdef01234567',version:10 }, {name:'other',version:20}],
    deleteDatabase: name=>removed.push(name)
  };
  const reset=script.slice(script.indexOf('function resetData'),script.indexOf('function show()',script.indexOf('function resetData')));
  let reloads = 0;
  require('node:vm').runInNewContext(reset+';resetData()', {
    localStorage,sessionStorage,indexedDB,window:{indexedDB},location:{reload(){reloads++;}},setTimeout:()=>0
  });
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepStrictEqual([...localStorage.values.keys()],keep);
  assert.deepStrictEqual([...sessionStorage.values.keys()],tab);
  for(const [key,value] of [...localStorage.values,...sessionStorage.values])assert.equal(value,'original '+key);
  assert.deepStrictEqual(removed,['posnicpro']);
  assert.equal(reloads,1);
});

test('phone startup leaves IndexedDB and other apps alone while retiring the dashboard worker', async () => {
  const start=html.indexOf('var phoneish = window.__mobileSafeMode');
  const end=html.indexOf('} catch (eq)',start);
  assert.ok(start>0 && end>start);
  const removed=[];
  const registration = path => ({scope:'https://example.test/'+path,
    active:{scriptURL:'https://example.test/'+path+'sw.js'},unregister:async()=>removed.push(path)});
  const window={__mobileSafeMode:true};
  const caches={keys:async()=>['posnic-static-0123456789abcdef','other-app'],delete:async name=>removed.push(name)};
  const indexedDB={databases:async()=>[{name:'posnic-price-drafts'}],deleteDatabase:name=>removed.push(name)};
  const navigator={serviceWorker:{getRegistrations:async()=>[registration('public/'),registration('kitchen/')]}};
  require('node:vm').runInNewContext(html.slice(start,end),{window:Object.assign(window,{caches,indexedDB}),
    navigator,caches,indexedDB,URL,location:{href:'https://example.test/public/dashboard.html'},sessionStorage:{getItem:()=>true}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepStrictEqual(removed.sort(),['posnic-static-0123456789abcdef','public/']);
});


test('worker activation retires only earlier Posnic static bundles', async () => {
  const listeners = {}, removed = [];
  const source = fs.readFileSync(path.join(__dirname,'../frontend/sw-template.js'), 'utf8')
    .replaceAll('__BUILD_HASH__', 'aaaaaaaaaaaaaaaa').replace('__PRECACHE__','[]');
  const self = {
    addEventListener:(type,callback)=>{listeners[type]=callback;},
    registration:{},clients:{claim:async()=>{}}
  };
  const caches = {
    keys:async()=>['posnic-static-aaaaaaaaaaaaaaaa','posnic-static-bbbbbbbbbbbbbbbb','kitchen-assets','posnic-static-other'],
    delete:async key=>removed.push(key)
  };
  require('node:vm').runInNewContext(source,{self,caches});
  let done;
  listeners.activate({waitUntil:promise=>{done=promise;}});
  await done;
  assert.deepStrictEqual(removed,['posnic-static-bbbbbbbbbbbbbbbb']);
});

test('an unanswered database listing cannot delete a store after the reset timeout', async () => {
  const reset=script.slice(script.indexOf('function resetData'),script.indexOf('function show()',script.indexOf('function resetData')));
  let finish, timeout, reloads=0;
  const deleted=[];
  const indexedDB={databases:()=>new Promise(resolve=>{finish=resolve;}),deleteDatabase:name=>deleted.push(name)};
  require('node:vm').runInNewContext(reset+';resetData()',{
    window:{indexedDB},indexedDB,location:{reload(){reloads++;}},setTimeout:callback=>{timeout=callback;}
  });
  timeout();
  finish([{name:'posnicpro',version:20}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepStrictEqual(deleted,[]);
  assert.equal(reloads,1);
});

test('a painted menu cannot hide a missing dashboard bundle', () => {
  const code = script.slice(script.indexOf('var dashboardLoaded'),script.indexOf('function resetData'));
  let loaded;
  const ready = require('node:vm').runInNewContext(code+';booted',{
    document:{addEventListener:(event,fn,capture)=>{
      assert.equal(event,'load');assert.equal(capture,true);loaded=fn;
    },querySelectorAll:()=>[{offsetHeight:300}]}
  });
  assert.equal(ready(),false);
  loaded({target:{tagName:'SCRIPT',src:'https://example.test/public/script/vendor.js'}});
  assert.equal(ready(),false);
  loaded({target:{tagName:'SCRIPT',src:'https://example.test/public/script/dashboard.01234567.js?v=1'}});
  assert.equal(ready(),true);
});
