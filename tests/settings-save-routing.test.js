'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { blockAt } = require('./helpers/source-lookup');
const source = fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/modules/js/settings.js'), 'utf8');

test('a direct kitchen bill skips only the hidden table editor and keeps cash denominations', t => {
    const dom = new JSDOM('<section id="settings" style="display:none"></section>', {
        runScripts: 'outside-only', url: 'http://localhost/#/kot_v2/abc'
    });
    const w = dom.window;
    t.after(() => w.close());
    const calls = [];
    w.PosnicPro = {
        denom: { denomTable: () => calls.push('cash') },
        settings: { loadRestaurantRequirements: () => calls.push('requirements') },
        tableOrders: { tableOrdersTable: () => calls.push('tables') }
    };
    const view = blockAt(source, '    viewSettings: function (');
    const start = view.indexOf('PosnicPro.denom.denomTable();');
    const end = view.indexOf('/* Razorpay', start);
    assert.ok(start > 0 && end > start);
    const load = w.eval('(function(){' + view.slice(start, end) + '})');
    for (const [hash, display, expected] of [
        ['#/kot_v2/abc', 'none', ['cash']],
        ['#/kot_v2/abc', 'block', ['cash', 'requirements', 'tables']],
        ['#/settings/tableorder', 'block', ['cash', 'requirements', 'tables']],
        ['#/sales/new', 'none', ['cash', 'requirements', 'tables']]
    ]) {
        w.document.querySelector('#settings').style.display = display;
        w.location.hash = hash;
        calls.length = 0;
        load();
        assert.deepEqual(calls, expected);
    }
});

