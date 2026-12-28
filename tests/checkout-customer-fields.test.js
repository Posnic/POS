const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const jquery = require('jquery');
const { validate } = require('../api/src/helpers/sales-search-fields');
const read = file => fs.readFileSync('frontend/' + file, 'utf8');

test('checkout field choices match server validation, including name-only checkout', () => {
    const dom = new JSDOM(read('modules/settings_write.html'));
    const fields = [...dom.window.document.querySelectorAll('[data-checkout-field]')];
    assert.equal(fields.length, 5);
    const check = value => validate('sales_customer_fields', value);
    for (const el of fields) {
        assert.deepEqual([...el.options].map(o => o.value), ['optional', 'hidden', 'required']);
        for (const key of [el.dataset.checkoutField, el.dataset.checkoutField + ':required'])
            assert.deepEqual(check([key]), [key]);
    }
    assert.deepEqual(check([]), []);
    assert.equal(check(null), null);
    for (const bad of [['email', 'email:required'], ['unknown'], [null], 'phone'])
        assert.throws(() => check(bad));
    dom.window.close();
});

test('sale opens full form, requires DOB, excludes hidden details and restores normal form', () => {
    const dom = new JSDOM(read('modules/sales_write.html') + read('modals/customer.html'),
        { runScripts: 'outside-only', url: 'https://example.test/#/sales/customers/new' });
    const w = dom.window, $ = w.$ = jquery(w);
    w.eval(read('static/script/js/moment.js'));
    w.jQuery = $;
    w.eval(read('static/style/plugins/datepicker/datepicker.js'));
    w.eval(read('static/style/plugins/datepicker/i18n/datepicker.en.js'));
    const calls = [];
    w.PosnicPro = {
        checkoutCustomerFields: () => ['phone', 'date_of_birth:required'],
        showAddModal() {},
        getFormData: form => Object.fromEntries(new w.FormData(form[0])),
        request: params => calls.push(JSON.parse(params.data))
    };
    $.fn.select2 = () => [];
    const src = read('static/script/js/modules/js/customers.js');
    w.eval('PosnicPro.customers = {' + src.slice(src.indexOf('    saleFields: function'), src.indexOf('    viewCustomer: function')) + '};');
    w.PosnicPro.i18n = { t: (_, fallback) => fallback };
    w.eval(read('static/script/js/core/record-workspace.js'));
    w.PosnicPro.recordWorkspace.init();
    assert.equal($('#customer_date_of_birth').closest('.record-grid')[0], $('#customer_name').closest('.record-grid')[0]);
    const c = w.PosnicPro.customers;
    c.addCustomerButton = () => {};
    c.setPhone = v => $('#customer_phone').val(v);
    $('#customer_kra_field').prop('hidden', true);
    $('#sales_new_customer_id').val('walk-in-id');
    $('#sales_new_customer_name').val('Walk-in Customer');
    c.triggerModules();
    assert.equal($('#customer_add_form > details.checkout-more').length, 1);
    assert.equal($('#customer_address').closest('.checkout-more').prop('open'), false);
    assert.equal($('#customer_date_of_birth, #customer_phone, #customerSubmitForm').closest('.checkout-more').length, 0);
    assert.equal($('#customer_name').val(), '');
    assert.equal($('#customer_phone').val(), '');
    $('#sales_new_customer_id').val('');
    $('#sales_new_customer_name').val('Walk-In-Customer');
    c.triggerModules();
    assert.equal($('#customer_name').val(), '');
    $('#sales_new_customer_name').val('+1 555 0100');
    c.triggerModules();
    assert.equal($('#customer_name').val(), '');
    assert.equal($('#customer_phone').val(), '+1 555 0100');
    $('#sales_new_customer_name').val('Ana Silva');
    $('#sales_new_customer_email').val('old@example.test');
    c.triggerModules();
    assert.equal($('#customer_name').val(), 'Ana Silva');
    assert.equal($('#customer_email').closest('.form-group').prop('hidden'), true);
    assert.equal($('#customer_date_of_birth').prop('required'), true);
    assert.equal(c.customer(), false);
    assert.equal(calls.length, 0);
    const dob = $('#customer_date_of_birth');
    assert.equal(dob.attr('placeholder'), 'DD/MM/YYYY');
    dob.val('29/02/2023');
    assert.equal(c.customer(), false);
    assert.equal(calls.length, 0);
    dob.val('18/11/1995').trigger('input');
    c.customer();
    assert.equal(calls[0].date_of_birth, '1995-11-18');
    assert.equal('email' in calls[0], false);
    w.PosnicPro.checkoutCustomerFields = () => ['address:required', 'city'];
    c.saleFields(true);
    assert.equal($('#customer_address').closest('.checkout-more').prop('open'), true);
    assert.equal($('.checkout-more').length, 1);
    c.saleFields(false);
    assert.equal($('.checkout-more').length, 0);
    assert.equal($('#customer_add_form #customer_address').length, 1);
    assert.equal($('#customer_email').prop('disabled'), false);
    assert.equal($('#customer_date_of_birth').prop('required'), false);
    w.location.hash = '#/customers';
    for (const [format, shown] of [
        ['dd/mm/yyyy', '04/03/2000'], ['yyyy/mm/dd', '2000/03/04'],
        ['mm/dd/yyyy', '03/04/2000'], ['D mm/dd', 'Sat 03/04/2000'],
        ['MM dd yyyy', 'March 04 2000'], ['d MM yy', '4 March 2000'],
        ['D d MM yy', 'Sat 4 March 2000']
    ]) {
        w.PosnicPro.local = {get: key => key === 'dateformatset' ? format : ''};
        c.saleFields(false);
        c.displayBirthday('2000-03-04');
        assert.equal(dob.val(), shown);
        c.customer();
        assert.equal(calls.at(-1).date_of_birth, '2000-03-04');
        assert.equal(dob.data('datepicker').selectedDates[0].getDate(), 4);
        c.displayBirthday('');
        assert.equal(dob.data('datepicker').selectedDates.length, 0);
        assert.equal(dob.val(), '');
        dob.data('datepicker').selectDate(new w.Date(2000, 2, 4));
        assert.equal(dob.val(), shown);
    }
    w.PosnicPro.local = {get: () => 'dd/mm/yyyy'};
    c.saleFields(false);
    dob.val('29/02/2000');
    c.customer();
    assert.equal(calls.at(-1).date_of_birth, '2000-02-29');
    dob.val('');
    c.customer();
    assert.equal(calls.at(-1).date_of_birth, '');
    dom.window.close();
});

