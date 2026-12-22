const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const settings = read('frontend/static/script/js/modules/js/settings.js');
const branches = read('frontend/static/script/js/modules/js/branches.js');
function method(w, source, name, next) {
  return w.eval('({' + source.slice(source.indexOf(name + ': function'), source.indexOf(next + ': function', source.indexOf(name + ': function'))) + '})')[name];
}
const emailSource = read('frontend/static/script/js/core/PosnicPro.js');
const emailStart = emailSource.indexOf('validateEmail: function');
const emailEnd = emailSource.indexOf('\n    },', emailStart);
const validateEmail = require('node:vm').runInNewContext('({' + emailSource.slice(emailStart, emailEnd) + '\n}}).validateEmail');
function fixture() {
  const dom = new JSDOM(read('frontend/modules/branchEdit.html'), { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(read('frontend/static/script/js/jquery.min.js'));
  w.eval(read('frontend/static/script/js/jquery.validate.min.js'));
  w.eval(read('frontend/static/script/js/validpassword-showhidepassword.js'));
  const $ = w.jQuery;
  $.fn.select2 = function(action) {
    if (action === 'data') return Array.from(this[0].selectedOptions).map(element => ({ element }));
    return this;
  };
  const calls = [];
  w.PosnicPro = { authority: require('./helpers/ui-authority'), validateEmail,
    i18n: { t: (key, text) => text }, local: { get: () => 'session-branch' },
    settings: { _refLoaded: {}, _refPending: {}, store_telephone: {
      setNumber: value => $('#store_telephone').val(value),
      getNumber: () => '+919008427482', isValidNumber: () => true, setCountry: () => {}
    }, applyTaxProfile: () => {} }, branches: {}, branchSignature: { mount: () => {} },
    getFormData: form => Object.fromEntries(form.serializeArray().map(x => [x.name, x.value])),
    put: params => calls.push(params), timeZone: () => 'Asia/Calcutta'
  };
  w.PosnicPro.settings.generalSetting = method(w, settings, 'generalSetting', 'emailPhpStoreSettings');
  w.eval(settings.slice(settings.indexOf('$("#setting_add").validate({'), settings.indexOf('$("#setting_image_add").submit')));
  // Avoid jQuery visibility-based focus in the layout-free DOM; validation still runs fully.
  $('#setting_add').validate().settings.focusInvalid = false;
  w.eval(read('frontend/static/script/js/core/record-workspace.js'));
  w.PosnicPro.recordWorkspace.init();
  const values = { store_name: 'Shop', store_email: 'shop+123@example.technology', store_telephone: '9008427482', store_address: 'Shop address', printing_address: 'Receipt address', edit_branch_target: 'edited-branch' };
  for (const [id, value] of Object.entries(values)) $('#' + id).val(value);
  for (const [id, value] of Object.entries({ setting_country: 'India', setting_state: 'Tamil Nadu', currency_setting: 'Indian Rupee', currency_type: 'INR', time_zone: 'Asia/Calcutta' })) {
    const option = new w.Option(value, value, true, true);
    option.setAttribute('data-setting-id', '101'); option.setAttribute('data-timezone-name', value);
    $('#' + id).append(option);
  }
  return { dom, w, $, calls };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
test('branch Save accepts plus-address email, sends the target and phone, and restores tabs', async () => {
  const { dom, $, calls } = fixture();
  $('#number_format').val('international');
  assert.equal($('#number_format').closest('.record-form-panel').attr('id'), 'setting_add-section-1');
  $('#setting_add button[type=submit]')[0].click();
  await tick();
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].data);
  assert.equal(payload.store_email, 'shop+123@example.technology');
  assert.equal(payload.store_telephone, '+919008427482');
  assert.equal(payload.number_format, 'international');
  assert.equal(payload.target_branch_id, 'edited-branch');
  assert.equal(payload.setting_state, 'Tamil Nadu');
  assert.equal($('.record-form-panel').filter((i, node) => !node.hidden).length, 1);
  dom.window.close();
});
for (const [field, tab] of [['printing_address', 2], ['currency_setting', 1], ['setting_state', 0]]) {
  test('missing ' + field + ' blocks Save with an inline error in the right tab', async () => {
    const { dom, $, calls } = fixture();
    $('#' + field).val('');
    $('#setting_add button[type=submit]')[0].click();
    await tick();
    assert.equal(calls.length, 0);
    assert.ok($('label.error[for="' + field + '"]').text());
    assert.equal($('#setting_add-section-' + tab)[0].hidden, false);
    assert.equal($('.record-form-panel').filter((i, node) => !node.hidden).length, 1);
    if (field === 'printing_address') assert.equal($('#printing_address').closest('details')[0].open, true);
    dom.window.close();
  });
}
test('slow reference lists complete before branch hydration; earlier branch responses cannot overwrite it', () => {
  const { dom, w, $ } = fixture();
  const pending = [];
  w.PosnicPro.get = (params, done) => pending.push({ params, done });
  const s = w.PosnicPro.settings;
  s.loadSelectSettingCountry = method(w, settings, 'loadSelectSettingCountry', 'loadSelectSettingState');
  s.loadSelectSettingCurrency = method(w, settings, 'loadSelectSettingCurrency', 'timeZone');
  s.timeZone = method(w, settings, 'timeZone', 'paymentKey');
  s.loadSelectSettingState = method(w, settings, 'loadSelectSettingState', 'loadSelectSettingCurrency');
  const b = w.PosnicPro.branches;
  b.loadFullEdit = method(w, branches, 'loadFullEdit', 'beAddRegisterRow');
  b.beAddRegisterRow = () => {};
  b.loadFullEdit('first'); b.loadFullEdit('second');
  assert.equal(pending.length, 3);
  assert.equal($('#setting_add button[type=submit]').prop('disabled'), true);
  pending.shift().done({ data: { countries: [{ value: 'India', id: '101' }] } });
  pending.shift().done({ data: { currency: [{ value: 'Indian Rupee', id: '1', text: 'INR', symbol: 'Rs' }] } });
  pending.shift().done({ data: [{ text: 'Asia/Kolkata', value: 'Asia/Calcutta (GMT+05:30)' }] });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].params.data.id, 'second');
  const data = { branch_name: 'Saved shop', store_email: 'shop+123@example.com', store_telephone: '+919008427482', country: 'India', country_id: '101', state: 'Tamil Nadu', currency_text: 'Indian Rupee', currency_value: [{currency_text: 'INR',currency_sign: 'Rs'}], currency_type: 'INR', time_zone: 'Asia/Calcutta', client_dateformat: 'dd/mm/yyyy' };
  pending.shift().done({ type: 'success', data });
  assert.equal($('#setting_state').val(), 'Tamil Nadu');
  assert.equal($('#store_telephone').val(), data.store_telephone);
  pending.shift().done({ data: { stateJsonArray: ['Tamil Nadu', 'Other'], countrySortName: 'in' } });
  assert.equal($('#setting_state').val(), 'Tamil Nadu');
  assert.equal($('#currency_setting').val(), 'Indian Rupee');
  assert.equal($('#time_zone').val(), 'Asia/Calcutta');
  assert.equal($('#time_zone :selected').attr('data-timezone-name'), 'Asia/Calcutta');
  assert.equal($('#setting_add button[type=submit]').prop('disabled'), false);
  b.loadFullEdit('old'); const old = pending.shift(); b.loadFullEdit('new');
  pending.shift().done({ type: 'success', data: {...data, branch_name: 'Newest', time_zone: 'Asia/Kolkata'} });
  old.done({ type: 'success', data });
  assert.equal($('#store_name').val(), 'Newest');
  assert.equal($('#time_zone').val(), 'Asia/Kolkata');
  assert.equal($('#time_zone option').length, 1);
  dom.window.close();
});

