'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function walletSaleRemoval(page, {origin, db}) {
  assert.equal(new URL(page.url()).origin, origin);
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
  const branch = await db.collection('branches').findOne({branch_name: 'Test Bakery'});
  const user = await db.collection('users').findOne({username: 'bakery', usertype: 'super_admin'});
  assert.ok(user && branch && branch.allow_sale_hard_delete && branch.module_recyclebin_enable);
  const sales = db.collection('sales');
  assert.equal(await sales.countDocuments(), 0);
  await page.waitForFunction(() => location.hash === '#/dashboard' && window.PosnicPro?.sales);
  await page.waitForFunction(() => PosnicPro.local.get('allow_sale_hard_delete') === 'true');
  await page.evaluate(() => document.querySelector('#view_sales_page').click());
  await require('./history-live.cjs').watch(page);
  const customers = db.collection('customers');
  const ledger = db.collection('transaction');
  const scope = {license: branch.license, branch_id: branch._id};
  const customer = (await customers.insertOne({...scope, name: 'QA Willow', balance: 2})).insertedId;
  const date = new Date();
  const bill = (await sales.insertOne({
    ...scope, user_id: user._id, user_name: 'Till', date, updated_date: date, created_date: date,
    customer_id: customer, customer_name: 'QA Willow', sales_id: 'QA-WALLET-03', sale_process: 'Add',
    payment_status: 'Paid', payment_mode: 'Wallet', wallet_amount: 3, wallet_settlement: {amount: 3, at: date},
    currencyCode: 'EUR', currencyDigits: 2, sales_total: 3, items_total: 3, items_subtotal: 3,
    number_of_items: 1, items: [{item_name: 'Tea', item_status: 'instant', item_quantity: 1, item_price: 3, total_amount: 3}],
  })).insertedId;
  await ledger.insertMany([
    {...scope, customer_id: customer, amount: 5, type: 'in', updated_date: date},
    {...scope, customer_id: customer, amount: 3, type: 'out', _id: bill, sale_id: bill, updated_date: date},
  ]);
  const capture = async name => {
    await page.waitForFunction(() => !document.getAnimations().some(a =>
      a.playState === 'running' && a.effect?.target?.closest?.('#delete_modal, .modal-backdrop, .toast')));
    await page.screenshot({path: path.join(process.env.BOARD, name + '.png')});
  };
  const enter = async selector => {
    await page.waitForSelector(selector, {visible: true, timeout: 10000});
    await page.focus(selector);
    await page.keyboard.press('Enter');
  };
  await require('./history-live.cjs').receive(page, sales, bill);
  await enter('#sales_list_rows .sl-bill button');
  await page.waitForSelector('#sales_doc .p-doc-toolbar', {visible: true, timeout: 15000});
  const menu = '#sales_doc .btn-group:has(.lang_tab_more) > .dropdown-toggle';
  const remove = '#sales_doc .dropdown-item[data-access="delete"]';
  let requests = 0;
  const deletion = r => new URL(r.url()).pathname.endsWith('/sales/delete') && r.method() === 'DELETE';
  page.on('request', r => { if (deletion(r)) requests++; });
  const review = async expected => {
    await enter(menu);
    if (!expected) await capture('sale-menu');
    await enter(remove);
    await page.waitForFunction(() => document.activeElement.matches('#delete_modal .modal-footer [data-dismiss]'), {timeout: 5000});
    const text = await page.$eval('#delete_modal', el => el.innerText.replace(/\s+/g, ' '));
    assert.match(text, /QA-WALLET-03 · QA Willow Wallet balance \+ EUR 3.00 .*Recycle Bin.*Stock.*Cancel Delete sale/);
    assert.equal(requests, expected);
  };
  const closed = () => page.waitForSelector('#delete_modal', {hidden: true, timeout: 5000});
  const confirm = async status => {
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.activeElement.matches('#delete_modal .btn-danger')));
    const response = page.waitForResponse(r => deletion(r.request()), {timeout: 8000});
    await page.keyboard.press('Enter');
    assert.equal((await response).status(), status);
    await closed();
  };
  const balance = async () => (await customers.findOne({_id: customer})).balance;
  await review(0);
  await capture('sale-review');
  await page.keyboard.press('Enter');
  await closed();
  await page.waitForFunction(sel => document.activeElement.matches(sel), {timeout: 3000}, menu);
  assert.equal(requests, 0);
  assert.equal(await balance(), 2);
  await review(0);
  await ledger.updateOne({_id: bill}, {$set: {amount: 4}});
  await confirm(409);
  assert.equal(await sales.countDocuments({_id: bill}), 1);
  assert.equal(await balance(), 2);
  await capture('sale-conflict');
  await ledger.updateOne({_id: bill}, {$set: {amount: 3}});
  await review(1);
  if (process.argv.includes('--watch-history')) {
    await require('./history-live.cjs').observeRemoval(page, () => confirm(200));
  } else {
    await confirm(200);
  }
  await page.waitForFunction(() => !PosnicPro.sales._openDocId &&
    !document.querySelector('#sales_list_rows .sl-bill button'), {timeout: 10000});
  await capture('sale-removed');
  assert.equal(requests, 2);
  assert.equal(await sales.countDocuments({_id: bill}), 0);
  assert.equal(await balance(), 5);
  assert.equal(await ledger.countDocuments({customer_id: customer}), 1);
  assert.equal((await db.collection('recycle_bin').findOne({_id: bill})).wallet_debit_backup.amount, 3);
  console.log('STATE wallet sale cancellation, 409, fresh confirmation, 200 and restored balance verified');
};
