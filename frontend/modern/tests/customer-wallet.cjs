'use strict';

// Run sandbox.cjs --customer-wallet against an isolated Test Bakery only.
module.exports = async function walletCheck(page, db, capture, restricted = false) {
  const assert = require('node:assert/strict');
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(page.url()).hostname));
  const branch = await db.collection('branches').findOne({ branch_name: 'Test Bakery' });
  assert.ok(branch && (await db.collection('branches').countDocuments()) === 1);
  const customers = db.collection('customers');
  const name = 'QA Wallet ' + Date.now(),
    scope = { license: branch.license, branch_id: branch._id };
  const { insertedId } = await customers.insertOne({
    ...scope,
    name,
    balance: -5,
    partial_balance: true,
    _syncMeta: { src: 'remote' },
    created_date: new Date(),
  });
  const other = await customers.insertOne({
    ...scope,
    name,
    balance: 0,
    partial_balance: true,
    created_date: new Date(),
  });
  const sale = {
    ...scope,
    sales_total: 80,
    sale_process: 'Add',
    status: 'completed',
    customer_name: name,
    created_date: new Date(),
    date: new Date(),
    payment_status: 'Paid',
    payment_pending: 0,
    partial_balance: 80,
    items: [],
  };
  await db.collection('sales').insertMany([
    { ...sale, customer_id: insertedId, sales_id: 'QA-OWN-' + String(insertedId).slice(-8) },
    {
      ...sale,
      customer_id: other.insertedId,
      sales_id: 'QA-OTHER-' + String(other.insertedId).slice(-8),
      payment_status: 'Partialy Paid',
      payment_pending: 5,
      partial_balance: 75,
    },
  ]);
  const seeded = await db
    .collection('sales')
    .find({ customer_id: { $in: [insertedId, other.insertedId] } })
    .sort({ _id: 1 })
    .toArray();
  assert.equal(seeded.length, 2);
  await page.waitForFunction(
    () =>
      !!window.PosnicPro?.customers?.showTransaction && document.querySelector('#transaction_amount'),
    { timeout: 120000 },
  );
  await page.waitForFunction(() => location.hash === '#/dashboard');
  const reads = [];
  const reports = [];
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.endsWith('/sales/customerSalesReportTable')) reports.push(r);
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.searchParams.get('includeDues') === '1') reads.push(response);
  });
  await page.evaluate(() => hasher.setHash('customers'));
  const row = (id) => '#customers_list_rows tr[data-id="' + id + '"]';
  await page.waitForSelector(row(insertedId), { visible: true, timeout: 15000 });
  if (restricted) {
    assert.equal(await page.$('#customers_list_rows .lang_dues'), null);
    await page.click(row(other.insertedId));
    await page.waitForSelector('#customers_doc .p-doc-title', { visible: true });
    await page.waitForFunction(() => document.querySelector('#c_doc_sales')?.innerText.includes('QA-OTHER'));
    assert.equal(await page.$('#customers_doc .lang_dues'), null);
    assert.equal(await page.$('#customers_doc .lang_wallet_entry'), null);
    assert.ok(reads.length >= 2);
    for (const response of reads) {
      assert.equal(response.status(), 200);
      assert.ok(!(await response.text()).includes('"credit_due"'));
    }
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(reports.length, 0);
    assert.equal(await page.$('#customers_doc .dropdown-toggle'), null);
    await capture('wallet-restricted');
    console.log('STATE no dues in list or detail API, wallet action hidden');
    return;
  }
  console.log(
    'STATE dues',
    await page.$eval(row(insertedId), (r) => r.lastElementChild.innerText),
    await page.$eval(row(other.insertedId), (r) => r.lastElementChild.innerText),
  );
  assert.equal(await page.$eval(row(insertedId), (r) => !!r.querySelector('.unpaid')), false);
  assert.equal(await page.$eval(row(other.insertedId), (r) => !!r.querySelector('.unpaid')), true);
  await page.click(row(other.insertedId));
  await page.waitForFunction(
    () =>
      document.querySelector('#c_doc_sales')?.innerText.includes('QA-OTHER') &&
      document.querySelector('#c_doc_stats')?.innerText.includes('5.00'),
    { timeout: 15000 },
  );
  assert.equal(await page.$eval('#c_doc_sales', (el) => el.innerText.includes('QA-OWN')), false);
  assert.equal(
    await page.$eval('#c_doc_sales', (el) => !!el.querySelector('.lang_partially_paid_2')),
    true,
  );
  await new Promise((r) => setTimeout(r, 900));
  await capture('wallet-due');
  await page.click(row(insertedId));
  await page.waitForFunction(
    () => document.querySelector('#c_doc_sales')?.innerText.includes('QA-OWN'),
    { timeout: 12000 },
  );
  assert.equal(
    await page.$eval(
      '#c_doc_sales',
      (el) => el.innerText.includes('QA-OTHER') || !!el.querySelector('.unpaid'),
    ),
    false,
  );
  await page.click('#customers_doc .dropdown-toggle');
  const action = '#customers_doc .dropdown-menu [data-access=write]';
  await page.waitForSelector(action, { visible: true, timeout: 4000 });
  await new Promise((r) => setTimeout(r, 900));
  await capture('wallet-menu');
  await page.focus(action);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#transaction_amount', { visible: true, timeout: 6000 });
  assert.equal(await page.$eval('#transaction_title', (el) => el.textContent.trim()), name);
  await page.evaluate(() => $('#transaction_date').val(moment().format('YYYY/MM/DD LT')));

  await page.waitForSelector('#transaction_amount', { visible: true });
  await page.click('#transaction_amount', { clickCount: 3 });
  await page.keyboard.type('2');
  await new Promise((r) => setTimeout(r, 440));
  // Hold only the actual server refusal so we can exercise reopening
  // and repeated submission deterministically while the reply is pending.
  await page.evaluate(() => {
    const request = PosnicPro.request;
    window.walletAttempts = 0;
    PosnicPro.request = function (params, success, failure) {
      if (params.url !== 'customers/transaction') return request.apply(this, arguments);
      window.walletAttempts++;
      return request.call(this, params, success, xhr => {
        window.releaseWallet = () => {
          PosnicPro.request = request;
          failure(xhr);
        };
      });
    };
  });
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname.endsWith('/customers/transaction'),
    { timeout: 10000 },
  );
  await page.click('#transactionSubmitForm');
  const r = await response;
  console.log('STATE wallet status', r.status());
  assert.equal(r.status(), 409);
  await page.waitForFunction(() => typeof window.releaseWallet === 'function', { timeout: 5000 });
  const pending = await page.evaluate(id => {
    PosnicPro.customers.showTransaction(id);
    PosnicPro.customers.transaction();
    const state = [window.walletAttempts, $('#transaction_amount').prop('disabled'),
      $('#transactionSubmitForm').prop('disabled')];
    window.releaseWallet();
    return state;
  }, String(insertedId));
  assert.deepEqual(pending, [1, true, true]);
  assert.equal(await page.$eval('#transactionSubmitForm', el => el.disabled), false);
  assert.equal(await page.$eval('#transaction_amount', el => el.disabled), false);
  console.log('STATE one request while pending, refusal released inputs');
  await new Promise((r) => setTimeout(r, 550));
  await page.waitForSelector('#wallet-entry-warning[role=alert]', { visible: true, timeout: 4000 });
  assert.ok(await page.$('#transaction_amount:focus'));
  await capture('wallet-refusal');
  assert.ok(await page.evaluate(() => ['#transactionSubmitForm', '#transaction_add_list_form button.infobar-settings-close']
    .every(selector => {
      const el = document.querySelector(selector);
      const r = el.getBoundingClientRect();
      return r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })), 'wallet controls outside viewport or obscured');
  assert.equal(await page.evaluate(() =>
    (document.body.innerText.match(/Wallet history|سجل المحفظة/g) || []).length), 1);
  assert.ok(await page.$eval('#wallet-entry-warning', el =>
    el.getBoundingClientRect().top >= document.querySelector('#transaction_amount').getBoundingClientRect().bottom));
  assert.equal(r.status(), 409);
  assert.equal((await customers.findOne({ _id: insertedId })).balance, -5);
  assert.equal(await db.collection('transaction').countDocuments({ customer_id: insertedId }), 0);
  console.log(
    'STATE wallet unchanged, no entries, feedback',
    await page.evaluate(() => [
      /Wallet history|سجل المحفظة/.test(document.body.innerText),
      document.querySelector('#transactionSubmitForm').disabled,
    ]),
  );
  assert.ok(await page.evaluate(() => /Wallet history|سجل المحفظة/.test(document.body.innerText)));
  await page.focus('#transaction_add_list_form button.infobar-settings-close');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    () =>
      !document.getElementById('infobar-settings-sidebar-transaction').classList.contains('sidebarshow'),
    { timeout: 5000 },
  );
  await page.evaluate((id) => PosnicPro.customers.showTransaction(id), String(insertedId));
  assert.equal(await page.$eval('#transactionSubmitForm', (el) => el.disabled), false);
  assert.equal(await page.$eval('#transaction_amount', (el) => el.value), '2');
  // Exercise keyboard attachment without opening a native file dialog.
  await page.evaluate(() => {
    const input = document.querySelector('#upload_file_transaction');
    input.addEventListener('click', event => {
      event.preventDefault();
      const transfer = new DataTransfer();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const bytes = Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes], 'wallet-test.png', { type: 'image/png' }));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { once: true });
  });
  await page.focus('#wallet-attach');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#transaction_image_upload:not([hidden])', { visible: true, timeout: 3000 });
  assert.equal(await page.$eval('#wallet-file-name', el => el.textContent), 'wallet-test.png');
  const next = await customers.insertOne({
    license: branch.license,
    branch_id: branch._id,
    name: 'QA Other ' + Date.now(),
    balance: 0,
  });
  await page.evaluate((id) => PosnicPro.customers.showTransaction(id), String(next.insertedId));
  assert.equal(await page.$eval('#transaction_amount', (el) => Number(el.value)), 0);
  assert.ok(await page.$('#wallet-entry-warning[hidden]'));
  assert.ok(await page.$('#transaction_image_upload[hidden]'));
  assert.equal(await page.$eval('#wallet-file-name', el => el.textContent), '');
  assert.equal(await page.$eval('#upload_file_transaction', el => el.files.length), 0);
  assert.deepEqual(
    await db
      .collection('sales')
      .find({ customer_id: { $in: [insertedId, other.insertedId] } })
      .sort({ _id: 1 })
      .toArray(),
    seeded,
  );
  console.log(
    'STATE close by keyboard, reopen unlocked Save, same wallet retained 2, different wallet cleared',
  );
};
