const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync('frontend/static/script/js/modules/js/kot-workspace.js', 'utf8');
test('KOT layout does not open the legacy table drawer on unrelated pages', () => {
  const dom = new JSDOM('<style>.infobar-settings-sidebar{width:0;overflow:hidden}.infobar-settings-sidebar.sidebarview{width:97%}</style><div id="infobar-settings-sidebar-table-selection" class="infobar-settings-sidebar"></div>', {runScripts:'outside-only'});
  const w=dom.window;w.PosnicPro={};w.$=require('jquery')(w);w.eval(source);
  const drawer=w.document.getElementById('infobar-settings-sidebar-table-selection');
  assert.equal(w.getComputedStyle(drawer).width,'0px');
  assert.equal(drawer.classList.contains('sidebarview'),false);
  const styles=[...w.document.querySelectorAll('style')].map(s=>s.textContent).join('');
  assert.match(styles, /#infobar-settings-sidebar-table-selection\.sidebarview,#infobar-settings-sidebar-table-selection\.sidebarshow\{width:min/);
  dom.window.close();
});

test('the closed table picker cannot cover the RTL phone header and its close action still returns to KOT', () => {
  const css = fs.readFileSync('frontend/static/style/css/custom.css', 'utf8');
  const rule = css.match(/#infobar-settings-sidebar-table-selection:not\(.sidebarview\)[^}]+}/);
  assert.ok(rule);
  const markup = fs.readFileSync('frontend/modules/sales_write.html', 'utf8');
  const start = markup.indexOf('<div id="infobar-settings-sidebar-table-selection"');
  const end = markup.indexOf('<div class="infobar-settings-sidebar-body"', start);
  const dom = new JSDOM('<html dir="rtl"><style>'+rule[0]+'</style><body>'+markup.slice(start,end)+'</div></body></html>',
    {runScripts:'outside-only',url:'https://test.invalid/#/sales/new'});
  const w = dom.window;
  try {
    w.$ = require('jquery')(w);
    const script = fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
    const handler = script.indexOf('$(".table-selection-close").on');
    w.eval(script.slice(handler,script.indexOf('\n});',handler)+4));
    const close = w.document.querySelector('.table-selection-close');
    const picker = close.closest('.infobar-settings-sidebar');
    assert.equal(w.getComputedStyle(close).visibility,'hidden');
    picker.classList.add('sidebarview');
    assert.equal(w.getComputedStyle(close).visibility,'visible');
    close.click();
    assert.equal(w.location.hash,'#/kot');
    assert.equal(w.getComputedStyle(close).visibility,'hidden');
  } finally { w.close(); }
});
