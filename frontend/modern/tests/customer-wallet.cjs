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
  if (process.argv.includes('--wallet-mixed-history')) {
    await page.waitForFunction(() => location.hash === '#/dashboard' && window.PosnicPro?.transactiondetails?.openWalletReview,
      { timeout: 30000 });
    const ledger = db.collection('transaction');
    const buyer = { ...scope, customer_id: insertedId };
    const rows = Array.from({ length: 6 }, (_, index) => ({
      ...buyer, type: 'in', amount: index + 1, date: new Date('2026-06-10T12:00:00Z'),
    }));
    await customers.updateOne({ _id: insertedId }, { $set: { balance: 28 }, $unset: { _syncMeta: '' } });
    await ledger.insertMany([{ ...buyer, type: 'in', amount: 7, wallet_unit_v1: true, currencyCode: 'USD',
      currencyDigits: 2, currencySymbol: '$' }, ...rows]);
    const before = await ledger.find(buyer).toArray();
    const reads = [];
    let unrelatedReports = 0;
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname.endsWith('/sales/salesReports')) unrelatedReports++;
      if (url.pathname.endsWith('/customers/transactionDetails')) reads.push(url.searchParams.get('history'));
    });
    if (process.argv.includes('--wallet-narrow')) await page.setViewport({ width: 360, height: 640, hasTouch: true });
    await page.evaluate(id => hasher.setHash('customerreport/' + id), String(insertedId));
    const open = '#history-retry button.wallet-review';
    const table = '#wallet-review-rows';
    await page.waitForSelector(open, { visible: true, timeout: 12000 });
    await page.waitForSelector('#customer_transaction.show', { visible: true });
    assert.equal(await page.$eval('#history-customer-name', el => el.textContent), name);
    assert.equal(await page.$eval(open, el => el.textContent), await page.evaluate(() =>
      PosnicPro.i18n.t('lang_view_details', 'View details')));
    assert.ok(await page.$('#customer_transaction dl.d-none'));
    assert.ok(await page.$('#customer_transaction [data-id="transactionreportexport"][hidden]'));
    await page.focus(open);
    await page.keyboard.press('Enter');
    const amounts = () => page.$$eval(table + ' tbody td:last-child', cells => cells.map(el => el.textContent));
    await page.waitForSelector(table + ' tbody tr:nth-child(5)', { visible: true, timeout: 5000 });
    assert.deepEqual(await amounts(), ['6', '5', '4', '3', '2']);
    await capture('older-deposits');
    await page.keyboard.press('Tab');
    assert.ok(await page.$(table + ' button:focus:not(:disabled)'));
    // Drop only the first successful page-two response from the local API.
    await page.evaluate(() => {
      const client = window.PosnicPro, get = client.get.bind(client);
      client.get = (options, success, fail) => {
        if (options.data?.history !== 'review' || options.data.page !== 2) return get(options, success, fail);
        client.get = get;
        return get(options, () => fail({ status: 0 }), fail);
      };
    });
    await page.keyboard.press('Enter');
    const retryPage = table + ' > button:focus';
    await page.waitForSelector(retryPage, { visible: true, timeout: 7000 });
    assert.deepEqual(await amounts(), []);
    await page.waitForFunction(() => !document.querySelector('.jq-toast-single')?.offsetHeight, { timeout: 12000 });
    await page.$eval(retryPage, el => el.scrollIntoView({ block: 'center' }));
    assert.ok(await page.$eval(retryPage, el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2 &&
        el.textContent.includes('2') && rect.height >= 44 && rect.width >= 44 &&
        el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }));
    await capture('older-retry-page');
    if (process.argv.includes('--wallet-narrow')) await page.tap(retryPage);
    else await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('#wallet-review-rows tbody tr').length === 1,
      { timeout: 5000 });
    assert.deepEqual(await amounts(), ['1']);
    await capture('older-last');
    await page.keyboard.press('Escape');
    await page.waitForSelector(open + ':focus', { timeout: 4000 });
    assert.equal(await page.$eval(table, element => element.hidden), true);
    await page.focus('#customer-detail-tab');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#customer_detail.active.show', { visible: true, timeout: 5000 });
    const visibleDetails = async () => {
      await page.waitForFunction(() => getComputedStyle(document.querySelector('#customer_detail')).opacity === '1'
        && !document.querySelector('.jq-toast-single')?.offsetHeight, { timeout: 12000 });
      await page.$eval('#customer_viewBalance', el => el.scrollIntoView({ block: 'center' }));
    };
    await visibleDetails();
    await capture('older-details');
    assert.equal(await page.$eval('#customer_viewBalance', el => el.textContent),
      await page.evaluate(() => PosnicPro.i18n.t('lang_needs_review', 'Needs review')));
    assert.equal(await page.$eval('#customer_view_updated_date', el => el.textContent), '—');
    assert.equal(await page.$eval('#customer_view_partialBalance', el => el.textContent),
      await page.evaluate(() => PosnicPro.i18n.t('lang_yes', 'Yes')));
    assert.equal(reads.filter(kind => kind === 'review').length, 3);
    assert.equal(reads.includes('reference'), false);
    assert.deepEqual(await ledger.find(buyer).toArray(), before);
    assert.equal((await customers.findOne({ _id: insertedId })).balance, 28);
    assert.equal(reads.includes('checkout'), false, 'known conflict needs no additional request');
    const verified = await customers.insertOne({ ...scope, name: 'QA Verified', balance: 12.5,
      partial_balance: true, created_date: new Date() });
    await ledger.insertOne({ ...scope, customer_id: verified.insertedId, type: 'in', amount: 12.5,
      wallet_unit_v1: true, currencyCode: 'INR', currencyDigits: 2, currencySymbol: '₹', date: new Date() });
    await page.evaluate(id => hasher.setHash('customerreport/' + id), String(verified.insertedId));
    await page.waitForFunction(() => document.querySelector('#history-customer-name')?.textContent === 'QA Verified' &&
      document.querySelector('#customer_transaction.show') && document.querySelector('#history-mismatch').hidden,
      { timeout: 8000 });
    // Simulate a single lost read. The retry must use the real API.
    await page.evaluate(() => {
      const client = window.PosnicPro, get = client.get.bind(client);
      client.get = (options, success, fail) => {
        if (options.data?.history !== 'checkout') return get(options, success, fail);
        client.get = get;
        fail({ status: 0 });
      };
    });
    await page.focus('#customer-detail-tab');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#customer_viewBalance button', { visible: true, timeout: 7000 });
    await visibleDetails();
    await page.focus('#customer_viewBalance button');
    assert.ok(await page.$eval('#customer_viewBalance button', el => {
      const rect = el.getBoundingClientRect();
      return rect.height >= 44 && rect.width >= 44 && rect.left >= 0 && rect.right <= innerWidth &&
        el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }), 'Retry target is visible and reachable');
    await capture('verified-retry');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#customer_viewBalance bdi', { visible: true, timeout: 7000 });
    assert.ok(await page.$('#customer_viewBalance:focus'));
    assert.equal(await page.$eval('#customer_viewBalance', el => el.textContent), 'INR 12.50');
    assert.equal(reads.filter(kind => kind === 'checkout').length, 1);
    await page.$eval('#customer_viewBalance', el => el.scrollIntoView({ block: 'center' }));
    await capture('verified-details');
    assert.equal(unrelatedReports, 0, 'customer history must not request the hidden sales report');
    console.log('STATE mixed wallet owner reviewed 6 older entries in two pages, no reference or changes');
    return;
  }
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
  const reachable = selector => page.waitForFunction(sel => {
    const node = document.querySelector(sel);
    const rect = node.getBoundingClientRect();
    return node.closest('.sidebarshow') && !node.disabled && rect.left >= 0 && rect.right <= innerWidth &&
      node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }, { timeout: 6000 }, selector);
  await reachable('#transaction_amount');
  await page.click('#transaction_amount', { clickCount: 3 });
  await page.keyboard.type('2');
  assert.equal(await page.$eval('#transaction_amount', el => Number(el.value)), 2);
  // Exercise keyboard attachment without opening a native file dialog.
  async function attach() {
    await page.evaluate(() => {
      const input = document.querySelector('#upload_file_transaction');
      input.addEventListener('click', event => {
        event.preventDefault();
        const transfer = new DataTransfer();
        const canvas = document.createElement('canvas');
        canvas.width = 360;
        canvas.height = 220;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#faf7ed';
        ctx.fillRect(0, 0, 360, 220);
        ctx.fillStyle = '#244c43';
        ctx.font = 'bold 16px sans-serif';
        ctx.fillText('TEST BAKERY   /   QA', 24, 38);
        ctx.fillRect(24, 56, 312, 1);
        ctx.font = '18px sans-serif';
        ctx.fillText('Wallet entry', 24, 96);
        ctx.font = 'bold 36px sans-serif';
        ctx.fillText(document.querySelector('#transaction_amount').value, 24, 144);
        ctx.font = '14px sans-serif';
        ctx.fillText('Sample attachment', 24, 192);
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
    await page.waitForFunction(() => document.querySelector('#transaction_image_upload').naturalWidth === 360);
    return page.$eval('#transaction_image_upload', el => el.src.split(',')[1]);
  }
  await attach();
  const uploadRequests = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname.endsWith('/customers/uploadTransactionImage')) uploadRequests.push(req);
  });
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
  await reachable('#transactionSubmitForm');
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
  const files = require('node:fs');
  const root = require('node:path').join(process.env.BOARD, 'uploads', 'transaction_images');
  const evidence = files.existsSync(root) ? files.readdirSync(root) : [];
  console.log('STATE separate uploads', uploadRequests.length, 'unlinked files', evidence.length);
  assert.equal(evidence.length, 0, 'refused wallet entry left an attachment on disk');
  assert.equal(uploadRequests.length, 0);
  assert.match(r.request().headers()['content-type'], /^multipart\/form-data/);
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
  const clock = await page.evaluate(() => {
    const zone = PosnicPro.timeZone();
    $('#transaction_date').val('2026/01/15 12:15 AM').trigger('change');
    PosnicPro.commonDate(true);
    if ($('#transaction_date').val() !== '2026/01/15 12:15 AM') throw Error('Clock tick changed the selected date');
    return { zone, language: PosnicPro.i18n.code(), expected: moment.tz('2026-01-15 00:15', 'YYYY-MM-DD HH:mm', zone).toISOString() };
  });
  console.log('STATE wallet clock', clock, 'branch', branch.time_zone);
  // The drawer can still be sliding after the previous customer's close.
  // A click outside it dismisses the form, even if the input exists.
  await reachable('#transaction_amount');
  await page.click('#transaction_amount', { clickCount: 3 });
  await page.keyboard.type('7');
  assert.equal(await page.$eval('#transaction_amount', el => Number(el.value)), 7);
  const content = await attach();
  await reachable('#transactionSubmitForm');
  const saved = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/customers/transaction'),
    { timeout: 12000 }).catch(() => null);
  await page.click('#transactionSubmitForm');
  const result = await saved;
  if (!result) {
    console.log('STATE wallet form', await page.evaluate(() => {
      const button = document.querySelector('#transactionSubmitForm');
      const box = button.getBoundingClientRect();
      const date = document.querySelector('#transaction_date');
      return {
        active: document.activeElement.id, date: date.value,
        instant: PosnicPro.customers.walletInstant(date),
        amount: document.querySelector('#transaction_amount').value,
        disabled: button.disabled, target: document.elementFromPoint(box.x + box.width/2, box.y + box.height/2)?.outerHTML.slice(0, 100),
        labels: [...document.querySelectorAll('#transaction_add_list_form label.error')].map(el => el.textContent),
        warning: document.querySelector('#wallet-entry-warning').textContent,
      };
    }));
    await capture('wallet-history');
    assert.fail('No wallet response');
  }
  assert.equal(result.status(), 200);
  await page.waitForFunction(() => !document.querySelector('#transactionSubmitForm').disabled);
  const entries = await db.collection('transaction').find({ customer_id: next.insertedId }).toArray();
  assert.equal(entries.length, 1);
  console.log('STATE stored instant', entries[0].date.toISOString());
  assert.equal(clock.zone, branch.time_zone || clock.zone);
  assert.equal(entries[0].date.toISOString(), clock.expected);
  assert.equal(entries[0].amount, 7);
  assert.equal(entries[0].wallet_unit_v1, true);
  assert.equal(entries[0].currencyCode, 'INR');
  assert.equal(entries[0].currencyDigits, 2);
  assert.equal(entries[0].wallet_attachment.content, content);
  const savedCustomer = await customers.findOne({ _id: next.insertedId });
  assert.equal(savedCustomer.balance, 7);
  const { manual_v1, ...history } = savedCustomer.wallet_history;
  assert.match(manual_v1, /^[a-f0-9]{64}$/);
  assert.deepEqual(history, { entries: 1, highest: String(entries[0]._id) });
  assert.equal(uploadRequests.length, 0);
  assert.deepEqual(files.existsSync(root) ? files.readdirSync(root) : [], []);
  const details = await page.evaluate(id => new Promise(resolve => {
    PosnicPro.get({ url: 'customers/transactionDetails', data: { customer_id: id } },
      reply => resolve(reply.data.table.data.list), () => resolve([]));
  }), String(next.insertedId));
  assert.equal(details.length, 1);
  assert.ok(details[0].has_wallet_image);
  assert.ok(!('wallet_attachment' in details[0]));
  await page.focus('#transaction_add_list_form button.infobar-settings-close');
  await page.keyboard.press('Enter');
  await page.evaluate(id => hasher.setHash('customerreport/' + id), String(next.insertedId));
  const view = '#view_transactiondetails tbody .wallet-image button';
  await page.waitForSelector(view, { visible: true, timeout: 12000 });
  assert.match(await page.$eval('#history-customer-name', el => el.textContent), /^QA Other /);
  await page.focus('#customer-detail-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#customer_detail.active.show', {visible: true, timeout: 4000});
  await page.waitForSelector('#customer-transaction-tab', {visible: true, timeout: 4000});
  await page.focus('#customer-transaction-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector(view, {visible: true, timeout: 5000});
  assert.equal(await page.$eval('#customer-transaction-tab', el => el.getAttribute('aria-selected')), 'true');
  assert.ok(await page.$eval('.transaction_details_wallet', el => el.textContent.endsWith('7.00')));
  console.log('STATE history export control', await page.evaluate(() => {
    const el = document.querySelector('#customer_transaction [data-id="transactionreportexport"]');
    return [!!el, el?.hidden, el && getComputedStyle(el).display, el?.offsetWidth, PosnicPro.userACL?.report?.read];
  }));
  await page.focus('#view_transactiondetails_per_page');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => $('#view_transactiondetails').data('per_page') === 10, {timeout: 5000});
  await page.waitForSelector(view, {visible: true, timeout: 5000});
  await page.focus(view);
  await page.waitForFunction(() =>
    !document.querySelector('.jq-toast-single')?.offsetHeight, { timeout: 8500 });
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.ok(await page.evaluate(() => document.querySelector('#view_transactiondetails thead th:nth-child(9)').textContent.trim()
    === PosnicPro.i18n.t('lang_image', 'Image')));
  assert.ok(await page.evaluate(() => {
    const table = document.querySelector('#view_transactiondetails');
    return table.querySelector('.entry-note').textContent === PosnicPro.i18n.t('lang_wallet_entry', 'Wallet entry')
      && table.querySelector('.entry-amount bdi[dir=ltr]').textContent.endsWith('7.00')
      && table.querySelector('.entry-total').textContent === '—';
  }));
  await capture('wallet-history');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.swal2-image')].some(el => el.naturalWidth === 360), { timeout: 5000 });
  assert.ok(await page.evaluate(bytes =>
    [...document.querySelectorAll('.swal2-image')].some(el => el.src === 'data:image/png;base64,' + bytes), content));
  await new Promise(resolve => setTimeout(resolve, 400));
  await capture('wallet-image');
  await page.keyboard.press('Escape');
  await page.waitForSelector(view + ':focus', { timeout: 4000 });
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.ok(await page.$eval(view, el => !!el.closest('.sidebarview') && el === document.activeElement),
    'Escape closed the report under the image');
  const csvButton = '#customer_transaction [data-id="transactionreportexport"]';
  await page.waitForSelector(csvButton, { visible: true, timeout: 4000 });
  await page.evaluate(() => {
    const output = PosnicPro.reportExport;
    const download = output._download;
    window.walletCSV = new Promise(resolve => {
      output._download = blob => {
        output._download = download;
        resolve(blob.text());
      };
    });
  });
  await page.focus(csvButton);
  await page.keyboard.press('Enter');
  const exported = await page.evaluate(async () => ({
    csv: await Promise.race([window.walletCSV, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Wallet CSV timeout')), 8000))]),
    date: document.querySelector('#view_transactiondetails .entry-date').textContent,
    label: document.querySelector('#view_transactiondetails tbody .badge').textContent,
  }));
  assert.ok(await page.$(csvButton + ':focus'));
  assert.ok(exported.date.includes('\u00a0'), 'keep day period with the time');
  assert.ok(exported.csv.includes(exported.label));
  assert.ok(!exported.csv.includes('transactionreportexport'));
  assert.ok(!exported.csv.includes(content));
  assert.ok(exported.csv.includes('2026-01-15 00:15 '));
  if (clock.zone === 'Asia/Kathmandu') assert.ok(exported.csv.includes('+05:45'));
  if (clock.language === 'ar') assert.doesNotMatch(exported.date, /Jan|Thu|AM/);
  console.log('STATE wallet display and CSV', exported.date, exported.csv.split('\n').at(-1));
  // Same count, balance and latest ID, but a different manual history on a peer.
  const refreshHistory = async () => {
    await page.focus('#customer-detail-tab');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#customer_detail.active.show', { visible: true, timeout: 5000 });
    await page.focus('#customer-transaction-tab');
    await page.keyboard.press('Enter');
  };
  const captureHistory = async name => {
    await page.waitForFunction(() => {
      const pane = document.getElementById('customer_transaction');
      return pane.classList.contains('show') && getComputedStyle(pane).opacity === '1' &&
        !pane.getAnimations().some(animation => animation.playState === 'running');
    }, {timeout: 7000});
    await capture(name);
  };
  const originalEntry = { _id: entries[0]._id, customer_id: next.insertedId };
  const deposits = db.collection('transaction');
  try {
    await deposits.updateOne(originalEntry, { $set: { currencyCode: 'USD' } });
    await refreshHistory();
    await page.waitForSelector('#history-mismatch .wallet-unit-warning', {visible: true, timeout: 7000});
    assert.equal(await page.$eval('.transaction_details_wallet', el => el.textContent), '—');
    assert.ok(await page.$(csvButton + '[hidden]'));
    assert.equal(await page.$(view), null);
    const units = '#history-mismatch .wallet-unit-warning bdi[dir="ltr"]';
    const visibleUnits = () => page.$$eval(units, nodes => nodes.map(node => node.textContent));
    assert.deepEqual(await visibleUnits(), ['USD', 'INR']);
    assert.ok(await page.$('#customer_transaction dl.d-none'));
    await captureHistory('wallet-unit');
    const sku = await db.collection('items').findOne({ ...scope, name: 'Croissant' });
    assert.ok(sku);
    const buyer = { ...scope, customer_id: next.insertedId };
    const before = await db.collection('sales').countDocuments(buyer);
    const response = await page.evaluate(payload => new Promise(resolve => {
      PosnicPro.request({ method: 'POST', url: 'sales', quietStatuses: [400, 409], data: JSON.stringify(payload) },
        result => resolve({ message: result.message }), xhr => resolve({ status: xhr.status, message: xhr.responseJSON?.message }));
    }), {
      customer_id: String(next.insertedId), customer_current_balance: '7', partial_check: 'true',
      wallet_check: 'true', partial_balance: '7', payment_mode: 'Cash', sales_total: sku.selling_price,
      items: [{ item_id: String(sku._id), item_quantity: '1', item_price_total: String(sku.selling_price) }],
    });
    assert.match(response.message || '', /check the wallet balance and currency/i);
    assert.equal(await db.collection('sales').countDocuments(buyer), before);
    assert.equal(await deposits.countDocuments(buyer), 1);
    assert.equal((await db.collection('items').findOne({ _id: sku._id })).available_quantity, sku.available_quantity);
    console.log('STATE direct checkout refused incompatible wallet, no bill, debit or stock change');
    await deposits.updateOne(originalEntry, { $set: { currencyCode: 'INR', currencyDigits: 3 } });
    await page.focus('#history-retry button');
    await page.keyboard.press('Enter');
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent === 'INR #.000',
      { timeout: 7000 }, units);
    assert.deepEqual(await visibleUnits(), ['INR #.000', 'INR #.00']);
    console.log('STATE wallet review shows saved and current codes, then precision masks');
    await deposits.updateOne(originalEntry, { $unset: { wallet_unit_v1: '', currencyCode: '', currencyDigits: '' } });
    await page.focus('#history-retry button');
    await page.keyboard.press('Enter');
    await page.waitForFunction(selector => document.querySelectorAll(selector)[1]?.textContent === 'INR',
      { timeout: 7000 }, units);
    const unavailable = await page.evaluate(() => PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable'));
    assert.deepEqual(await visibleUnits(), [unavailable, 'INR']);
    assert.ok(await page.$(csvButton + '[hidden]'));
  } finally {
    await deposits.updateOne(originalEntry, { $set: { wallet_unit_v1: true, currencyCode: 'INR', currencyDigits: 2 } });
  }
  await page.focus('#history-retry button');
  await page.keyboard.press('Enter');
  await page.waitForSelector(view, {visible: true, timeout: 7000});
  assert.equal(await page.$('#customer_transaction dl.d-none, #history-mismatch .wallet-unit-warning'), null);
  console.log('STATE deposit saved in INR, incompatible balance and export withheld, keyboard recovery');
  const peer = { _id: next.insertedId, ...scope };
  try {
    assert.equal((await customers.updateOne(peer, { $set: {
      _syncMeta: { src: 'remote' }, 'wallet_history.manual_v1': '0'.repeat(64),
    } })).matchedCount, 1);
    await page.focus(csvButton);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#history-retry button:focus', { visible: true, timeout: 5000 });
    assert.equal(await page.$(view), null);
    await refreshHistory();
    await page.waitForSelector('#history-mismatch:not([hidden])', { visible: true, timeout: 5000 });
    assert.equal(await page.$eval('.transaction_details_wallet', el => el.textContent), '—');
    assert.ok(await page.$(csvButton + '[hidden]'));
    assert.equal(await page.$(view), null);
  } finally {
    await customers.updateOne(peer, { $set: { 'wallet_history.manual_v1': manual_v1 } });
  }
  await page.focus('#history-retry button');
  await page.keyboard.press('Enter');
  await page.waitForSelector(view, { visible: true, timeout: 5000 });
  await page.waitForSelector(csvButton, { visible: true, timeout: 5000 });
  assert.ok(await page.$('#history-mismatch[hidden]'));
  assert.ok(await page.$('#customer-transaction-tab:focus'));
  await customers.updateOne(peer, { $unset: { _syncMeta: '' } });
  console.log('STATE manual history mismatch withheld balance and export, original restored');
  // Simulate the inbound ledger cursor getting ahead of the customer cursor
  // on the till that opened this wallet. The local owner has no remote source.
  const arrival = { ...scope, wallet_unit_v1: true, currencyCode: 'INR', currencyDigits: 2, customer_id: next.insertedId, amount: 3, type: 'in', sale_id: '',
    updated_date: new Date(), _syncMeta: { src: 'remote' } };
  const incoming = db.collection('transaction');
  const received = await incoming.insertOne(arrival);
  try {
    await refreshHistory();
    await page.waitForSelector('#history-mismatch:not([hidden])', { visible: true, timeout: 5000 });
    assert.equal(await page.$eval('.transaction_details_wallet', el => el.textContent), '—');
    assert.ok(await page.$(csvButton + '[hidden]'));
    assert.equal(await page.$(view), null);
    const rows = [entries[0], { ...arrival, _id: received.insertedId }]
      .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    const digest = require('node:crypto').createHash('sha256');
    for (const row of rows) digest.update(JSON.stringify([row._id, row.branch_id, row.type, row.amount]) + '\n');
    const matched = { entries: 2, highest: String(rows[1]._id), manual_v1: digest.digest('hex') };
    assert.equal((await customers.updateOne({ ...peer, balance: 7 }, {
      $set: { balance: 10, wallet_history: matched, _syncMeta: { src: 'remote' } },
    })).matchedCount, 1);
    await page.focus('#history-retry button');
    await page.keyboard.press('Enter');
    await page.waitForSelector(csvButton, { visible: true, timeout: 5000 });
    assert.equal(await page.$eval('.transaction_details_wallet', el => el.textContent.trim()), '₹ 10.00');
    assert.equal(await page.$eval('#view_transactiondetails tbody .entry-amount', el => el.textContent.trim()), '+₹ 3.00');
    assert.equal(await page.$$eval('#view_transactiondetails tbody tr', list => list.length), 2);
    assert.ok(await page.$('#customer-transaction-tab:focus'));
    await captureHistory('wallet-recovered');
    console.log('STATE originating till blocked partial delivery, Retry showed 10 from two rows');
  } finally {
    assert.equal((await incoming.deleteOne({ ...arrival, _id: received.insertedId })).deletedCount, 1);
    await customers.updateOne(peer, { $set: { balance: 7, wallet_history: savedCustomer.wallet_history },
      $unset: { _syncMeta: '' } });
  }
  // The issuer subsequently returned to zero. This peer still has no entries.
  await customers.updateOne({ _id: insertedId }, { $set: {
    balance: 0, wallet_history: { entries: 2, highest: String(insertedId) },
  } });
  assert.equal(await db.collection('transaction').countDocuments({ customer_id: insertedId }), 0);
  await page.evaluate(id => hasher.setHash('customerreport/' + id), String(insertedId));
  await page.waitForSelector('#history-mismatch:not([hidden])', {visible: true, timeout: 7500});
  assert.equal(await page.$eval('#history-customer-name', el => el.textContent), name);
  assert.equal(await page.$eval('.transaction_details_wallet', el => el.textContent), '—');
  assert.ok(await page.$(csvButton + '[hidden]'));
  assert.equal(await page.$(view), null);
  await new Promise(resolve => setTimeout(resolve, 500));
  const topLayer = () => page.evaluate(() => {
    const el = document.querySelector('#customer-detail-tab');
    const r = el.getBoundingClientRect();
    return document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      .slice(0, 4).map(node => node.id || node.className || node.tagName);
  });
  console.log('STATE history hit targets', await topLayer());
  await page.waitForFunction(() => {
    const tab = document.querySelector('#customer-detail-tab');
    const r = tab.getBoundingClientRect();
    return tab.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }, {timeout: 7000});
  const contrast = await page.$eval('#history-mismatch', el => {
    const channels = color => color.match(/[0-9.]+/g).map(Number);
    const over = ([r, g, b, alpha = 1], background) =>
      [r, g, b].map((channel, i) => alpha * channel + (1 - alpha) * background[i]);
    const luminance = rgb => rgb.reduce((sum, channel, i) => {
      const c = channel / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
    const label = el.querySelector('lang') || el;
    const layers = [];
    for (let node = label; node; node = node.parentElement) layers.push(channels(getComputedStyle(node).backgroundColor));
    const bg = layers.reduceRight((under, color) => over(color, under), [255, 255, 255]);
    const fg = over(channels(getComputedStyle(label).color), bg);
    const a = luminance(fg), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  console.log('STATE history warning contrast', contrast);
  await capture('wallet-mismatch');
  assert.ok(contrast >= 4.5);
  await page.click('#customer-detail-tab');
  await page.waitForSelector('#customer_detail.active.show', { visible: true, timeout: 4000 });
  await page.click('#customer-transaction-tab');
  await page.waitForSelector('#history-mismatch:not([hidden])', {visible: true, timeout: 5000});
  assert.ok(await page.$(csvButton + '[hidden]'));
  console.log('STATE history mouse round trip passed');
  // A peer snapshot can arrive between reviewing a bill and submitting it.
  const otherWallet = { _id: other.insertedId };
  await customers.updateOne(otherWallet, { $set: { balance: 5 } });
  await page.evaluate(id => hasher.setHash('customerreport/' + id), String(other.insertedId));
  await page.waitForFunction(id => String(PosnicPro.record_id) === id, {timeout: 8000}, String(other.insertedId));
  await page.focus('#customer-closed-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#walletsubmitbutton:enabled', {visible: true, timeout: 8000});
  assert.equal(await page.$$eval('#listpayment input:checked', rows => rows.length), 1);
  const billBox = '#listpayment input';
  const fullyShown = () => page.waitForFunction(() => {
    const pane = document.querySelector('#sale_closed');
    return pane.classList.contains('show') && getComputedStyle(pane).opacity === '1';
  }, {timeout: 8000});
  await fullyShown();
  await page.focus(billBox);
  await page.keyboard.press('Space');
  assert.ok(await page.$('#walletsubmitbutton:disabled'));
  assert.match(await page.$eval('#wallet-remaining', el => el.textContent), /5[.]00$/);
  await page.keyboard.press('Space');
  assert.equal(await page.$eval('#wallet-selected', el => el.textContent.trim()), '₹ 5.00');
  assert.match(await page.$eval('#wallet-remaining', el => el.textContent), /0[.]00$/);
  await capture('wallet-picked');
  // The local ledger has no available credit when the cashier submits.
  await customers.updateOne(otherWallet, { $set: { balance: 0 } });
  const changed = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/sales/salesPaymentClose'),
    {timeout: 12000}).catch(() => null);
  await page.focus('#walletsubmitbutton');
  await page.keyboard.press('Enter');
  const declined = await changed;
  assert.equal(declined?.status(), 409);
  assert.equal((await declined.json()).code, 'WALLET_FUNDS_CHANGED');
  await page.waitForSelector('#wallet-refresh:focus', {timeout: 5000});
  await page.keyboard.press('Enter');
  await page.waitForSelector(billBox + ':focus', {timeout: 7000});
  await page.keyboard.press('Space');
  assert.equal(await page.$(billBox + ':checked'), null);
  assert.ok(await page.$('#walletsubmitbutton:disabled'));
  assert.ok(await page.$('#walletamount:not([hidden])'));
  assert.equal(await page.$eval('#wallet-selected', el => el.textContent), '');
  await capture('wallet-insufficient');
  await customers.updateOne(otherWallet, { $set: { balance: 5 } });
  await page.click('#wallet-refresh');
  await page.waitForSelector(billBox + ':focus', {timeout: 7000});
  assert.equal(await page.$(billBox + ':checked'), null);
  await page.click('#listpayment label strong');
  assert.ok(await page.$('#walletsubmitbutton:enabled'));
  console.log('STATE funds changed 409, keyboard refresh, insufficient funds, explicit reselection');
  await customers.updateOne(otherWallet, { $set: {
    _syncMeta: { src: 'remote' }, wallet_history: { entries: 1, highest: String(other.insertedId) },
  } });
  const customerBefore = await customers.findOne(otherWallet);
  const settlement = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/sales/salesPaymentClose'),
    {timeout: 12000}).catch(() => null);
  await page.focus('#walletsubmitbutton');
  await page.keyboard.press('Enter');
  const refused = await settlement;
  assert.equal(refused?.status(), 409);
  assert.equal((await refused.json()).code, 'WALLET_HISTORY_MISMATCH');
  await page.waitForSelector('#settlement-mismatch:not([hidden])', {visible: true, timeout: 5000});
  assert.ok(await page.$('#walletsubmitbutton:disabled'));
  assert.equal(await page.$('#listpayment input'), null);
  await page.focus('#customer-detail-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#customer_detail.active.show', {visible: true, timeout: 4000});
  await page.focus('#customer-closed-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#settlement-mismatch:not([hidden])', {visible: true, timeout: 5000});
  assert.ok(await page.$('#walletsubmitbutton:disabled'));
  assert.deepEqual(await customers.findOne(otherWallet), customerBefore);
  assert.equal(await db.collection('transaction').countDocuments({customer_id: other.insertedId}), 0);
  await page.waitForFunction(() => {
    const tab = document.querySelector('#sale_closed');
    const warning = tab.querySelector('#settlement-mismatch');
    const box = warning.getBoundingClientRect();
    return tab.classList.contains('show') && getComputedStyle(tab).opacity === '1' &&
      warning.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }, { timeout: 8000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => (document.body.innerText.match(/Wallet history|سجل المحفظة/g) || []).length), 1);
  await capture('wallet-settlement');
  console.log('STATE stale settlement 409, balance 5, no debit, unavailable on reopening');
  console.log('STATE zero-net missing history warned, stale rows removed, balance and export withheld');
  // Multiple pages must never silently extend a payment selection.
  const customerId = next.insertedId;
  await customers.updateOne({ _id: customerId }, { $set: { partial_balance: true } });
  const prefix = 'QA-' + String(customerId).slice(-6) + '-';
  await db.collection('sales').insertMany(Array.from({ length: 56 }, (_, i) => ({
    ...sale, customer_id: customerId, customer_name: 'QA Other',
    sales_id: prefix + String(i + 1).padStart(3, '0') + (i === 55 ? '[A.1]' : ''),
    payment_status: 'Partialy Paid', payment_pending: 1, partial_balance: 79,
    ...(i === 1 ? { currencyCode: 'KWD', currencyDigits: 3, payment_pending: 1.125, partial_balance: 78.875 } : {}),
    ...(i === 2 ? { currencyCode: 'INR', currencyDigits: 3 } : {}),
  })));
  await page.evaluate(id => hasher.setHash('customerreport/' + id), String(customerId));
  await page.waitForFunction(id => String(PosnicPro.record_id) === id, {timeout: 8000}, String(customerId));
  const activate = async selector => {
    await page.focus(selector);
    await page.keyboard.press('Enter');
  };
  const loaded = count => page.waitForFunction(n =>
    document.querySelectorAll('#listpayment input').length === n &&
    document.querySelector('#listpayment').getAttribute('aria-busy') === 'false', {timeout: 8000}, count);
  await activate('#customer-closed-tab');
  await fullyShown();
  await loaded(25);
  assert.equal(await page.$(billBox + ':checked'), null);
  const conflicts = await page.$$eval('#listpayment input:disabled', inputs =>
    inputs.map(input => input.closest('label').textContent));
  assert.equal(conflicts.length, 2);
  assert.ok(conflicts[0].includes('KWD 1.125') && conflicts[0].includes('KWD 78.875'));
  assert.ok(conflicts[1].includes('INR 1.000'));
  await capture('wallet-currencies');
  await page.focus(billBox);
  await page.keyboard.press('Space');
  await activate('#wallet-more');
  await loaded(50);
  assert.equal(await page.$$eval('#listpayment input:checked', rows => rows.length), 1);
  assert.ok(await page.evaluate(() => ['wallet-more', 'walletsubmitbutton'].every(id => {
    const button = document.getElementById(id);
    const rect = button.getBoundingClientRect();
    return rect.bottom < innerHeight && [0.1, 0.9].every(fraction =>
      button.contains(document.elementFromPoint(rect.x + rect.width * fraction, rect.bottom - 5)));
  })), 'Load more and Pay must stay above the footer and floating actions');
  await capture('wallet-page');
  await page.focus('#wallet-query');
  await page.keyboard.type('[a.1]');
  await page.keyboard.press('Enter');
  await loaded(1);
  await page.waitForSelector(billBox + ':focus', {timeout: 4000});
  assert.ok((await page.$eval('#listpayment', el => el.textContent)).includes(prefix + '056[A.1]'));
  await page.keyboard.press('Space');
  assert.equal(await page.$$eval('#wallet-choices button', buttons => buttons.length), 2);
  assert.match(await page.$eval('#wallet-selected', el => el.textContent), /2[.]00$/);
  assert.match(await page.$eval('#wallet-remaining', el => el.textContent), /5[.]00$/);
  await capture('wallet-search');
  await activate('#wallet-choices button');
  assert.match(await page.$eval('#wallet-remaining', el => el.textContent), /6[.]00$/);
  await page.keyboard.press('Escape');
  await loaded(25);
  await fullyShown();
  for (const count of [50, 56]) {
    await activate('#wallet-more');
    await loaded(count);
  }
  assert.ok(await page.$('#wallet-more[hidden]'));
  assert.equal(await page.$$eval(billBox, rows => new Set(rows.map(row => row.value)).size), 56);
  assert.deepEqual(await page.$$eval('#listpayment input:checked', rows => rows.map(row =>
    row.closest('label').querySelector('bdi').textContent)), [prefix + '056[A.1]']);
  assert.equal(await db.collection('sales').countDocuments({
    customer_id: customerId, payment_status: 'Partialy Paid',
  }), 56);
  console.log('STATE 56 bills, literal match, 2 selected, removed first, Escape, 25/50/56, no payment');
  console.log('STATE single linked deposit, private image retrieved on demand, no bytes in list');
  await activate('#customer-transaction-tab');
  const remove = '#view_transactiondetails tbody .wallet-remove';
  await page.waitForSelector(remove, {visible: true, timeout: 8000});
  const dialog = '#delete_transaction_modal';
  await activate(remove);
  await page.waitForSelector(dialog + ' .modal-footer [data-dismiss]:focus', {visible: true, timeout: 5000});
  await page.keyboard.press('Enter');
  await page.waitForSelector(dialog, {hidden: true, timeout: 5000});
  await page.waitForSelector(remove + ':focus', {timeout: 4000});
  assert.ok(await db.collection('transaction').findOne({ _id: entries[0]._id }));
  await activate(remove);
  await page.waitForSelector(dialog + ' .modal-footer [data-dismiss]:focus', {visible: true, timeout: 5000});
  assert.match(await page.$eval(dialog + ' .wallet-removal-summary', el => el.textContent), /7[.]00/);
  await page.waitForFunction(() => {
    const dialog = document.querySelector('#delete_transaction_modal');
    return getComputedStyle(dialog).opacity === '1' && dialog.getAnimations({subtree: true})
      .every(animation => animation.playState !== 'running');
  }, {timeout: 6000});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await capture('wallet-confirm');
  const deletion = page.waitForResponse(r => r.url().includes('/customers/deleteTransaction') &&
    r.request().method() === 'DELETE', {timeout: 10000});
  await page.keyboard.press('Tab');
  assert.ok(await page.$(dialog + ' .modal-footer button[onclick]:focus'));
  await page.keyboard.press('Enter');
  assert.equal((await deletion).status(), 200);
  await page.waitForSelector(remove, {hidden: true, timeout: 8000});
  assert.equal(await db.collection('transaction').findOne({ _id: entries[0]._id }), null);
  assert.equal((await customers.findOne({ _id: customerId })).balance, 0);
  const marker = await db.collection('recycle_bin').findOne({ _id: entries[0]._id });
  assert.equal(marker.document_name, 'transaction');
  assert.deepEqual(Object.keys(marker).sort(), [
    '_id', 'body_discarded', 'branch_id', 'customer_id', 'document_backup_date',
    'document_name', 'license', 'updated_date',
  ]);
  console.log('STATE keyboard cancel retained deposit, confirmed removal 7 to 0, scoped marker without attachment');
  // A wallet settlement without the legacy partial_check flag must still
  // produce one sale-linked debit. A shop owner cannot hard delete the bill.
  const walletId = (await customers.insertOne({
    ...scope, name: 'QA Reversal ' + Date.now(), balance: 5, partial_balance: true,
  })).insertedId;
  const ledger = db.collection('transaction');
  await ledger.insertOne({
    ...scope, customer_id: walletId, sale_id: '', wallet_unit_v1: true, currencyCode: 'INR', currencyDigits: 2,
    type: 'in', amount: 5, updated_date: new Date(), date: new Date(),
  });
  const sales = db.collection('sales');
  const billId = (await sales.insertOne({
    ...sale, customer_id: walletId, customer_name: 'QA Reversal', sales_id: prefix + 'R',
    sales_total: 3, payment_status: 'Partialy Paid', payment_pending: 3, partial_balance: 0,
  })).insertedId;
  await page.evaluate(id => hasher.setHash('customerreport/' + id), String(walletId));
  await page.waitForFunction(id => String(PosnicPro.record_id) === id, {timeout: 8000}, String(walletId));
  await activate('#customer-closed-tab');
  await fullyShown();
  await loaded(1);
  await page.waitForSelector('#walletsubmitbutton:enabled', {visible: true, timeout: 8000});
  assert.equal(await page.$eval('#listpayment input:checked', el => el.value), String(billId));
  assert.match(await page.$eval('#wallet-remaining', el => el.textContent), /2[.]00$/);
  await capture('wallet-reversal');
  const billFilter = { _id: billId, customer_id: walletId };
  await sales.updateOne(billFilter, { $set: { currencyCode: 'USD', currencyDigits: 2 } });
  try {
    const stale = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/sales/salesPaymentClose'),
      {timeout: 12000}).catch(() => null);
    await activate('#walletsubmitbutton');
    const refused = await stale;
    assert.equal(refused?.status(), 409);
    assert.equal((await refused.json()).code, 'WALLET_CURRENCY_CHANGED');
    await page.waitForSelector('#wallet-refresh:focus', {timeout: 5000});
    assert.equal((await sales.findOne(billFilter)).payment_status, 'Partialy Paid');
    assert.equal(await ledger.countDocuments({ sale_id: billId }), 0);
  } finally {
    await sales.updateOne(billFilter, { $unset: { currencyCode: '', currencyDigits: '' } });
  }
  await page.keyboard.press('Enter');
  await page.waitForSelector(billBox + ':focus', {timeout: 7000});
  assert.equal(await page.$(billBox + ':checked'), null);
  await page.keyboard.press('Space');
  console.log('STATE wallet currency 409, no debit, keyboard refresh and reselection');
  const payment = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/sales/salesPaymentClose'),
    {timeout: 12000});
  await activate('#walletsubmitbutton');
  assert.equal((await payment).status(), 200);
  await loaded(0);
  const paid = await sales.findOne({ _id: billId });
  assert.equal(paid.payment_status, 'Paid');
  assert.equal(paid.wallet_settlement.amount, 3);
  assert.equal(paid.wallet_settlement.unit.currencyCode, 'INR');
  const debit = await ledger.findOne({ sale_id: billId });
  assert.equal(String(debit._id), String(billId));
  assert.equal(debit.amount, 3);
  const refusedDelete = await page.evaluate(id => new Promise(resolve => {
    PosnicPro.delete({url: 'sales/delete', quietStatuses: [403], data: JSON.stringify({data: [id]})},
      () => resolve(200), xhr => resolve(xhr.status));
  }), String(billId));
  assert.equal(refusedDelete, 403);
  assert.deepEqual(await sales.findOne({ _id: billId }), paid);
  assert.equal(await ledger.countDocuments({ sale_id: billId }), 1);
  assert.equal((await customers.findOne({ _id: walletId })).balance, 2);
  assert.equal(await db.collection('recycle_bin').countDocuments({ _id: billId }), 0);
  console.log('STATE keyboard paid 3, balance 2, owner deletion refused, original debit and sale retained');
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
  // Only the disposable browser fixture allows a stock-changing sale.
  if (process.argv.includes('--wallet-checkout')) {
    const item = await db.collection('items').findOne({
      ...scope, name: { $in: ['Croissant', 'Cinnamon Roll', 'Danish Pastry', 'Sourdough'] },
      selling_price: { $gt: 2 }, available_quantity: { $gte: 2 }, track_inventory: true,
    }, { sort: { selling_price: 1, _id: 1 } });
    assert.ok(item, 'The synthetic bakery needs a stocked product for the wallet edit test');
    const team = branch.sales_team_enable && await db.collection('settings').findOne({ ...scope, kind: 'sales_team' });
    const seller = team?.people?.find(person => person.active);
    if (team?.mode === 'required') assert.ok(seller?.code);
    const payload = {
      ...(seller && { salesperson_code: seller.code }),
      idempotencyKey: require('node:crypto').randomUUID(),
      customer_id: String(walletId), customer_current_balance: '2', partial_check: 'true',
      wallet_check: 'true', partial_balance: '2', payment_mode: 'Cash', sales_total: item.selling_price,
      items: [{ item_id: String(item._id), item_name: item.name, item_quantity: '1', item_price_total: String(item.selling_price) }],
    };
    const submit = () => page.evaluate(data => new Promise(resolve => {
      PosnicPro.request({ method: 'POST', url: 'sales', data: JSON.stringify(data) },
        result => resolve({ ok: result.type === 'success', message: result.message }),
        xhr => resolve({ ok: false, message: xhr.responseJSON?.message }));
    }), payload);
    const accepted = await submit();
    assert.ok(accepted.ok, accepted.message);
    const replay = await submit();
    assert.ok(replay.ok, replay.message);
    const bills = await sales.find({ ...scope, customer_id: walletId, _id: { $ne: billId } }).toArray();
    assert.equal(bills.length, 1);
    if (seller) assert.equal(bills[0].salesperson_credit.code, seller.code);
    assert.equal(bills[0].wallet_amount, 2);
    assert.equal(bills[0].payment_pending, item.selling_price - 2);
    assert.equal((await customers.findOne({ _id: walletId })).balance, 0);
    const withdrawals = await ledger.find({ ...scope, sale_id: bills[0]._id }).toArray();
    assert.equal(withdrawals.length, 1);
    assert.equal(withdrawals[0].amount, 2);
    assert.equal(withdrawals[0].currencyCode, 'INR');
    assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, item.available_quantity - 1);
    console.log('STATE wallet checkout replay, one bill, one debit, balance zero and one stock movement');
    // Classic hides the wallet checkbox on edit and displays the prior debit.
    const { idempotencyKey, ...edit } = payload;
    const editBill = changes => page.evaluate(({ id, data }) => new Promise(resolve => {
      PosnicPro.request({ method: 'PUT', url: 'sales/' + id, quietStatuses: [400, 409], data: JSON.stringify(data) },
        response => resolve({ ok: response.type === 'success', message: response.message }),
        xhr => resolve({ ok: false, status: xhr.status, message: xhr.responseJSON?.message }));
    }), { id: String(bills[0]._id), data: { ...edit, wallet_check: 'false', customer_current_balance: '0',
      sales_description: 'Keep original wallet payment', ...changes } });
    const edited = await editBill({});
    assert.ok(edited.ok, edited.message);
    const editedBill = await sales.findOne({ _id: bills[0]._id });
    assert.equal(editedBill.wallet_amount, 2);
    assert.equal(editedBill.sales_description, 'Keep original wallet payment');
    assert.equal((await ledger.findOne({ _id: withdrawals[0]._id })).amount, 2);
    for (const change of [{ customer_id: String(next.insertedId) }, { partial_balance: '1' }]) {
      const refusedEdit = await editBill(change);
      assert.equal(refusedEdit.ok, false);
      assert.deepEqual(await sales.findOne({ _id: bills[0]._id }), editedBill);
    }
    assert.equal((await customers.findOne({ _id: walletId })).balance, 0);
    console.log('STATE edit kept debit 2, customer transfer and lower paid amount refused');
    const post = (url, data) => page.evaluate((url, data) => new Promise(resolve => {
      PosnicPro.request({ method: 'POST', url, data: JSON.stringify(data) },
        response => resolve(response.type), xhr => resolve(xhr.status));
    }), url, data);
    const rest = bills[0].payment_pending;
    assert.equal(await post('customers/transaction', { id: String(walletId), amount: rest, type: 'in' }), 'success');
    for (const attempt of ['settlement', 'retry']) {
      assert.equal(await post('sales/salesPaymentClose', {
        id: String(walletId), sales: [{ id: String(bills[0]._id), amount: rest, paidamount: 2 }],
      }), 'success');
      const settled = await sales.findOne({ _id: bills[0]._id });
      const linked = await ledger.find({ ...scope, sale_id: settled._id }).toArray();
      assert.equal(settled.wallet_amount, item.selling_price);
      assert.equal(settled.payment_status, 'Paid');
      assert.equal(linked.length, 1);
      assert.equal(String(linked[0]._id), String(withdrawals[0]._id));
      assert.equal(linked[0].amount, item.selling_price);
      assert.equal((await customers.findOne({ _id: walletId })).balance, 0);
      console.log('STATE wallet', attempt, 'one cumulative debit', linked[0].amount, 'balance zero');
    }
  }
};
