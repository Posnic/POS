const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function fixture(t, hash, probe = false) {
  const { window } = new JSDOM(`
    <select class="select2" multiple id="branches"></select>
    <aside class="infobar-settings-sidebar">
      <select class="select2" id="region"></select>
      <select class="select2" id="city"></select>
      <select class="select2" id="owned"></select>
    </aside>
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
  if (probe) {
    $('#owned').select2({width:'24em'});
    $.originalPicker = $('#owned').data('select2');
    $.reads = [];
  }
  $.fn.outerWidth = function (...args) {
    if (this.is('#unit')) throw new Error('measured the hidden unit selector');
    if (probe && this.is('#region,#city')) {
      $.reads.push([this[0].id, $('.select2-container').length]);
      return this.is('#region') ? 218.5 : 0;
    }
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

test('ticket entry measures side panel choices together and keeps a mounted adapter', t => {
  const $ = fixture(t, '#/kot_v2/abc', true);
  assert.deepEqual($.reads, [['region',1],['city',1]]);
  assert.equal($('#owned').data('select2'), $.originalPicker);
  assert.equal($('#region').data('select2').$container[0].style.width, '218.5px');
  assert.equal($('#city').data('select2').$container[0].style.width, '100%');
  const region = $('#region');
  for (let i=1; i<=16; i++) region.append($('<option>').val(i).text('Region ' + i));
  region.val('4').trigger('change');
  region.select2('open');
  const search = () => $('.select2-container--open .select2-search__field');
  assert.equal($('.select2-results__option').length, 16);
  search().val('ION 14').trigger('input');
  assert.equal($('.select2-results__option').text(), 'Region 14');
  search().trigger($.Event('keydown', {which:27}));
  assert.equal(region.val(), '4');
  region.select2('open');
  search().trigger($.Event('keydown', {which:73}));
  search().val('ion 1').trigger('input');
  assert.equal($('.select2-results__option').length, 8);
  search().trigger($.Event('keydown', {which:40}));
  search().trigger($.Event('keydown', {which:13}));
  assert.equal(region.val(), '10');
});

test('Escape closes a choice before leaving its containing form', t => {
  const $ = fixture(t, '#/kot_v2/abc');
  const win = $('#region')[0].ownerDocument.defaultView;
  const source = fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
  const start = source.indexOf("$(document).on('keydown.infobarEscape'");
  assert.ok(start > 0);
  win.eval(source.slice(start,source.indexOf('\n});',start)+4));
  let closed = 0;
  const panel = $('.infobar-settings-sidebar').addClass('sidebarshow');
  $('<button class="infobar-settings-close" type="button">').appendTo(panel).on('click',()=>closed++);
  $('#region').append('<option value="first">First</option>').select2('open');
  const escape = el => el.dispatchEvent(new win.KeyboardEvent('keydown',{
    bubbles:true,cancelable:true,key:'Escape',which:27,keyCode:27
  }));
  escape($('.select2-container--open .select2-search__field')[0]);
  assert.equal($('.select2-container--open').length,0);
  for (const extra of [{repeat:true},{isComposing:true}]) {
    panel[0].dispatchEvent(new win.KeyboardEvent('keydown',{bubbles:true,key:'Escape',...extra}));
  }
  const preview = $('<div class="swal2-container"><div class="swal2-show"></div></div>').appendTo(win.document.body);
  escape(preview[0]);
  assert.equal(closed,0);
  preview.find('div').attr('class','swal2-hide');
  escape(panel[0]);
  assert.equal(closed,1);
});
