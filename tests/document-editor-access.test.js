const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { blockAt, stripComments } = require('./helpers/source-lookup');
const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
const core = stripComments(read('static/script/js/core/PosnicPro.js'));

function fixture(t, acl) {
  const dom = new JSDOM(read('modules/invoices.html') + read('modules/quotes.html'), {
    runScripts: 'outside-only', url: 'https://example.invalid/#/dashboard',
  });
  const w = dom.window;
  t.after(() => w.close());
  w.eval(read('static/script/js/jquery.min.js'));
  const calls = [];
  const api = w.PosnicPro = {
    userACL: acl, routes: [], reportGroupForRoute: () => false, alert: kind => calls.push(kind), i18n: { t: (_, fallback) => fallback },
  };
  for (const method of ['aclLoaded', 'checkAccess', 'ACLApply', 'ACLApplyForAll']) {
    const source = blockAt(core, method + ': function (');
    w.eval('Object.assign(PosnicPro, {' + source + '})');
  }
  for (const key of ['quotes', 'invoices', 'customers', 'dashboard']) {
    api[key] = { showDataTablePage: () => calls.push('go/' + key), showAdd: () => calls.push(key + '/new'), showEdit: id => calls.push(key + '/' + id + '/edit') };
  }
  for (const lib of ['signals', 'crossroads', 'hasher']) w.eval(read('static/script/js/' + lib + '.min.js'));
  w.$.fn.ready = fn => fn();
  w.eval(read('static/script/js/routes.js'));
  api.ACLApplyForAll();
  calls.length = 0;
  return { document: w.document, calls, navigate: value => w.hasher.setHash(value) };
}

for (const kind of ['quotes', 'invoices']) {
  const save = kind === 'quotes' ? '#qe_save' : '#ie_save';
  for (const [name, acl, write] of [
    ['no sales access', { sales: { read: false, write: false } }, false],
    ['read only', { sales: { read: true, write: false } }, false],
    ['sales writer', { sales: { read: true, write: true } }, true],
    ['loading permissions', '', true],
  ]) {
    test(kind + ' editor controls with ' + name, t => {
      const {document} = fixture(t, acl);
      assert.ok(document.querySelector('#' + kind + '_filter_btn'));
      assert.equal(!!document.querySelector('a[href="#/' + kind + '/new"]'), write);
      assert.equal(!!document.querySelector(save), write);
    });
    test(kind + ' editor routes with ' + name, t => {
      const {calls, navigate} = fixture(t, acl);
      navigate(kind + '/new');
      navigate(kind + '/123/edit');
      navigate('customers/new');
      const fallback = acl?.sales?.read ? kind : 'dashboard';
      assert.deepEqual(calls, write ? [kind + '/new', kind + '/123/edit', 'customers/new']
        : ['warning', 'go/' + fallback, 'warning', 'go/' + fallback, 'customers/new']);
    });
  }
}
