'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderer } = require('./helpers/extension-renderer.cjs');

test('invoice retry keeps its payment identity until the reviewed balance changes', async t => {
  const page = await renderer(t);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent(`
    <input id="ie_pay_amount" value="10"><input id="ie_pay_reference" value="test">
    <input id="ie_pay_method" value="Bank transfer"><button id="ie_pay_confirm">Record</button>
  `);
  await page.addScriptTag({ path: 'frontend/static/script/js/jquery.min.js' });
  await page.evaluate(() => {
    window.requests = [];
    window.PosnicPro = {
      alert() {},
      post(request, success, failure) {
        window.requests.push(JSON.parse(request.data));
        failure({ responseText: '{}' });
      },
    };
  });
  await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/invoices.js' });
  const review = balance => page.evaluate(value => {
    window.PosnicPro.invoices._current = {
      _id: '111111111111111111111111', sale_id: '222222222222222222222222', balance: value,
    };
  }, balance);
  const submit = () => page.getByRole('button', { name: 'Record' }).click();
  await review(19);
  await submit();
  await review(19);
  await submit();
  await review(9);
  await page.fill('#ie_pay_amount', '9');
  await submit();
  const attempts = await page.evaluate(() => window.requests);
  assert.deepEqual(errors, []);
  assert.equal(attempts.length, 3);
  assert.match(attempts[0].request_id, /^[A-Za-z0-9_-]{1,96}$/);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.notEqual(attempts[0].request_id, attempts[2].request_id);
  assert.deepEqual(attempts.map(row => row.expected_balance), [19, 19, 9]);
});
