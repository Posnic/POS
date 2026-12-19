'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { JSDOM } = require('jsdom');

test('completion reports the confirmed award, replaces it on uncertainty and resets between sales', t => {
  const { window } = new JSDOM('<div id="sale-loyalty-result" hidden></div>', { runScripts: 'outside-only' });
  t.after(() => window.close());
  window.eval(readFileSync(require.resolve('jquery'), 'utf8'));
  window.PosnicPro = { i18n: { t: (key, fallback) => key === 'lang_points_earned' ? '<b>Earned</b>' : fallback } };
  window.eval(readFileSync(require.resolve('../frontend/static/script/js/modules/js/loyalty'), 'utf8'));
  const result = window.document.querySelector('#sale-loyalty-result');
  const show = window.PosnicPro.loyalty.showOutcome;
  const posted = { loyalty_result: { redeemed: 20, earned: 0, balance: 0 } };
  show(posted);
  assert.equal(result.hidden, false);
  assert.deepEqual([...result.querySelectorAll('dd')].map(el => el.textContent), ['20', '0', '0']);
  assert.equal(result.querySelector('b'), null);
  assert.match(result.textContent, /<b>Earned/);
  show({ ...posted, loyalty_pending: true });
  assert.match(result.textContent, /Sale saved.*Check the points balance/);
  assert.equal(result.querySelector('dd'), null);
  show({});
  assert.equal(result.hidden, true);
  assert.equal(result.textContent, '');
});
