const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('module menu changes only its own visibility and stops measuring at the first visible entry', t => {
  const html = fs.readFileSync('frontend/layouts/sidebar.html', 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, $ = w.$ = require('jquery')(w);
  const source = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js', 'utf8');
  const start = source.indexOf('    applyModuleSidebar: function () {');
  const end = source.indexOf('\n    },', start);
  const apply = w.eval('(' + source.slice(start, end + 6).replace('applyModuleSidebar:', '') + ')');
  const settings = { module_demo_data_enable: false };
  w.PosnicPro = { local: { get: k => k === 'general_settings' ? JSON.stringify(settings) : null },
    demoSamples: {}, extensions: { refreshMenu() {} } };
  let reads = 0;
  const style = w.getComputedStyle.bind(w);
  w.getComputedStyle = (el, ...args) => {
    if (el.id.startsWith('manage_li_')) reads++;
    return style(el, ...args);
  };
  const row = id => w.document.getElementById('manage_li_' + id);
  const header = w.document.getElementById('manage_modules_header');
  const tax = row('taxmodule');
  tax.style.display = 'flex';
  const target = tax.querySelector('a');
  target.focus();
  apply();
  apply();
  assert.equal(reads, 2);
  assert.equal(w.document.activeElement, target);
  assert.equal(row('ai').style.display, 'none');
  assert.equal(row('billingoutlets').style.display, 'none');
  settings.ask_posnic_enabled = settings.module_billing_outlets_enable = true;
  settings.module_tax_enable = false;
  apply();
  assert.equal(tax.style.display, 'none');
  assert.equal(row('ai').style.display, '');
  assert.equal(row('billingoutlets').style.display, '');
  settings.module_tax_enable = true;
  apply();
  assert.equal(tax.style.display, 'flex');
  // ACL removes links. A feature refresh must not recreate them or leave an empty group.
  $('[id^="manage_li_"]').empty();
  apply();
  assert.equal(header.style.display, 'none');
  assert.equal(tax.querySelector('a'), null);
  const extra = $('<li id="manage_li_extra"><a href="#/extra">Extra</a></li>').insertAfter(header)[0];
  $('<style>#manage_li_extra {display:none}</style>').appendTo('head');
  apply();
  assert.equal(header.style.display, 'none');
  extra.style.display = 'list-item';
  apply();
  assert.equal(header.style.display, '');
});

test('AI Assist menu follows its opt-in, even when other AI features are enabled', () => {
  const dom = new JSDOM('<li id="manage_li_ai"></li><a data-ask-entry></a>', { runScripts: 'outside-only' });
  const w = dom.window;
  w.$ = require('jquery')(w);
  w.PosnicPro = { local: { get() {} }, demoSamples: { load() {} } };
  const source = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js', 'utf8');
  const start = source.indexOf('    applyModuleSidebar: function () {');
  const end = source.indexOf('\n    },', start);
  const apply = w.eval('(' + source.slice(start, end + 6).replace('applyModuleSidebar:', '') + ')');
  for (const enabled of [undefined, false, true, false]) {
    w.PosnicPro.local.get = key => key === 'general_settings' ? JSON.stringify({ ai_enabled: true, ask_posnic_enabled: enabled }) : null;
    apply();
    assert.equal(w.$('#manage_li_ai').css('display') !== 'none', enabled === true);
    assert.equal(w.$('[data-ask-entry]').css('display') !== 'none', enabled === true);
  }
  // The live launcher uses the outlet switch. Scheduled reports keep their
  // separate opt-in. The sidebar must not hide and re-show chat on each pass.
  w.eval(fs.readFileSync('frontend/static/script/js/modules/js/ask_posnic.js', 'utf8'));
  w.$('body').append('<div id="ask_feature_notice"></div>');
  const entry = w.document.querySelector('[data-ask-entry]');
  const observer = new w.MutationObserver(() => {});
  observer.observe(entry, { attributes: true, attributeFilter: ['style'] });
  const read = w.getComputedStyle;
  w.getComputedStyle = function (element, ...args) {
    assert.notEqual(element, entry, 'hidden chat should not force a layout read');
    return read.call(this, element, ...args);
  };
  for (const flag of [true, false, 'false', 0, '0', true]) {
    const enabled = flag === true;
    w.PosnicPro.local.get = key => key === 'general_settings' ? JSON.stringify({
      module_ai_assist_enable: flag, ask_posnic_enabled: !enabled
    }) : null;
    apply();
    assert.equal(entry.style.display !== 'none', enabled);
    assert.equal(w.document.getElementById('ask_feature_notice').style.display === 'none', enabled);
    observer.takeRecords();
    apply();
    assert.equal(observer.takeRecords().length, 0);
  }
  observer.disconnect();
  w.close();
});

test('specialised Core Settings views hide only the duplicate outer footer', () => {
  const html = fs.readFileSync('frontend/modules/settings_write.html', 'utf8');
  const css = fs.readFileSync('frontend/static/style/css/receipt-designer.css', 'utf8');
  const dom = new JSDOM('<style>' + css + '</style>' + html);
  const { document, getComputedStyle } = dom.window;
  const footer = document.querySelector('#settings_edit_reset').parentElement;
  for (const [tab, sub] of [['inventory', 'stock'], ['inventory', 'expiry'], ['inventory', 'mobile'], ['payments', 'gateway'], ['payments', 'modes'], ['payments', 'denom']]) {
    document.querySelectorAll('[id^="core-tab-"], [id^="inv-sub-"], [id^="pay-sub-"]').forEach(node => node.classList.remove('active'));
    document.querySelector('#core-tab-' + tab).classList.add('active');
    document.querySelector('#' + (tab === 'inventory' ? 'inv' : 'pay') + '-sub-' + sub).classList.add('active');
    assert.equal(getComputedStyle(footer).display, 'none', tab + '/' + sub);
  }
  document.querySelector('#pay-sub-denom').classList.remove('active');
  document.querySelector('#pay-sub-general').classList.add('active');
  assert.notEqual(getComputedStyle(footer).display, 'none', 'Split Payment uses the general Save');
  assert.equal(document.querySelectorAll('#pay-sub-general button').length, 0);
  assert.equal(document.querySelectorAll('#tax-sub-general button').length, 1);
  assert.equal(document.querySelector('#sharing_save_btn'), null);
  assert.equal(document.querySelector('#ai_save'), null);
  dom.window.close();
});
