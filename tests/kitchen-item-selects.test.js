const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function fixture(t, hash) {
  const { window } = new JSDOM(`
    <select class="select2" multiple id="branches"></select>
    <section id="items_new" style="display:none">
      <select class="select2" id="unit"></select>
      <select class="select2" multiple id="variants"></select>
      <select class="select2" multiple id="channels"></select>
    </section>`, { url: 'https://example.invalid/' + hash, runScripts: 'outside-only' });
  t.after(() => window.close());
  const read = file => fs.readFileSync('frontend/static/script/js/' + file, 'utf8');
  window.eval(read('jquery.min.js'));
  window.eval(read('plugins/select2/select2.min.js'));
  const source = read('view.js');
  window.eval(source.slice(source.indexOf('function initialiseDashboardSelects('),
    source.indexOf('function setLocalValue()')) + ';initialiseDashboardSelects()');
  return window.jQuery;
}

test('opening a kitchen ticket leaves item choices native until Purchasing reveals the editor', async t => {
  const $ = fixture(t, '#/kot_v2/abc');
  assert.ok($('#branches').data('select2'));
  assert.ok($('#unit').data('select2'));
  const variants = $('#variants');
  assert.equal(variants.data('select2'), undefined);
  variants.append('<option value="12" selected>Large</option>').trigger('change');
  const channels = $('#channels').select2().data('select2');
  $('#items_new').show();
  await Promise.resolve();
  assert.equal($('#channels').data('select2'), channels);
  assert.equal(variants.select2('data')[0].text, 'Large');
  const first = variants.data('select2');
  $('#items_new').hide().show();
  await Promise.resolve();
  assert.equal(variants.data('select2'), first);
  assert.deepEqual(Array.from(variants.val()), ['12']);
});

test('normal dashboard entry initializes all choices immediately', t => {
  const $ = fixture(t, '#/receivings/new');
  assert.ok($('#variants').data('select2'));
  assert.ok($('#channels').data('select2'));
});
