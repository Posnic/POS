const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('branch refresh reuses the user editor search and preserves multiple selections on open', async () => {
  const { window } = new JSDOM('<div id="infobar-settings-sidebar-users"><select id="branchtype" class="select2 load-branch select-current-branches" multiple></select></div>', {runScripts:'outside-only'});
  try {
    const read = file => fs.readFileSync('frontend/static/script/js/' + file, 'utf8');
    window.eval(read('jquery.min.js'));
    window.eval(read('plugins/select2/select2.min.js'));
    const $ = window.jQuery;
    const source = read('core/PosnicPro.js');
    const start = source.indexOf('$(".select-current-branches")');
    const sync = source.slice(start,source.indexOf('    },',start));
    assert.match(sync, /select-current-branches/);
    window.eval(source.slice(source.indexOf('const branchSearchAdapters ='),source.indexOf('PosnicPro = {')) +
      ';window.sync = function(branch_id){' + sync + '}');
    const field = $('#branchtype').select2();
    const initial = field.data('select2');
    const changes = [];
    field.on('change', () => changes.push(field.val()));
    let writes = 0;
    const search = initial.selection.$search;
    const css = search.css;
    search.css = function (...args) {
      if (args[0] === 'width') writes++;
      return css.apply(this, args);
    };
    for (const id of ['2','14']) {
      field.empty();
      for(let i=1;i<=15;i++) field.append(new window.Option('Outlet '+i,String(i)));
      window.sync(id);
      await new Promise(resolve=>window.setTimeout(resolve,0));
      assert.ok(field.data('select2')===initial);
      assert.match($('.select2-selection__choice').text(),new RegExp('Outlet '+id+'$'));
    }
    assert.deepEqual(changes.map(values=>Array.from(values)),[['2'],['14']]);
    assert.equal(writes,0);
    $('#infobar-settings-sidebar-users').addClass('sidebarshow');
    field.val(['3','14']).trigger('change');
    field.select2('open');
    assert.equal($('.select2-results__option').length,15);
    search.val('LeT 12').trigger('input');
    assert.ok(writes>0);
    assert.equal($('.select2-results__option').text(),'Outlet 12');
    assert.deepEqual(Array.from(field.val()),['3','14']);
    search.trigger($.Event('keydown', {which:13}));
    assert.deepEqual(Array.from(field.val()),['3','12','14']);
    field.select2('open');
    search.val('outlet 1').trigger('input');
    search.trigger($.Event('keydown', {which:40}));
    search.trigger($.Event('keydown', {which:27}));
    assert.equal(initial.isOpen(),false);
    assert.deepEqual(Array.from(field.val()),['3','12','14']);
    field.select2('destroy');
    window.sync('7');
    assert.ok(field.data('select2'));
    assert.deepEqual(Array.from(field.val()),['7']);
  } finally { window.close(); }
});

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
