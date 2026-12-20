const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const read = file => fs.readFileSync('frontend/static/' + file, 'utf8');

function setup(t) {
    const dom = new JSDOM(`<input id="time-format" class="commonDate" readonly>
        <input id="receiving_add_date" class="commonDate"><input id="expenses_date" class="commonDate">
        <div class="datepicker" id="other"></div><div><input class="field" id="keep"></div>`,
        {runScripts:'outside-only'});
    t.after(() => dom.window.close());
    const w = dom.window;
    const $ = require('jquery')(w);
    w.$ = w.jQuery = $;
    for (const file of ['script/js/moment.js','script/js/moment-timezone-with-data.min.js',
        'style/plugins/datepicker/datepicker.min.js','style/plugins/datepicker/i18n/datepicker.en.js']) w.eval(read(file));
    let now = Date.parse('2026-12-31T18:29:00Z');
    w.moment.now = () => now;
    const core = read('script/js/core/PosnicPro.js');
    const block = core.slice(core.indexOf('    commonDate: function'),core.indexOf('    convertDate: function'));
    w.eval('window.PosnicPro = {' + block + '};');
    const app = w.PosnicPro;
    app.timeZone = () => 'Asia/Kolkata';
    app.i18n = {t: (_, fallback) => fallback};
    app.local = {get: () => 'true'};
    app.sales = {};
    const sales = read('script/js/modules/js/sales.js');
    w.eval(sales.slice(sales.indexOf('PosnicPro.sales.applySaleDateLock ='),sales.indexOf('PosnicPro.sales.customerGstStates =')));
    return {app, $, w, tick(){now += 60000; app.commonDate();}};
}

test('minute ticks update automatic dates in shop time without creating calendars or deleting unrelated inputs', t => {
    const {app, $, tick} = setup(t);
    app.commonDate();
    assert.equal($('#keep').length, 1);
    assert.equal($('.datepicker').length, 1);
    assert.equal($('#time-format').val(), '2026/12/31 11:59 PM');
    $('#receiving_add_date').val('2026/12/20 03:30 PM').trigger('input');
    tick();
    assert.equal($('#time-format').val(), '2027/01/01 12:00 AM');
    assert.equal($('#receiving_add_date').val(), '2026/12/20 03:30 PM');
});

test('opening an existing expense does not change the sale or receiving dates', t => {
    const {app, $, tick} = setup(t);
    app.commonDate();
    app.commonEditDate('2026-11-03T12:30:00', '#expenses_date');
    tick();
    assert.equal($('#expenses_date').val(), '2026/11/03 12:30 PM');
    assert.equal($('#time-format').val(), '2027/01/01 12:00 AM');
    assert.equal($('#receiving_add_date').val(), '2027/01/01 12:00 AM');
});

test('an explicit sale date survives the clock and reopening until a fresh sale', t => {
    const {app, $, w, tick} = setup(t);
    const sale = $('#time-format');
    app.commonDate();
    sale.trigger('focus');
    const picker = sale.data('datepicker');
    picker.selectDate(new w.Date(2026, 11, 10, 13, 15));
    const chosen = sale.val();
    assert.match(chosen, /^2026\/12\/10 /);
    picker.hide();
    tick();
    sale.trigger('focus');
    assert.equal(sale.val(), chosen);
    assert.equal(sale.data('datepicker'), picker);
    assert.equal(picker.$datepicker.find('[data-date-close]').length, 1);
    assert.ok(picker.$datepicker.is('[data-document-calendar]'));
    assert.equal($('#other').children().length, 0);
    picker.$datepicker.find('[data-date-close]').trigger('click');
    assert.equal(picker.visible, false);
    app.commonDate('#time-format');
    assert.equal(sale.val(), '2027/01/01 12:00 AM');
});

test('locked sale dates keep ticking without a picker and unlocking restores the control', t => {
    const {app, $, tick} = setup(t);
    const sale = $('#time-format');
    app.local.get = () => 'false';
    app.commonDate('#time-format');
    app.sales.applySaleDateLock();
    tick();
    sale.trigger('focus').trigger('click');
    assert.equal(sale.val(), '2027/01/01 12:00 AM');
    assert.ok(!sale.data('datepicker'));
    app.local.get = () => 'true';
    app.commonDate('#time-format');
    app.sales.applySaleDateLock();
    sale.trigger('click');
    assert.ok(sale.data('datepicker').visible);
    assert.notEqual(sale.css('pointer-events'), 'none');
});

test('the active clock pauses during calendar interaction and resumes after cancelling', t => {
    const {app, $, tick} = setup(t);
    const sale = $('#time-format');
    app.commonDate();
    sale.trigger('focus');
    const picker = sale.data('datepicker');
    tick();
    assert.equal(sale.val(), '2026/12/31 11:59 PM');
    picker.hide();
    app.commonDate();
    assert.equal(sale.val(), '2027/01/01 12:00 AM');
    sale.trigger('focus');
    assert.equal(picker.opts.maxDate.getFullYear(), 2027);
    assert.equal(picker.opts.maxDate.getMonth(), 0);
    assert.equal(picker.opts.maxDate.getDate(), 1);
});

test('opening receiving in edit mode updates its own picker and leaves a manual expense date alone', t => {
    const {app, $, tick} = setup(t);
    const purchase = $('#receiving_add_date');
    app.commonDate();
    $('#expenses_date').val('2026/11/22 09:45 AM').trigger('input');
    purchase.trigger('focus');
    const picker = purchase.data('datepicker');
    picker.hide();
    app.commonEditDate('2026-10-03T11:30:00', '#receiving_add_date');
    purchase.trigger('focus');
    assert.equal(purchase.val(), '2026/10/03 11:30 AM');
    assert.equal(picker.selectedDates[0].getMonth(), 9);
    assert.equal(picker.opts.autoClose, true);
    picker.hide();
    purchase.removeClass('commonEditDate').addClass('commonDate');
    app.commonDate('#receiving_add_date');
    tick();
    assert.equal(purchase.val(), '2027/01/01 12:00 AM');
    assert.equal($('#expenses_date').val(), '2026/11/22 09:45 AM');
});
