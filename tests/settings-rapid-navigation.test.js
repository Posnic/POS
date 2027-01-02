'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '../frontend/static/script/js', file), 'utf8');
const source = read('modules/js/settings.js');

test('rapid Settings navigation never replays earlier routes after the final choice', async t => {
    const keys = ['general', 'messagingmodule', 'theme', 'hardware', 'updates'];
    const dom = new JSDOM(`
        <div id="settings">
            <div class="nav nav-pills" role="tablist">
                ${keys.map((key, i) => `<a class="nav-link ${i ? '' : 'active'}" data-toggle="pill"
                    href="#v-pills-${key}" id="v-pills-${key}-tab">${key}</a>`).join('')}
            </div>
            <div class="tab-content loader-view-mystore">
                ${keys.map((key, i) => `<div class="tab-pane fade ${i ? '' : 'show active'}"
                    style="transition-duration:0.05s;transition-delay:0s" id="v-pills-${key}">
                    <div class="tab-pane fade inner"></div></div>`).join('')}
            </div>
        </div>`, { runScripts: 'outside-only', url: 'https://test.invalid/' });
    const w = dom.window;
    t.after(() => w.close());
    w.eval(read('jquery.min.js'));
    w.eval(read('bootstrap.min.js'));
    const $ = w.jQuery;
    const writes = [];
    w.hasher = { setHash: target => writes.push(target) };
    w.PosnicPro = { settings: { showDataTablePage() {}, restoreCoreTab() {} } };
    w.eval('PosnicPro.settings.openSection = ' + source.match(/^    openSection: (function[\s\S]*?^    }),/m)[1]);
    w.eval(source.slice(source.indexOf('$(function () {', source.indexOf('// Config sections carry')) + '$(function () {'.length, source.indexOf("$('#core_settings_tabs').on('shown.bs.tab'")));
    for (const key of keys.slice(1)) {
        w.location.hash = '#/settings/' + key;
        w.PosnicPro.settings.openSection(key);
    }
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(writes, [], 'old Bootstrap completions must not navigate back');
    assert.deepEqual(Array.from($('.loader-view-mystore > .active'), el => el.id), ['v-pills-updates']);
    assert.equal($('.inner.fade').length, keys.length);
    $('#v-pills-theme-tab').trigger('click');
    assert.deepEqual(writes, ['settings/theme'], 'direct pill clicks must still update the route');
});
