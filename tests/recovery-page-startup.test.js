const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const jquery = require('jquery');

const frontend = path.join(__dirname, '..', 'frontend');
const users = fs.readFileSync(path.join(frontend, 'static/script/js/modules/js/users.js'), 'utf8');

function withPage(html, check) {
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  try {
    const { window } = dom;
    const $ = jquery(window);
    window.PosnicPro = {};
    window.eval(fs.readFileSync(path.join(frontend, 'static/script/js/jquery.validate.min.js'), 'utf8'));
    // Run document-ready handlers synchronously so initialization errors fail the test.
    $.fn.ready = function (callback) {
      callback.call(window.document, $);
      return this;
    };
    check($, () => { window.eval(users); return window.PosnicPro.users; });
  } finally {
    dom.window.close();
  }
}

test('the recovery form loads without the employee search plugin', () => {
  withPage(fs.readFileSync(path.join(frontend, 'forgotpassword.html'), 'utf8'), ($, load) => {
    assert.equal($('#forgotpassword_form').length, 1);
    assert.equal(typeof load().changeUserPassword, 'function');
  });
});

test('pages without an employee search field skip plugin initialization', () => {
  withPage('<main></main>', ($, load) => {
    $.fn.autocomplete = () => assert.fail('Unexpected search initialization');
    load();
  });
});

test('employee search initializes once when the field and plugin are available', () => {
  withPage('<input id="search_user_name">', ($, load) => {
    let calls = 0;
    $.fn.autocomplete = function (options) {
      assert.equal(this[0].id, 'search_user_name');
      assert.equal(typeof options.lookup, 'function');
      calls++;
    };
    load();
    assert.equal(calls, 1);
  });
});
