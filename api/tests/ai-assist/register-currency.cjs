/* global document, innerHeight, innerWidth, window */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Replay the real open-register response in the production payment table.
// Keep the surrounding shell and network outside this rendering check.
module.exports = async function registerCurrency(t, data, currency, editing) {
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
  page.setDefaultTimeout(5500);
  await page.setViewport({width: 900, height: 480});
  await page.setContent('<main><h2>Register · ' + currency + '</h2>Opening float ' +
    '<input type="hidden" id="reg_upd_id"><span id="register_opening_amount"></span>' + '<div class="table-responsive">' + table + '</div></main>');
  const asset = name => path.join(root, 'static', name);
  await page.addStyleTag({path: asset('style/css/bootstrap.min.css')});
  await page.addStyleTag({content: 'main{padding:24px}table{margin-top:16px}'});
  for (const file of ['jquery.min.js', 'jquery.number.min.js'])
    await page.addScriptTag({path: asset('script/js/' + file)});
  await page.addStyleTag({path: asset('style/plugins/bootstrap-xeditable/css/bootstrap-editable.css')});
  for (const file of ['popper.min.js','bootstrap.min.js','plugins/bootstrap-xeditable/js/bootstrap-editable.min.js'])
    await page.addScriptTag({path: asset('script/js/' + file)});
  await page.evaluate(({data, currency}) => {
    window.PosnicPro = {
      sales: {defaultDenominations: () => []},
      local: {get: () => currency, set: () => {}},
      i18n: {t: (_, fallback) => fallback},
      get: (_, resolve) => resolve({type: 'success', data}),
    };
  }, {data, currency});
  await page.addScriptTag({path: asset('script/js/modules/js/registers.js')});
  const values = await page.evaluate(() => {
    window.PosnicPro.registers.cashReportRegister('example');
    return ['register_opening_amount','expected_cash_amount','counted_cash_amount','diffrent_cash_amount']
      .map(id => document.getElementById(id).textContent.trim());
  });
  if (editing) {
    await page.exposeFunction('saveCount', async body => {
      assert.deepEqual(body, editing.body);
      return editing.save(body);
    });
    await page.evaluate(() => {
      window.countRequests = [];
      window.PosnicPro.request = (params, ok, fail) => {
        window.countRequests.push(params.url);
        window.completeCount = async accept => {
          if (accept) ok(await window.saveCount(JSON.parse(params.data)));
          else fail({responseText: JSON.stringify({type: 'error', message: 'Save interrupted'})});
        };
      };
      window.PosnicPro.alert = () => {};
    });
    const amount = '#counted_cash_amount';
    const input = '.editableform input[type=text]';
    const submit = '.editableform .editable-submit';
    const capture = name => page.screenshot({path: path.join(process.env.ASSIST_EDIT_COUNT, currency+'-'+name+'.png')});
    const value = () => page.$eval(amount, el => el.textContent.trim());
    const original = await value();
    await page.click(amount);
    await page.waitForSelector(input,{visible:true});
    await page.$eval(input,el=>{el.focus();el.select();});
    await page.keyboard.type(String(editing.body.countedAmount));
    assert.equal(await page.$eval(input,el=>el.value),String(editing.body.countedAmount));
    await capture('edit');
    await page.click(submit);
    await page.waitForFunction(() => window.countRequests.length===1);
    assert.equal(await value(),original,'Pending save must retain the accepted amount');
    await page.evaluate(() => window.completeCount(false));
    await page.waitForSelector('.editable-error-block[role="alert"]',{visible:true});
    const feedback=await page.evaluate(()=>['.editable-error-block','.editable-submit','.editable-cancel']
      .map(selector=>{
        const el=document.querySelector(selector);
        const box=el.getBoundingClientRect();
        return {text:el.innerText,visible:box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight};
      }));
    assert.ok(feedback.every(el=>el.visible && el.text.trim()),JSON.stringify(feedback));
    await capture('interrupted');
    for (const width of [320,390,667,768,1280]) {
      await page.setViewport({width,height:700});
      assert.ok(await page.$eval('.table-responsive',el=>el.scrollWidth<=el.clientWidth+1),
        currency+' payment table needs horizontal scrolling at '+width);
      const labels=await page.evaluate(()=>[
        document.querySelector('thead tr').offsetHeight>0,
        ...Array.from(document.querySelectorAll('tbody tr:first-child td > lang'),el=>el.offsetHeight>0)
      ]);
      assert.deepEqual(labels,[width>=768,width<768,width<768,width<768]);
      await capture('retry-'+width);
      const clipped=await page.evaluate(()=>{
        const container=document.querySelector('.table-responsive').getBoundingClientRect();
        return ['.editable-input input','.editable-submit','.editable-cancel','.editable-error-block']
          .filter(selector=>{
            const box=document.querySelector(selector).getBoundingClientRect();
            return box.left<container.left-1 || box.right>container.right+1 || !box.width || !box.height;
          });
      });
      assert.deepEqual(clipped,[],currency+' retry at '+width);
    }
    await page.setViewport({width:900,height:480});
    assert.equal(await value(),original,'The failed save must retain the accepted amount');
    await page.waitForSelector(input,{visible:true});
    assert.equal(await page.$eval(input,el=>el.value),String(editing.body.countedAmount));
    await page.click(submit);
    await page.waitForFunction(() => window.countRequests.length===2);
    await page.evaluate(() => window.completeCount(true));
    await page.waitForFunction((id,expected)=>document.querySelector(id).textContent.trim()===expected,
      {},amount,editing.body.countedAmount.toFixed(data.currencyDigits));
    await page.waitForSelector(input,{hidden:true});
    assert.deepEqual(await page.evaluate(()=>window.countRequests),Array(2).fill('registers/registerCountedAmount'));
    const saved=await editing.read();
    await page.evaluate(data=>{
      window.PosnicPro.get=(_,resolve)=>resolve({type:'success',data});
      window.PosnicPro.registers.cashReportRegister('example');
    },saved);
    assert.equal(await value(),editing.body.countedAmount.toFixed(data.currencyDigits));
    await capture('reopened');
  }
  assert.deepEqual(errors, []);
  if (!editing) await (await page.$('main')).screenshot({path: path.join(process.env.ASSIST_CLOSE_UI, currency + '.png')});
  await page.close();
  return values;
};
