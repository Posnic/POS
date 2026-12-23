'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

test('Quick Stock browses categories, filters words, selects with arrows and cancels with Escape', async (t) => {
  const dom = new JSDOM(fs.readFileSync('frontend/modules/quickstock.html', 'utf8'), {
    url: 'https://example.invalid/dashboard.html#/quickstock',
    runScripts: 'outside-only',
  });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.$ = require('jquery')(w);
  w.HTMLElement.prototype.scrollIntoView = () => {};
  const categories = Array.from({ length: 15 }, (_, i) => ({ id: String(i), name: 'Aisle ' + i + ' pantry' }));
  w.PosnicPro = {
    i18n: { t: (_, fallback) => fallback },
    checkAccess: () => true,
    local: { get: key => key === 'general_settings' ? '{}' : 'north' },
    request: (_, done) => done({ type: 'success', data: {
      scope: { shopId: 'qa', branchId: 'north', staffId: 'qa' },
      prices: true, digits: 2, branch: 'North',
      options: { categories, taxes: [], units: [], suppliers: [] },
    } }),
  };
  w.eval(fs.readFileSync('frontend/static/script/js/core/quick-stock.js', 'utf8'));
  w.PosnicPro.quickstock.showDataTablePage();
  await new Promise(resolve => setImmediate(resolve));
  const find = selector => w.document.querySelector(selector);
  find('[data-id=panel] button').click();
  const input = find('[data-id=category-search]');
  const list = find('[data-id=categories]');
  const type = text => {
    input.value = text;
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
  };
  const press = key => input.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  input.focus();
  input.click();
  assert.equal(list.children.length, 17);
  list.children[12].click();
  assert.equal(input.value, categories[11].name);
  type('unmatched');
  assert.equal(list.querySelector('[role=option]').textContent, '+ Category');
  press('Escape');
  assert.equal(input.value, categories[11].name);
  type('AnTr 1');
  press('ArrowDown');
  press('ArrowDown');
  press('Enter');
  assert.equal(input.value, categories[10].name);
  assert.equal(find('[name=category]').value, categories[10].id);
  assert.equal(input.getAttribute('aria-expanded'), 'false');
});