test('hidden shop phone waits for use and preserves numbers across refresh and focus', () => {
  const { dom, w, $ } = fixture();
  try {
    w.eval(read('frontend/static/script/js/utils.js'));
    w.eval(read('frontend/static/script/js/intlTelInput.min.js'));
    const core = read('frontend/static/script/js/core/PosnicPro.js');
    w.eval(core.slice(core.indexOf('PosnicPro.lazyPhoneInput ='), core.indexOf('// Outlet windows own')));
    let observe, disconnected = 0;
    w.IntersectionObserver = class {
      constructor(cb) { observe = cb; }
      observe(el) { assert.equal(el.id, 'store_telephone'); }
      disconnect() { disconnected++; }
    };
    const s = w.PosnicPro.settings;
    const field = $('#store_telephone')[0];
    const defaults = w.PosnicPro.lazyPhoneInput('#store_telephone', s, 'store_telephone',
      {initialCountry:'in',separateDialCode:true});
    defaults.setNumber('+919008427482');
    defaults.setNumber('+447400123456');
    defaults.setCountry('in');
    observe([{intersectionRatio:0}]);
    assert.equal(w.document.querySelectorAll('.iti').length, 0);
    field.focus();
    assert.equal(disconnected, 1);
    const phone = s.store_telephone;
    assert.equal(phone.getNumber(), '+447400123456');
    assert.equal(phone.getSelectedCountryData().iso2, 'gb');
    observe([{intersectionRatio:1}]);
    defaults.setCountry('in');
    defaults.setNumber('9008427482');
    assert.equal(phone.getNumber(), '+919008427482');
    assert.equal(w.document.querySelectorAll('.iti').length, 1);
    assert.equal(s.store_telephone, phone);
  } finally { dom.window.close(); }
});

