'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const chat = read('frontend/modules/ask_posnic.html');
const settings = new JSDOM(read('frontend/modules/settings_write.html')).window.document.querySelector('#v-pills-ai').outerHTML;
const script = read('frontend/static/script/js/modules/js/ask_posnic.js');
function setup(admin = true) {
  const dom = new JSDOM(chat + settings);
  const $ = require('jquery')(dom.window), calls = [];
  $.fn.modal = function () { return this; };
  const dialog = dom.window.HTMLDialogElement.prototype;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; this.dispatchEvent(new dom.window.Event('close')); };
  const PosnicPro = { HideSideBarModal() {}, i18n: { t: (_key, fallback) => fallback }, alert() {}, settings: { ai: { load() { calls.push('provider'); } } },
    get(url, done) { calls.push(url); done({ data: url === 'ask-posnic/status' ? { enabled: true, admin, scope: { license: 'shop', branch_id: 'outlet', user_id: 'user' }, preferences: {}, preference_version: 'a'.repeat(64) } : [] }); }, request() {} };
  vm.runInNewContext(script, { PosnicPro, $, window: dom.window });
  PosnicPro.askposnic.bind();
  return { dom, $, PosnicPro, calls, ui: PosnicPro.askposnic };
}
test('the floating assistant replaces the standalone chat and settings retain history controls', () => {
  const { $ } = setup();
  assert.equal($('#askposnic, #ask_posnic_form').length, 0);
  assert.equal($('#v-pills-ai [data-manage-chats]').length, 1);
  assert.doesNotMatch(read('frontend/layouts/sidebar.html'), /href="#\/askposnic"/);
});
test('model setup and personal history belong to their tabs before access loads', () => {
  const { $, ui } = setup(false);
  assert.equal($('#ask-settings-models #assist_shop_setup').length, 1);
  assert.equal($('#ask-settings-history [data-manage-chats]').length, 1);
  assert.doesNotMatch($('#v-pills-ai').text(), /ask posnic/i);
  ui.showSettings();
  assert.equal($('#ask-tab-history').attr('aria-selected'), 'true');
  assert.equal($('#ask-settings-history').closest('[hidden]').length, 0);
  assert.equal($('#ask-tab-general').prop('hidden'), true);
});
test('settings gate admin data and lazy load only the selected tab', () => {
  const { $, ui, calls } = setup();
  ui.showSettings();
  assert.deepEqual(calls, ['ask-posnic/status']);
  ui.settingsTab('knowledge');
  assert.equal($('.ask-settings-panel:not([hidden])').attr('id'), 'ask-settings-knowledge');
  assert.equal($('#ask-tab-knowledge').attr('aria-selected'), 'true');
  assert.deepEqual(calls.slice(-2), ['ask-posnic/documents?library=shop&search=', 'ask-posnic/documents?library=shared&search=']);
  ui.settingsTab('usage');
  assert.deepEqual(calls.slice(-3), ['provider', 'ask-posnic/audit', 'ask-posnic/recovery']);
  const denied = setup(false);
  denied.ui.showSettings(); denied.ui.settingsTab('knowledge');
  assert.deepEqual(denied.calls, ['ask-posnic/status']);
  assert.equal(denied.$('#ask_posnic_admin').css('display'), 'none');
});
test('preferences retain form ownership across tabs and save every section', () => {
  const { $, ui, PosnicPro } = setup();
  ui.showSettings(); ui.settingsTab('access');
  let saved;
  PosnicPro.request = options => { saved = JSON.parse(options.data); };
  $('#ask_pref_help_roles_staff').prop('checked', true);
  $('#ask_pref_retention').val('90');
  $('#ask_pref_own_semantic').prop('checked', true);
  $('.ask-allowed-action[value="stock_count"]').prop('checked', true);
  $('#ask_posnic_preferences_form').trigger('submit');
  assert.equal(saved.preference_version, 'a'.repeat(64));
  assert.equal(Object.hasOwn(saved, 'actions_enabled'), false);
  assert.deepEqual(saved.roles.help, ['staff']); assert.equal(saved.retention_days, 90);
  assert.equal(saved.own_key_semantic, true); assert.deepEqual(saved.allowed_actions, ['stock_count']);
  $('[id^="ask_pref_"],#ask_help_instructions,.ask-allowed-action').each(function () { assert.equal(this.form.id, 'ask_posnic_preferences_form'); });
});