test('printer settings and receipt design links open their own nested tabs', t => {
    const dom = new JSDOM(`<div id="settings"><div id="v-pills-general"></div>
        <div id="core_settings_tabs"><a href="#core-tab-print"></a></div>
        <a id="print-printers-tab"></a><a id="print-design-tab"></a></div>`, { runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const w = dom.window;
    const $ = w.$ = require('jquery')(w);
    const opened = [];
    $.fn.tab = function (command) {
        assert.equal(command, 'show');
        opened.push(this.attr('id') || this.attr('href'));
    };
    const entries = [];
    w.PosnicPro = { settings: {
        showDataTablePage(explicit) { entries.push(explicit); },
        restoreCoreTab() { opened.push('remembered'); }
    } };
    const section = source.match(/^    openSection: function[\s\S]*?^    },/m)[0];
    w.eval('Object.assign(PosnicPro.settings, {' + section + '})');
    for (const key of ['printers', 'print', 'general', 'printers']) w.PosnicPro.settings.openSection(key);
    assert.deepEqual(entries, [true, true, false, true]);
    assert.deepEqual(opened, ['#core-tab-print', 'print-printers-tab', '#core-tab-print', 'print-design-tab', 'remembered',
        '#core-tab-print', 'print-printers-tab']);
});

function setup() {
    // Bootstrap leaves the selected inner tab active when its parent page hides.
    const dom = new JSDOM('<div id="v-pills-general" style="display:none"><form id="tax_discount_add"><div id="core-tab-print" class="active"></div></form></div><div id="v-pills-modules" class="active"><input id="module_demo_data_enable" type="checkbox" checked></div>', { runScripts: 'outside-only' });
    const w = dom.window;
    const $ = w.$ = w.jQuery = require('jquery')(w);
    $.fn.select2 = () => [];
    $.fn.valid = () => true;
    const requests = [];
    let receiptSaves = 0;
    w.PosnicPro = { authority: require('./helpers/ui-authority'),
        local: { get: () => 'super_admin' },
        settings: { _moduleToggleIds: ['module_demo_data_enable'], _printDocs: { header: '', footer: '' }, _modulesRemoteBranch: () => null, tableOrderLimitValue: () => 1 },
        receiptDesignerEditor: { save: () => { receiptSaves++; } },
        put: request => requests.push({ url: request.url, data: JSON.parse(request.data) })
    };
    for (const method of ['saveModulesTab', 'updateCommonSetting', 'modulesBranchChanged', 'checkoutChanges', 'checkoutChoices', 'quickSaleChanges', 'receiptPreferenceChanges']) {
        const fn = blockAt(source, '    ' + method + ': function (');
        w.eval('PosnicPro.settings.' + method + ' = ' + fn.slice(fn.indexOf('function')));
    }
    w.eval(blockAt(source, '$("#tax_discount_add").submit(function (event) {') + ');');
    return { dom, w, $, requests, receiptSaves: () => receiptSaves };
}

test('Features save sends the enabled Demo Data switch after visiting Receipt Print', () => {
    const h = setup();
    try {
        h.w.PosnicPro.settings.saveModulesTab();
        assert.equal(h.receiptSaves(), 0);
        assert.equal(h.requests.length, 1);
        assert.equal(h.requests[0].data.module_demo_data_enable, 'true');
        assert.equal(h.requests[0].data.receipt_designs, undefined);
        assert.equal(h.requests[0].data.modules_only, true);
        assert.equal(h.requests[0].data.default_supplier, undefined);
        assert.equal(h.requests[0].data.default_customer, undefined);
        assert.equal(h.requests[0].data.footer_print, undefined);
    } finally { h.dom.window.close(); }
});

test('tax and payment saves are not redirected by a hidden active Receipt Print tab', () => {
    const h = setup();
    try {
        for (const label of ['GST invoicing saved', 'Tax defaults saved', 'Payment settings saved']) {
            h.w.PosnicPro.settings.updateCommonSetting(label);
        }
        assert.equal(h.receiptSaves(), 0);
        assert.equal(h.requests.length, 3);
    } finally { h.dom.window.close(); }
});

test('feature success updates local navigation state; failure preserves unsaved edits', () => {
    const h = setup();
    try {
        const cache = { general_settings: JSON.stringify({ stock_management: true, first_run_done: true }) };
        let complete, failed, refreshes = 0;
        const p = h.w.PosnicPro;
        p.local = { get: key => cache[key], set: (key, value) => { cache[key] = value; } };
        p.alert = () => {};
        p.features = { keepFirstRunFlag: (_data, key = 'first_run_done') => JSON.parse(cache.general_settings)[key] };
        p.i18n = { t: (_key, fallback) => fallback };
        p.applyKotVisibility = () => {};
        p.shiftWidget = { applyEnabled() {} };
        p.settings.applyModuleNav = () => { refreshes++; };
        p.settings.syncDemoDataAfterSave = () => {};
        p.settings._featuresDirty = true;
        p.put = (_request, success, error) => { complete = success; failed = error; };
        p.settings.saveModulesTab();
        failed();
        assert.equal(p.settings._featuresDirty, true);
        assert.equal(refreshes, 0);
        complete({ type: 'success' });
        assert.equal(p.settings._featuresDirty, false);
        const saved = JSON.parse(cache.general_settings);
        assert.equal(saved.module_demo_data_enable, true);
        assert.equal(saved.stock_management, true);
        assert.equal(saved.first_run_done, true);
        assert.equal(refreshes, 1);
        p.settings._modulesRemoteBranch = () => 'other-branch';
        p.settings.saveModulesTab();
        complete({ type: 'success' });
        assert.equal(refreshes, 1, 'another branch must not alter this till navigation');
    } finally { h.dom.window.close(); }
});

test('the Core Settings form still saves the receipt designer when Receipt Print is selected', () => {
    const h = setup();
    try {
        h.$('#v-pills-general').show();
        h.$('#tax_discount_add').triggerHandler('submit');
        assert.equal(h.receiptSaves(), 1);
        assert.equal(h.requests.length, 0);
        h.$('#core-tab-print').removeClass('active');
        h.$('#tax_discount_add').triggerHandler('submit');
        assert.equal(h.requests.length, 1);
    } finally { h.dom.window.close(); }
});

test('the single Core Save includes changed account sharing only after the branch save succeeds', () => {
    const h = setup();
    h.$('#core-tab-print').removeClass('active');
    let next, sharing = 0;
    h.w.PosnicPro.alert = () => {};
    h.w.PosnicPro.i18n = { t: (_key, fallback) => fallback };
    h.w.PosnicPro.settings.updateCommonSetting = (_label, done) => { next = done; };
    h.w.PosnicPro.settings.saveSharing = () => { sharing++; };
    h.w.PosnicPro.settings._sharingLoaded = true;
    h.w.PosnicPro.settings._sharingDirty = true;
    h.$('#tax_discount_add').triggerHandler('submit');
    assert.equal(sharing, 0);
    next();
    assert.equal(sharing, 1);
    h.w.PosnicPro.settings._sharingDirty = false;
    h.$('#tax_discount_add').triggerHandler('submit');
    next();
    assert.equal(sharing, 1, 'unchanged account sharing must not be overwritten');
    h.dom.window.close();
});

test('Features ignores stale outlet responses and disables save until the selected branch loads', () => {
    const h = setup();
    try {
        const p = h.w.PosnicPro, pending = [], errors = [];
        let selected = 'east';
        p.settings._modulesRemoteBranch = () => selected;
        p.settings._moduleToggleIds = ['module_ai_assist_enable','ai_enabled','ask_posnic_enabled'];
        p.settings.refreshModuleCards = () => {};
        p.local.get = () => 'home';
        p.get = (url, ok, fail) => pending.push({url,ok,fail});
        p.alert = (_, message) => errors.push(message);
        p.i18n = {t: (_, fallback) => fallback};
        const panel = h.$('#v-pills-modules');
        panel.append('<button onclick="PosnicPro.settings.saveModulesTab()">Save</button><div class="module-card"></div>');
        for (const key of p.settings._moduleToggleIds) panel.find('.module-card').append('<input type="checkbox" id="'+key+'">');
        const response = (branch_id, value) => ({data:{branch_id,modules:{
            module_ai_assist_enable:value, ai_enabled:value, ask_posnic_enabled:value
        }}});
        p.settings.modulesBranchChanged();
        selected = 'west';
        p.settings.modulesBranchChanged();
        assert.equal(panel.find('button').prop('disabled'),true);
        p.settings.saveModulesTab();
        assert.equal(h.requests.length,0);
        pending[1].ok(response('west',false));
        pending[0].ok(response('east',true));
        assert.equal(panel.find('button').prop('disabled'),false);
        p.settings.saveModulesTab();
        assert.equal(h.requests[0].data.target_branch_id,'west');
        for (const key of p.settings._moduleToggleIds) assert.equal(h.requests[0].data[key],'false');
        selected = 'east';
        p.settings.modulesBranchChanged();
        pending[2].fail();
        p.settings.saveModulesTab();
        assert.equal(h.requests.length,1);
        assert.equal(errors.length,1);
        selected = null;
        p.settings.modulesBranchChanged();
        pending[3].ok(response('home',true));
        p.settings.saveModulesTab();
        assert.equal(h.requests[1].data.target_branch_id,undefined);
        for (const key of p.settings._moduleToggleIds) assert.equal(h.requests[1].data[key],'true');
    } finally { h.dom.window.close(); }
});

test('the labelled AI Assist switch updates both legacy flags and refreshes only this till after Save', () => {
    const h = setup();
    try {
        const { w, $ } = h;
        const p = w.PosnicPro;
        const html = fs.readFileSync(path.join(__dirname, '../frontend/modules/settings_write.html'), 'utf8');
        const doc = new w.DOMParser().parseFromString(html, 'text/html');
        const toggle = doc.getElementById('module_ai_assist_enable');
        assert.equal(doc.getElementById(toggle.getAttribute('aria-labelledby')).textContent.trim(), 'AI Assist');
        const panel = $('#v-pills-modules');
        panel.append(toggle.closest('.module-card'),doc.getElementById('ai_enabled'),doc.getElementById('ask_posnic_enabled'));
        const keys = p.settings._moduleToggleIds = ['module_ai_assist_enable','ai_enabled','ask_posnic_enabled'];
        const updates = [];
        p.local = { get: () => '{}', set() {} };
        p.features = { keepFirstRunFlag: () => true };
        p.items = { _aiAvailable:true };
        p.askposnic = { setEnabled: value => updates.push(value) };
        p.alert = p.applyKotVisibility = p.settings.refreshModuleCards = p.settings.suggestPartner =
            p.settings.applyModuleNav = p.settings.syncDemoDataAfterSave = () => {};
        p.shiftWidget = { applyEnabled() {} };
        const handler = blockAt(source, "$(document).on('change', '#v-pills-modules .module-card-head input.custom-control-input', function () {");
        w.eval(handler + ');');
        let complete;
        p.put = (req,success) => { h.requests.push(JSON.parse(req.data)); complete = success; };
        for (const value of [true,false,true]) {
            const count = updates.length;
            $('#module_ai_assist_enable').prop('checked',value).trigger('change');
            p.settings.saveModulesTab();
            for (const key of keys) assert.equal(h.requests.at(-1)[key],String(value));
            assert.equal(updates.length,count);
            complete({type:'success'});
            assert.equal(p.items._aiAvailable,null);
            assert.equal(updates.at(-1),value);
        }
        p.settings._modulesRemoteBranch = () => 'other';
        $('#module_ai_assist_enable').prop('checked',false).trigger('change');
        p.settings.saveModulesTab();
        complete({type:'success'});
        assert.deepEqual(updates,[true,false,true]);
    } finally { h.dom.window.close(); }
});

test('Core saves leave feature selections to the separate Features form', () => {
    const h = setup();
    try {
        const settings = h.w.PosnicPro.settings;
        settings._featuresDirty = true;
        settings.updateCommonSetting('Core Settings saved');
        const data = h.requests[0].data;
        const ids = source.split('_moduleToggleIds: [')[1].split(']')[0];
        for (const key of h.w.eval('[' + ids + ']')) {
            if (!['staff_tips_enable','staff_roster_enable','pl_include_cashbook'].includes(key))
                assert.equal(Object.hasOwn(data,key), false, key);
        }
        assert.equal(settings._featuresDirty,true);
    } finally { h.dom.window.close(); }
});

test('inventory settings clear previously checked controls on branch change', () => {
    const h = setup();
    try {
        const { $, w } = h;
        $('body').append('<input type="checkbox" id="stock_management"><input type="checkbox" id="stock_log_management">');
        const lines = source.split('\n').filter(line => /^(?:.*)data\.stock_management(?:_log)? === true/.test(line));
        assert.equal(lines.length, 2);
        const load = w.Function('data', lines.join('\n'));
        for (const value of [true, false, 'true', 'false']) {
            load({ stock_management: value, stock_management_log: value });
            for (const id of ['stock_management', 'stock_log_management']) {
                assert.equal($('#' + id).prop('checked'), String(value) === 'true');
            }
        }
    } finally { h.dom.window.close(); }
});

test('tracking changes refresh the current inventory menu after updating its cache', () => {
    const h = setup();
    try {
        const p = h.w.PosnicPro;
        const start = source.indexOf('let generalSettings;', source.indexOf('    updateCommonSetting: function ('));
        const end = source.indexOf("if (response.type !== 'success' || !done)", start);
        assert.ok(start > 0 && end > start);
        const apply = h.w.Function('was','trackInventory','checkoutPolicy','checkoutChanges',source.slice(start, end).trim().slice(0,-1));
        let saved = JSON.stringify({stock_management:false, module_mobile_pos_enable:true});
        const observed = [];
        p.features = { keepFirstRunFlag: () => true };
        p.local.set = (key, value) => { if (key === 'general_settings') saved = value; };
        h.$('body').append('<li id="inventoryCountsModule" style="display:none"></li>');
        p.quickstock = { refresh: () => observed.push(JSON.parse(saved).stock_management) };
        for (const value of [false, true, true, false]) {
            apply({general:saved}, value);
            assert.equal(h.$('#inventoryCountsModule').css('display') !== 'none', value);
        }
        assert.deepEqual(observed, [true,false]);
        assert.equal(JSON.parse(saved).module_mobile_pos_enable,true);
    } finally { h.dom.window.close(); }
});

test('Core saves only changed, editable Quick Sale defaults', () => {
    const h = setup();
    try {
        const name = h.$('<input id="quick_sale_name">').appendTo('#tax_discount_add').val('Service').data('saved', 'Service');
        const method = h.$('<select id="quick_sale_method"><option>Cash</option><option>Card</option></select>')
            .appendTo('#tax_discount_add').data('saved', 'Cash');
        const save = () => {
            h.w.PosnicPro.settings.updateCommonSetting();
            return h.requests.at(-1).data;
        };
        const original = save();
        assert.equal(original.quick_sale_name, undefined);
        assert.equal(original.quick_sale_method, undefined);
        name.val('  Repair  ');
        method.val('Card');
        const changes = save();
        assert.equal(changes.quick_sale_name, 'Repair');
        assert.equal(changes.quick_sale_method, 'Card');
        name.val('   ');
        method.prop('disabled', true);
        const cleared = save();
        assert.equal(cleared.quick_sale_name, '');
        assert.equal(cleared.quick_sale_method, undefined);
    } finally { h.dom.window.close(); }
});

test('each gateway owns its controls, validates independently and saves only its own settings', () => {
    const html = fs.readFileSync(path.join(__dirname, '../frontend/modules/settings_write.html'), 'utf8');
    const dom = new JSDOM(html, { runScripts: 'outside-only' });
    const w = dom.window;
    try {
        const $ = w.$ = w.jQuery = require('jquery')(w);
        w.eval(fs.readFileSync(path.join(__dirname, '../frontend/static/style/plugins/validatejs/validate.min.js'), 'utf8'));
        $('#tax_discount_add').validate();
        const calls = [];
        w.PosnicPro = { settings: {
            paymentKey: () => calls.push('razorpay'),
            phonepePaymentKey: () => calls.push('phonepe')
        } };
        $('#tax_discount_add').on('submit', event => {
            event.preventDefault();
            calls.push('general');
        });
        const start = source.indexOf('$("#phonepe_qr_code_form, #qr_code_form")');
        const end = source.indexOf('$("#payment_gateway").on', start);
        assert.ok(start > 0 && end > start);
        w.eval(source.slice(start, end));
        assert.equal($('#settings_edit_reset + button')[0].form.id, 'tax_discount_add');
        for (const [provider, id] of [['razorpay', 'qr_code_form'], ['phonepe', 'phonepe_qr_code_form']]) {
            const form = w.document.getElementById(id);
            const panel = $('#' + provider + '-line');
            assert.equal(form.parentElement.closest('form'), null);
            assert.ok($(form).data('validator'));
            assert.equal(form.noValidate, false);
            for (const control of panel.find('input, button').get()) assert.equal(control.form, form);
            const inputs = panel.find('input[type=text]');
            assert.equal(inputs.length, 2);
            inputs.val('');
            calls.length = 0;
            const save = panel.find('button[type=submit]')[0];
            save.click();
            inputs.eq(0).val('fixture');
            save.click();
            assert.deepEqual(calls, []);
            inputs.eq(1).val('fixture');
            save.click();
            assert.deepEqual(calls, [provider]);
            inputs.val('');
        }
    } finally { w.close(); }
});