test('an address refresh cannot rewrite a saved or newly selected calling code on Save', async () => {
  const { dom, w, $, calls } = fixture();
  try {
    w.eval(read('frontend/static/script/js/utils.js'));
    w.eval(read('frontend/static/script/js/intlTelInput.min.js'));
    const s = w.PosnicPro.settings;
    const phone = s.store_telephone = w.intlTelInput($('#store_telephone')[0], {initialCountry:'in',separateDialCode:true});
    phone.setNumber('+447400123456');
    let reply;
    w.PosnicPro.get = (params, done) => { reply = done; };
    s.loadSelectSettingState = method(w, settings, 'loadSelectSettingState', 'loadSelectSettingCurrency');
    const data = { stateJsonArray:['Tamil Nadu'], countrySortName:'in' };
    s.loadSelectSettingState('101','Tamil Nadu','+447400123456');
    reply({ data });
    assert.equal(phone.getNumber(), '+447400123456');
    $('#setting_add button[type=submit]')[0].click();
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].data).store_telephone, '+447400123456');
    phone.setNumber('');
    s.loadSelectSettingState('101','Tamil Nadu','');
    phone.setCountry('fr');
    reply({ data });
    assert.equal(phone.getSelectedCountryData().iso2, 'fr');
    s.loadSelectSettingState('101','Tamil Nadu','');
    reply({ data });
    assert.equal(phone.getSelectedCountryData().iso2, 'in');
  } finally { dom.window.close(); }
});

test('state option refresh preserves the saved phone with the real phone widget', () => {
  const { dom, w, $ } = fixture();
  w.eval(read('frontend/static/script/js/utils.js'));
  w.eval(read('frontend/static/script/js/intlTelInput.min.js'));
  const phone = w.intlTelInput($('#store_telephone')[0], { initialCountry: 'in' });
  w.PosnicPro.settings.store_telephone = phone;
  phone.setNumber('+919008427482');
  let respond;
  w.PosnicPro.get = (params, done) => { respond = done; };
  const s = w.PosnicPro.settings;
  s.loadSelectSettingState = method(w, settings, 'loadSelectSettingState', 'loadSelectSettingCurrency');
  s.loadSelectSettingState('101', 'Tamil Nadu');
  respond({ data: { stateJsonArray: ['Tamil Nadu'], countrySortName: 'in' } });
  assert.equal(phone.getNumber(), '+919008427482');
  assert.equal($('#setting_state').val(), 'Tamil Nadu');
  assert.equal(phone.isValidNumber(), true);
  phone.destroy(); dom.window.close();
});

test('reference lists hydrate once per response, preserving locale settings and existing widgets', () => {
  const { dom, w, $ } = fixture();
  const s = w.PosnicPro.settings;
  const requests = [];
  const choices = {country_setting: "Côte d’Ivoire", currency_setting: 'Franc CFA'};
  w.PosnicPro.local.get = k => choices[k];
  w.PosnicPro.timeZone = () => 'Africa/Abidjan';
  w.PosnicPro.get = (_, done, fail) => requests.push({done,fail});
  const selects = $('#setting_country,#currency_setting,#time_zone');
  const initial = {id:'country'};
  $('#setting_country').data('select2', initial);
  const extra = $('<select class="setCountry">').appendTo(w.document.body);
  let initialized = 0, changes = 0, edits = 0;
  $.fn.select2 = function() {
    initialized += this.length;
    return this.data('select2', {});
  };
  selects.on('change.select2', () => changes++).on('change', () => edits++);
  const lists = [
    ['loadSelectSettingCountry','loadSelectSettingState',{countries:Array.from({length:246}, (_, id) =>
      ({id, value:id===7 ? choices.country_setting : id===8 ? 'A & B <North>' : 'Country '+id}))}],
    ['loadSelectSettingCurrency','timeZone',{currency:[{id:9, value:'Franc CFA', text:'XOF', symbol:'FCFA'},
      {id:10, value:'Euro', text:'EUR', symbol:'€'}]}],
    ['timeZone','paymentKey',[{text:'Africa/Abidjan', value:'Abidjan'}, {text:'Europe/Paris',value:'Paris'}]]
  ];
  for(const [name,next,data] of lists) {
    const load = method(w,settings,name,next);
    const pending = load();
    assert.equal(load(),pending);
    requests.shift().done({data});
    assert.equal(pending.state(),'resolved');
    load(true);
    requests.shift().done({data});
    assert.equal(requests.length,0);
  }
  assert.equal(initialized,1);
  assert.equal($('#setting_country').data('select2'),initial);
  assert.equal(changes,6);
  assert.equal(edits,0);
  for(const select of [$('#setting_country'),extra]) {
    assert.equal(select.val(),choices.country_setting);
    assert.equal(select.find('option').length,246);
    assert.equal(select.find(':selected').attr('data-setting-id'),'7');
    assert.equal(select[0].options[8].text,'A & B <North>');
    assert.equal(select[0].childNodes.length,246);
  }
  assert.equal($('#currency_setting').val(),'Franc CFA');
  assert.equal($('#currency_setting :selected').attr('data-currency-symbol'),'FCFA');
  assert.equal($('#currency_setting :selected').attr('data-currency-text'),'XOF');
  assert.equal($('#time_zone').val(),'Africa/Abidjan');
  assert.equal($('#time_zone :selected').attr('data-timezone-name'),'Africa/Abidjan');
  dom.window.close();
});