test('disabled AI Assist never loads protected settings tab APIs', () => {
  const { ui, calls } = setup();
  ui.showSettings();
  ui.setEnabled(false);
  const before = calls.length;
  for (const tab of ['knowledge', 'usage', 'schedules']) ui.settingsTab(tab);
  assert.equal(calls.length, before);
});

test('one AI usage save writes provider settings before assistant preferences', () => {
  const { $, ui, PosnicPro } = setup();
  ui.showSettings(); ui.settingsTab('usage');
  $('#ask_pref_own_semantic').prop('checked', true);
  let finishProvider;
  let preferenceWrites = 0;
  PosnicPro.settings.ai.save = done => { finishProvider = done; };
  PosnicPro.request = () => { preferenceWrites++; };
  $('#ask_posnic_preferences_form').triggerHandler('submit');
  assert.equal($('#ai_save').length, 0);
  assert.equal(preferenceWrites, 0);
  finishProvider();
  assert.equal(preferenceWrites, 1);
});
test('source review escapes untrusted content and publishes only after explicit review', () => {
  const { $, ui, PosnicPro } = setup(); let writes = 0;
  const version = 'b'.repeat(64);
  PosnicPro.get = (url, done) => {
    if (url === 'ask-posnic/documents/source?review=1')
      return done({ data: { _id: 'source', title: 'Draft', content: '<img src=x onerror=alert(1)>',
        revision: 'r1', status: 'draft', review_version: version } });
    assert.match(url, /^ask-posnic\/documents\?library=(shop|shared)&search=$/);
    done({ data: url.includes('library=shared')
      ? [{ _id: 'shared', title: 'Guide', origin: 'posnic-intranet', status: 'published' }]
      : [{ _id: 'source', title: 'Draft', kind: 'faq', status: 'draft', revision: 'r1' }] });
  };
  PosnicPro.request = (options, done) => {
    writes++;
    assert.equal(options.url, 'ask-posnic/documents/source/status');
    assert.deepEqual(JSON.parse(options.data), { status: 'published', review_version: version });
    done({ type: 'success', data: { _id: 'source', status: 'published' } });
  };
  ui.loadDocuments();
  assert.equal($('#ask_posnic_documents .ask-doc-review').length, 1);
  assert.equal($('#ask_posnic_shared_documents .ask-doc-review').length, 1);
  $('#ask_posnic_documents .ask-doc-review').trigger('click');
  assert.equal(writes, 0); assert.equal($('#ask_library_text img').length, 0);
  assert.match($('#ask_library_text').text(), /<img/);
  $('#ask_library_status').trigger('click'); assert.equal(writes, 1);
});
test('a late source response cannot replace the document currently being reviewed', () => {
  const { $, PosnicPro } = setup(); const pending = [];
  PosnicPro.get = (_url, done) => pending.push(done);
  $('#ask_posnic_documents').html('<button class="ask-doc-review" data-id="first">First</button><button class="ask-doc-review" data-id="second">Second</button>');
  $('.ask-doc-review').eq(0).trigger('click'); $('.ask-doc-review').eq(1).trigger('click');
  pending[1]({ data: { _id: 'second', review_version: 'c'.repeat(64), title: 'Second', content: 'Second content', status: 'draft' } });
  pending[0]({ data: { _id: 'first', review_version: 'd'.repeat(64), title: 'First', content: 'First content', status: 'draft' } });
  assert.match($('#ask_library_title').text(), /^Second/);
  assert.equal($('#ask_library_text').text(), 'Second content');
  assert.equal($('#ask_library_status').length, 1);
});
