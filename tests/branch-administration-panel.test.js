'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../api/src/routes', name), 'utf8');

test('Branch Admin panel signs in, shows only enabled tools and submits local employee changes', async t => {
  const dom = new JSDOM(read('branch-administration.html'), { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document;
  const calls = [];
  const view = { branch: { branch_name: 'North', register: [{ register_id: 'r1', register_name: 'Front' }] },
    financials: false, staff: [{ _id: 'u1', firstname: 'Test', lastname: 'Staff', activate: true }] };
  w.fetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => url.endsWith('/view') ? view : { saved: true } };
  };
  w.eval(read('branch-administration-panel.js'));
  async function submit(id) {
    d.getElementById(id).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
  }
  d.getElementById('key').value = 'example';
  await submit('login');
  assert.equal(d.getElementById('branch').textContent, 'North');
  assert.equal(d.getElementById('summary').hidden, true);
  assert.equal(d.getElementById('key').value, '');
  d.getElementById('staff-registers').options[0].selected = true;
  d.getElementById('active').checked = false;
  await submit('staff-form');
  const edit = calls.find(call => call.url.endsWith('/staff'));
  assert.equal(edit.options.credentials, 'omit');
  assert.deepEqual(JSON.parse(edit.options.body), { id: 'u1', first: 'Test', last: 'Staff', active: false, registers: ['r1'] });
  assert.equal(d.getElementById('message').textContent, 'Saved.');
});
