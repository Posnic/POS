const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('hidden branch updates avoid width reads and preserve visible Select2 search', () => {
  const { window } = new JSDOM(`
    <section class="page_loader" style="display:none">
      <select class="select2 display-current-branch" multiple data-placeholder="Select Branch"></select>
      <select class="select2" multiple data-placeholder="Other"></select>
    </section>`, { runScripts: 'outside-only' });
  try {
    const read = file => fs.readFileSync('frontend/static/script/js/' + file, 'utf8');
    window.eval(read('jquery.min.js'));
    window.eval(read('plugins/select2/select2.min.js'));
    const $ = window.jQuery;
    // Exercise both placeholder and selected states independently of data-attribute parsing.
    $.fn.select2.defaults.set('placeholder', 'Select Branch');
    const source = read('core/PosnicPro.js');
    window.eval(source.slice(source.indexOf('const branchSearchAdapters ='),
      source.indexOf('PosnicPro = {')) + ';window.prepare = prepareBranchSearch');
    $('select').select2();
    const branch = $('select').first();
    const adapter = branch.data('select2').selection;
    branch.each(window.prepare);
    const resize = adapter.resizeSearch;
    branch.each(window.prepare);
    assert.equal(adapter.resizeSearch, resize);
    const search = adapter.$search;
    let reads = 0, writes = 0;
    $.fn.innerWidth = () => { reads++; return 196; };
    const css = search.css;
    search.css = function (...args) {
      if (args[0] === 'width') writes++;
      return css.apply(this, args);
    };
    for (let i = 1; i <= 15; i++) branch.append(new window.Option('Outlet ' + i, String(i)));
    branch.val(['12']).trigger('change');
    assert.equal(search[0].style.width, '0.75em');
    assert.match($('.select2-selection__choice').text(), /Outlet 12/);
    assert.equal(writes, 0);
    assert.equal(reads, 0);
    branch.val([]).trigger('change');
    assert.equal(search[0].style.width, '196px');
    assert.ok(reads > 0);
    $('section').show();
    writes = 0;
    branch.val(['3', '12']).trigger('change');
    assert.ok(writes > 0);
    assert.deepEqual(Array.from(branch.val()), ['3', '12']);
    search.val('out').trigger('input');
    assert.equal(search[0].style.width, '3em');
  } finally {
    window.close();
  }
});
