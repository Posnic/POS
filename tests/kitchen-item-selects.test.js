const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function fixture(t, hash) {
  const { window } = new JSDOM(`
    <select class="select2" multiple id="branches"></select>
    <section class="page_loader" id="items_new" style="display:none">
      <select class="select2" style="width: 65%" id="custom"></select>
      <select class="select2" data-width="22em" id="explicit"></select>
      <select class="select2" id="unit"></select>
      <select class="select2" multiple id="variants"></select>
      <select class="select2" multiple id="channels"></select>
    </section>`, { url: 'https://example.invalid/' + hash, runScripts: 'outside-only' });
  t.after(() => window.close());
  const read = file => fs.readFileSync('frontend/static/script/js/' + file, 'utf8');
  window.eval(read('jquery.min.js'));
  window.eval(read('plugins/select2/select2.min.js'));
  const $ = window.jQuery;
  const measure = $.fn.outerWidth;
  $.fn.outerWidth = function (...args) {
    if (this.is('#unit')) throw new Error('measured the hidden unit selector');
    return measure.apply(this, args);
  };
  const source = read('view.js');
  if (!hash.startsWith('#/kot_v2/')) $.fn.outerWidth = measure;
  window.eval(source.slice(source.indexOf('function initialiseDashboardSelects('),
    source.indexOf('function setLocalValue()')) + ';initialiseDashboardSelects()');
  $.fn.outerWidth = measure;
  return window.jQuery;
}

test('opening a kitchen ticket leaves item choices native until Purchasing reveals the editor', async t => {
  const $ = fixture(t, '#/kot_v2/abc');
  assert.ok($('#branches').data('select2'));
  const width = selector => $(selector).data('select2').$container[0].style.width;
  assert.equal(width('#unit'), '100%');
  assert.equal(width('#custom'), '65%');
  // The bundled Select2 uses its default resolver for data-width. Preserve
  // that path even when a plugin or a future version handles the attribute.
  assert.equal($('#explicit').data('select2').options.get('width'), 'resolve');
  const variants = $('#variants');
  assert.equal(variants.data('select2'), undefined);
  variants.append('<option value="12" selected>Large</option>').trigger('change');
  const channels = $('#channels').select2().data('select2');
  $('#items_new').show();
  await Promise.resolve();
  assert.equal($('#channels').data('select2'), channels);
  assert.equal(width('#unit'), '100%');
  const unit = $('#unit');
  for (let i = 1; i <= 15; i++) unit.append($('<option>').val(i).text('Unit ' + i));
  unit.select2('open');
  const search = $('.select2-container--open .select2-search__field');
  search.val('nit 12').trigger('input');
  assert.equal($('.select2-results__option').text(), 'Unit 12');
  search.trigger($.Event('keydown', { which: 13 }));
  assert.equal(unit.val(), '12');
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
