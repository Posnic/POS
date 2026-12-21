'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Replay the real open-register response in the production payment table.
// Keep the surrounding shell and network outside this rendering check.
module.exports = async function registerCurrency(t, data, currency) {
  const root = path.resolve(__dirname, '../../../frontend');
  const source = fs.readFileSync(path.join(root, 'modules/settings_write.html'), 'utf8');
  const at = source.indexOf('id="payment_tally_tbody"');
  assert.ok(at > 0);
  const table = source.slice(source.lastIndexOf('<table ', at), source.indexOf('</table>', at) + 8);
  const browser = await require('puppeteer').launch({
    headless: true, pipe: true, executablePath: process.env.ASSIST_BROWSER_BIN,
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({width: 900, height: 480});
  await page.setContent('<main><h2>Register · ' + currency + '</h2>Opening float ' +
    '<span id="register_opening_amount"></span>' + table + '</main>');
  const asset = name => path.join(root, 'static', name);
  await page.addStyleTag({path: asset('style/css/bootstrap.min.css')});
  await page.addStyleTag({content: 'main{padding:24px}table{margin-top:16px}'});
  for (const file of ['jquery.min.js', 'jquery.number.min.js'])
    await page.addScriptTag({path: asset('script/js/' + file)});
  await page.evaluate(({data, currency}) => {
    window.PosnicPro = {
      sales: {defaultDenominations: () => []},
      local: {get: () => currency, set: () => {}},
      i18n: {t: (_, fallback) => fallback},
      get: (_, resolve) => resolve({type: 'success', data}),
    };
    // The test inspects rendered amounts without opening the inline editor.
    window.jQuery.fn.editable = function () { return this; };
  }, {data, currency});
  await page.addScriptTag({path: asset('script/js/modules/js/registers.js')});
  const values = await page.evaluate(() => {
    window.PosnicPro.registers.cashReportRegister('example');
    return ['register_opening_amount','expected_cash_amount','counted_cash_amount','diffrent_cash_amount']
      .map(id => document.getElementById(id).textContent.trim());
  });
  assert.deepEqual(errors, []);
  await (await page.$('main')).screenshot({path: path.join(process.env.ASSIST_CLOSE_UI, currency + '.png')});
  await page.close();
  return values;
};
