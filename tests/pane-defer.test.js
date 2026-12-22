'use strict';

/*
 * The furled panes stay furled (PAGE_SPLIT_ANALYSIS Option A, slice 1).
 *
 * The build wraps every report pane in <template class="pane-defer">:
 * parsed, never rendered - a third of the phone's rendered tree
 * (measured: 19,531 -> 13,089 elements) on the tab iOS keeps killing for
 * memory. These pins hold the three load-bearing pieces: the build wraps
 * the whole defer set, the core inflates for non-checkout desktop and at the reports
 * choke point, and no pane with an inline <script> ever joins the set -
 * adopting template content EXECUTES scripts it holds.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FRONTEND = path.join(__dirname, '..', 'frontend');
const htmlJs = fs.readFileSync(path.join(FRONTEND, 'gulpfile.js/html.js'), 'utf8');
const core = fs.readFileSync(
  path.join(FRONTEND, 'static/script/js/core/PosnicPro.js'), 'utf8');

function deferSet() {
  const m = htmlJs.match(/PHONE_DEFER = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(m, 'PHONE_DEFER set missing from the build');
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

test('the defer set names real, script-free module panes', () => {
  const files = deferSet();
  assert.ok(files.length >= 20, 'the defer set shrank to ' + files.length);
  for (const f of files) {
    const p = path.join(FRONTEND, 'modules', f);
    assert.ok(fs.existsSync(p), f + ' is in the defer set but not in modules/');
    const src = fs.readFileSync(p, 'utf8');
    assert.doesNotMatch(src, /\bitems_tax\b/, f + ' needs tax initialization at first report load');
    assert.ok(!/<script\b/i.test(src),
      f + ' carries a <script> - adopting its template would execute it');
  }
});

test('every defer-set pane has lazy-chunk JS, never boot-bundle JS', () => {
  const map = JSON.parse(fs.readFileSync(path.join(FRONTEND, 'pages_css_js_map.json'), 'utf8'));
  const bootJs = (map.dashboard.js || []).join('\n');
  /* priceSettings' module is report_pricesettings.js - in the lazy list */
  const lazy = (map.lazy_reports || []).join('\n');
  assert.ok(lazy.includes('report_sales.js'), 'lazy reports list moved?');
  /* the pin: no lazy report file may ALSO be in the boot bundle */
  for (const f of map.lazy_reports || []) {
    assert.ok(!bootJs.includes(f.split('/').pop()),
      f + ' is in BOTH the boot bundle and the lazy chunk');
  }
});

test('the core inflates panes for desktop and at the reports choke point', () => {
  assert.match(core, /function __posnicInflatePanes\(\)/);
  assert.match(core, /template\.pane-defer/);
  /* Desktop outside checkout mounts at startup. */
  assert.match(core, /pointer: coarse.*matches\)\)\s*\{\s*__posnicInflatePanes\(\)/s);
  /* the one choke point: lazy.load('reports') inflates first */
  assert.match(core, /if \(name === 'reports'\) \{ __posnicInflatePanes\(\); \}/);
});

function paneFixture(route, touch) {
  const {JSDOM} = require('jsdom');
  const dom = new JSDOM('<select id="draft"><option>keep</option></select>' +
    '<template class="pane-defer"><section id="day"><select class="select2"></select></section></template>',
    {url:'https://test.invalid/dashboard.html#/'+route, runScripts:'outside-only'});
  const w = dom.window;
  w.matchMedia = () => ({matches:touch});
  w.eval(fs.readFileSync(path.join(FRONTEND,'static/script/js/jquery.min.js'),'utf8'));
  const calls = [], pending = [];
  const login = {userid:'user',branch_id_set:'branch'};
  w.__posnicDashboardSelects = fields => calls.push(fields[0].parentNode.id);
  w.PosnicPro = {
    local:{get:key=>login[key]},
    get:(url,done,fail)=>pending.push({done,fail}),
    dashboard:{reportPeriods:scope=>calls.push(scope[0].id)},
    setBranchDropdownOption:(data,scope)=>calls.push(scope[0].id)
  };
  const start = core.indexOf('var __lateReportRoots');
  w.eval(core.slice(start,core.indexOf('PosnicPro = {',start)));
  return {w,calls,pending,login};
}

test('only checkout and touch defer reports, repeated opens never rebuild draft controls', async t => {
  for (const [route,touch,defer] of [['sales/new',false,true],['dashboard',true,true],
      ['sales/new',true,true],['dashboard',false,false],['quickreport',false,false]]) {
    const {w,calls,pending}=paneFixture(route,touch);
    t.after(()=>w.close());
    assert.equal(!!w.document.querySelector('#day'),!defer);
    w.__posnicInflatePanes();
    w.__posnicInflatePanes();
    assert.equal(w.document.querySelectorAll('#day').length,1);
    const ready=w.__posnicRepairInflatedPanes();
    if(defer)pending.shift().done({type:'success',data:[{id:'branch'}]});
    await ready;
    await w.__posnicRepairInflatedPanes();
    assert.deepEqual(calls,defer?['day','day','day']:[]);
    assert.equal(pending.length,0);
    assert.equal(w.document.querySelector('#draft').value,'keep');
  }
});

test('stale outlet or user responses cannot seed the first report and a failed load can retry', async t => {
  const {w,calls,pending,login}=paneFixture('sales/new',false);
  t.after(()=>w.close());
  w.__posnicInflatePanes();
  const response={type:'success',data:[{id:'new'}]};
  for(const key of ['branch_id_set','userid']){
    const ready=w.__posnicRepairInflatedPanes();
    login[key]='new';
    pending.shift().done(response);
    await assert.rejects(ready,/branch unavailable/);
  }
  const offline=w.__posnicRepairInflatedPanes();
  pending.shift().fail(new Error('offline'));
  await assert.rejects(offline,/offline/);
  assert.deepEqual(calls,[]);
  const retry=w.__posnicRepairInflatedPanes();
  pending.shift().done(response);
  await retry;
  assert.deepEqual(calls,['day','day','day']);
});

test('returning to the same report during a slow load enters it only once', async () => {
  const routes = fs.readFileSync(path.join(FRONTEND, 'static/script/js/routes.js'), 'utf8');
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const PosnicPro = { lazy: { _sets: { reports: true }, load: () => ready } };
  const context = { PosnicPro };
  require('node:vm').runInNewContext(routes.split('$(document).ready')[0], context);
  const entered = [];
  context.withModule('daily', () => entered.push('stale'));
  context.routeSequence += 2; // back to checkout, then Day-End again
  context.withModule('daily', () => entered.push('current'));
  PosnicPro.daily = {};
  release();
  await ready;
  assert.deepStrictEqual(entered, ['current']);
});