test('New customer is visible directly on New Sale and opens the full form with the basket in place', () => {
    const dom = new JSDOM(read('modules/sales_write.html'), {runScripts:'outside-only', url:'https://example.test/#/sales/new'});
    const w = dom.window, $ = w.$ = jquery(w);
    const routes = [];
    w.hasher = { setHash: value => routes.push(value) };
    w.PosnicPro = { sales:{setCustomerPopup() {}}, userACL:{sales:{write:true},customer:{write:true}}, i18n:{t:(_,v)=>v} };
    const src = read('static/script/js/modules/js/sales.js');
    w.eval(src.slice(src.indexOf('PosnicPro.sales.updateCustomerChip = function'),src.indexOf('// Super-admin "lock sale date"')));
    const click = src.indexOf("$(document).on('click', '#sales_customer_add_new");
    w.eval(src.slice(click,src.indexOf("$('#sales_new_customer_name').on('focus input'",click)));
    const button = $('#sale-header-actions #sale_new_customer');
    w.PosnicPro.sales.updateCustomerChip();
    assert.equal(button.prop('hidden'), false);
    button.trigger('click');
    assert.deepEqual(routes,['sales/customers/new']);
    w.PosnicPro.userACL.customer.write=false;
    w.PosnicPro.sales.updateCustomerChip();
    assert.equal(button.prop('hidden'),true);
    dom.window.close();
});

test('checkout form review preserves name-only choices and rejects stale or incomplete fields', () => {
    const {checkoutCustomerFields, matchesCheckoutForm}=require('../api/src/helpers/sales-search-fields');
    assert.deepEqual(checkoutCustomerFields({}),['phone','email','address']);
    assert.deepEqual(checkoutCustomerFields({sales_customer_fields:[]}),[]);
    assert.equal(matchesCheckoutForm([],[],{name:'Sample'}),true);
    assert.equal(matchesCheckoutForm([],[],{name:'Sample',city:'Kyoto'}),false);
    const fields=checkoutCustomerFields({sales_customer_fields:['email','city:required']});
    assert.equal(matchesCheckoutForm(fields,['city:required','email'],{city:'Kyoto'}),true);
    for(const invalid of [undefined,null,'Kyoto',{},[],['email','city'],['email','email']]){
        assert.equal(matchesCheckoutForm(fields,invalid,{city:'Kyoto'}),false);
    }
    for(const city of [undefined,null,0,[],{},'', '   ']){
        assert.equal(matchesCheckoutForm(fields,fields,{city}),false);
    }
});

test('Classic protects checkout controls across branch and permission changes', () => {
    const dom = new JSDOM(read('modules/settings_write.html'), { runScripts: 'outside-only' });
    const w = dom.window, $ = w.$ = jquery(w);
    const src = read('static/script/js/modules/js/settings.js');
    const methods = src.slice(src.indexOf('    checkoutChoices:'), src.indexOf('    viewSettings: function (id)'));
    const settings = w.eval('({' + methods + '})');
    const changes = () => settings.checkoutChanges($('#checkout_customer_settings').data('checkoutPolicy'));
    assert.equal(changes(), undefined);
    for (const access of [true, false, undefined, true]) {
        settings.loadCheckoutFields(['city:required'], access);
        assert.equal($('#sale_ask_phone').prop('disabled'), !access);
        assert.equal(changes(), undefined);
        $('#sale_ask_phone').val('required');
        if (access) assert.deepEqual(Array.from(changes()), ['phone:required', 'city:required']);
        else assert.equal(changes(), undefined);
    }
    settings.loadCheckoutFields(['phone'], true);
    $('#sale_ask_phone').val('hidden');
    assert.deepEqual(Array.from(changes()), []);
    const sms = $('#sales_sms').prop('checked', true);
    assert.equal(sms.length, 1);
    assert.deepEqual(Object.keys(settings.receiptPreferenceChanges()), []);
    sms.data('receiptPreference', false).prop('disabled', true);
    assert.deepEqual(Object.keys(settings.receiptPreferenceChanges()), []);
    sms.prop('disabled', false);
    assert.deepEqual({ ...settings.receiptPreferenceChanges() }, { sales_sms: 'true' });
    sms.prop('checked', false);
    assert.deepEqual(Object.keys(settings.receiptPreferenceChanges()), []);
    dom.window.close();
});

test('customer state excludes missing defaults but keeps saved regions and ignores late replies', t => {
    const {window:w}=new JSDOM('<select id="customer_state"></select>', {runScripts:'outside-only'});
    t.after(()=>w.close());
    w.$=jquery(w);
    const replies=[];
    const defaults={};
    w.PosnicPro={customers:{},local:{get:key=>defaults[key]},get:(_,done)=>replies.push(done)};
    const src=read('static/script/js/modules/js/customers.js');
    const start=src.indexOf('loadSelectCustomerState: function');
    const load=w.eval('({'+src.slice(start,src.indexOf('validForm: function',start))+'}).loadSelectCustomerState');
    const state=w.document.querySelector('select');
    const reply=()=>replies.pop()({data:{stateJsonArray:['Québec','Ontario']}});
    for(const missing of [null,undefined,'null',' undefined ', '  ']){
        defaults.state_setting=missing;
        defaults.edit_customer_state=missing;
        for(const mode of ['add','clear','edit']){
            load(1,mode);
            reply();
            assert.equal(state.value,'');
            assert.equal(state.options.length,3);
        }
    }
    defaults.state_setting='  QUÉBEC ';
    load(1,'clear');
    reply();
    assert.equal(state.value,'Québec');
    load(1,'add');
    defaults.edit_customer_state='தமிழ்நாடு';
    load(2,'edit');
    reply();
    reply();
    assert.equal(state.value,'தமிழ்நாடு');
    load(3,'oneChange');
    reply();
    assert.equal(state.value,'');
});

test('closing the checkout customer editor keeps the sale without dispatching another sale',()=>{
    const dom=new JSDOM('<section id="sales_new"><input id="sales_new_item_name"></section>'+
        '<div id="infobar-settings-sidebar-customer" class="sidebarshow"><button data-id="customer" class="infobar-settings-close"></button></div>',
        {runScripts:'outside-only'});
    const w=dom.window, $=w.$=jquery(w);
    const events=[];
    w.currentHash='sales/customers/new';
    w.hasher={changed:{active:true},replaceHash(hash){events.push([hash,this.changed.active]);}};
    w.PosnicPro={customers:{saleFields(value){events.push(['fields',value]);}},sales:{updateCustomerChip(){events.push('chip');}}};
    Object.defineProperty($('#sales_new')[0],'offsetWidth',{value:550});
    const src=read('static/script/js/core/PosnicPro.js');
    const start=src.indexOf('$(".infobar-settings-close").on("click"');
    const end=src.indexOf('$(".infobar-denom-close")',start);
    assert.ok(start>0 && end>start);
    w.eval(src.slice(start,end));
    $('.infobar-settings-close').trigger('click');
    assert.deepEqual(events,[['sales/new',false],['fields',false],'chip']);
    assert.equal(w.currentHash,'sales/new');
    assert.equal(w.hasher.changed.active,true);
    assert.equal(w.document.activeElement.id,'sales_new_item_name');
    assert.equal($('.sidebarshow').length,0);
    dom.window.close();
});
