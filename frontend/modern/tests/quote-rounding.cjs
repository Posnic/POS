'use strict';
const assert = require('node:assert/strict');

// Isolated Test Bakery only. No card or provider charge.
exports.exercise = async (
  page,
  {
    db,
    capture,
    invoice = false,
    queue = process.argv.includes('--invoice-queue'),
    productName = 'Croissant',
  },
  session
) => {
  const branch = await db.collection('branches').findOne({ branch_name: 'Test Bakery' });
  assert.equal(String(branch._id), session.branch);
  const scope = { branch_id: branch._id, license: branch.license };
  const items = db.collection('items'),
    ledger = db.collection(invoice ? 'invoices' : 'quotes'),
    sales = db.collection('sales');
  const base = await items.findOne({ ...scope, item_name: productName });
  assert.ok(branch.roundOff);
  const manual = invoice && branch.custom_charges_enable;
  const product = base;
  const taxedBasket = process.argv.includes('--basket-quote-tax');
  if (taxedBasket) {
    assert.ok(process.argv.includes('--classic-quote-only') && process.argv.includes('--basket-quote-discount'));
    await items.updateOne({ ...scope, _id: product._id }, { $set: {
      selling_price: 200, tax: 5, tax_type: 'exclusive', tax_name: 'VAT',
      discount_percentage: 10, discount_amount: 0,
    } });
  }
  const mixed = process.argv.includes('--counter-scripts');
  if (mixed) {
    product.item_name = 'قهوة عربية SKU-14 · தேநீர் · 茉莉花茶 · Croissant';
    assert.equal((await items.updateOne({ ...scope, _id: product._id }, {
      $set: { name: product.item_name, item_name: product.item_name },
    })).modifiedCount, 1);
  }
  assert.ok(product.available_quantity >= 2);
  const wait = (selector) => page.waitForSelector(selector, { visible: true, timeout: 10000 });
  const press = (key) => page.keyboard.press(key);
  const snap =
    capture || ((name) => page.screenshot({ path: process.env.BOARD + '/' + name + '.png' }));
  const change = async (value) => {
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    await page.keyboard.sendCharacter(value);
  };
  await wait('#product-query:focus');
  const click = (selector) => page.click(selector);

  const kind = invoice ? 'invoice' : 'quote';
  const buyer =
    (invoice || process.argv.includes('--quote-unit')) &&
    (
      await db.collection('customers').insertOne({
        ...scope,
        name: 'Rounding QA ' + require('node:crypto').randomUUID().slice(0, 8),
        is_deleted: false,
        creditLimit: 500,
        creditLimitUnit: {
          amount: 500,
          currencyCode: session.currency,
          currencyDigits: session.digits,
        },
        balance: 0,
        status: 'active',
      })
    ).insertedId;
  const post = (draft) =>
    page.evaluate(
      (data) =>
        new Promise((resolve, reject) =>
          window.PosnicPro.post(
            {
              url: data.url,
              data: JSON.stringify(data.payload),
            },
            resolve,
            (xhr) => reject(Error('quotation ' + xhr.status))
          )
        ),
      { url: invoice ? 'sales/keyboard-invoice' : 'sales/keyboard-quotation', payload: draft }
    );
  const classicOnly = process.argv.includes('--classic-quote-only');
  let pdfRecords = classicOnly ? [] : undefined;
  let stock = product.available_quantity;
  for (const [discount, rounding, total, label] of classicOnly ? [] : manual
    ? [[1, 0, 42, 'manual']]
    : [
        [1.8, -0.2, 38, 'down'],
        [1.2, 0.2, 39, 'up'],
      ]) {
    const draft = {
      expectedUser: session.user,
      expectedBranch: session.branch,
      register_id: session.registerId,
      currency: session.currency,
      digits: session.digits,
      items: [{ item_id: String(product._id), item_quantity: 1 }],
      customer_id: invoice ? String(buyer) : '',
      ...(invoice && branch.sales_team_enable && { salesperson_code: 'S014' }),
      extra_discount_type: 'price',
      extra_discount: discount,
      ...(manual && { charges: [{ name: 'Rounding', amount: 3, taxed: false }] }),
      action: 'review',
    };
    const preview = await post(draft);
    assert.equal(preview.total, total, JSON.stringify(preview));
    if (process.argv.includes(invoice ? '--invoice-unit' : '--quote-unit') && label === 'down') {
      const key = { ...scope, _id: product._id };
      await items.updateOne(key, { $set: { unit: 'Tray' } });
      await assert.rejects(
        post({
          ...draft,
          action: 'save',
          key: require('node:crypto').randomUUID(),
          revision: preview.revision,
        }),
        /quotation 409/
      );
      assert.equal(await ledger.countDocuments(scope), 0);
      await items.updateOne(key, { $set: { unit: product.unit } });
      console.log('STATE stale unit refused before draft save');
    }
    if (!invoice && process.argv.includes('--quote-unit') && label === 'down') {
      const named = { ...draft, customer_id: String(buyer), extra_discount: 0 };
      const review = await post(named);
      assert.equal(review.total, 40);
      const ref = await post({
        ...named,
        action: 'save',
        key: require('node:crypto').randomUUID(),
        revision: review.revision,
      });
      const endpoint = (url) =>
        page.evaluate(
          (url) =>
            new Promise((resolve) =>
              window.PosnicPro.post(
                { url, data: '{}', quietStatuses: [400, 409] },
                (body) => resolve({ status: 200, id: body.data?.id }),
                (xhr) => resolve({ status: xhr.status, message: xhr.responseJSON?.message })
              )
            ),
          url
        );
      const preview = (kind, id, previewRevision, extra = {}) =>
        page.evaluate(
          (data) =>
            new Promise((resolve) =>
              window.PosnicPro.get(
                { url: 'sales/keyboard-preview', data, quietStatuses: [400, 403, 409] },
                (body) => resolve({ status: 200, body }),
                (xhr) => resolve({ status: xhr.status })
              )
            ),
          {
            register_id: session.registerId, paged: 'true', kind, id,
            expectedBranch: session.branch, expectedUser: session.user,
            ...(previewRevision !== undefined ? { previewRevision } : {}),
            ...extra,
          }
        );
      const reviewPreview = async (kind, id) => {
        const { body, status } = await preview(kind, id);
        assert.equal(status, 200);
        assert.match(body.previewRevision, /^[a-f0-9]{64}$/);
        assert.equal(body.paperRevision, undefined);
        const fresh = await preview(kind, id, body.previewRevision);
        assert.equal(fresh.status, 200);
        assert.deepEqual(fresh.body.items, body.items);
        assert.equal(fresh.body.items[0].unit, 'Pc');
        assert.equal(fresh.body.total, 40);
        assert.equal(fresh.body.currencyCode, session.currency);
        assert.equal(fresh.body.currencyDigits, session.digits);
        for (const field of ['customer_phone', 'customer_email', 'customer_address', 'payments',
          'paper', 'saleRevision', 'issueReview', 'receipts', 'counter_revision', 'discountNote'])
          assert.ok(!Object.hasOwn(fresh.body, field), field);
        return body.previewRevision;
      };
      const quoteVersion = await reviewPreview('quotes', ref.id);
      assert.equal((await preview('quotes', ref.id, 'invalid')).status, 400);
      assert.equal((await preview('quotes', undefined, quoteVersion)).status, 400);
      assert.equal((await preview('quotes', ref.id, quoteVersion, { expectedUser: 'changed' })).status, 409);
      // Only the isolated Test Bakery fixture changes currency. Restore the
      // exact branch fields before exercising the normal issue/retry flow.
      const branches = db.collection('branches');
      const filter = { _id: branch._id, branch_name: 'Test Bakery' };
      const previous = await branches.findOne(filter);
      const other = session.currency === 'USD' ? 'EUR' : 'USD';
      try {
        await branches.updateOne(filter, { $set: { currencyCode: other, currencyDigits: 2 } });
        const refused = await endpoint('invoices/from-quote/' + ref.id);
        assert.equal(refused.status, 400);
        assert.match(refused.message, /currency/);
        assert.equal(await db.collection('invoices').countDocuments(scope), 0);
        const original = await ledger.findOne({ ...scope, quote_id: ref.number });
        assert.equal(original.currencyCode, session.currency);
        assert.equal(original.currencyDigits, session.digits);
        assert.ok(!original.invoice_id && !original.sale_pending);
        console.log('STATE currency change refused before invoice creation, original quote intact');
      } finally {
        const restore = {};
        for (const field of ['currencyCode', 'currencyDigits']) {
          const op = Object.hasOwn(previous, field) ? '$set' : '$unset';
          (restore[op] ||= {})[field] = op === '$set' ? previous[field] : '';
        }
        await branches.updateOne(filter, restore);
      }
      const converted = await endpoint('invoices/from-quote/' + ref.id);
      assert.equal(converted.status, 200, JSON.stringify(converted));
      const saved = await db
        .collection('invoices')
        .findOne({ ...scope, source_quote_number: ref.number });
      assert.equal(String(saved?._id), converted.id);
      assert.deepEqual(saved.counter_units, [{ item_id: String(product._id), unit: 'Pc' }]);
      const key = { ...scope, _id: product._id };
      if (process.argv.includes('--document-pdf'))
        pdfRecords = [
          ['quotes', ref.id],
          ['invoices', converted.id],
        ];
      assert.equal((await preview('quotes', ref.id, quoteVersion)).status, 409);
      const draftVersion = await reviewPreview('invoices', converted.id);
      assert.equal((await preview('invoices', converted.id, quoteVersion)).status, 409);
      const issue = 'invoices/' + converted.id + '/issue';
      await items.updateOne(key, { $set: { unit: 'Tray' } });
      const changed = await endpoint(issue);
      assert.equal(changed.status, 400, JSON.stringify(changed));
      assert.match(changed.message, /selling unit/);
      assert.equal(await sales.countDocuments({ ...scope, source_invoice_id: saved._id }), 0);
      assert.equal((await items.findOne(key)).available_quantity, stock);
      await items.updateOne(key, { $set: { unit: product.unit } });
      for (let n = 0; n < 2; n++) {
        const result = await endpoint(issue);
        assert.equal(result.status, 200, JSON.stringify(result));
      }
      assert.equal((await preview('invoices', converted.id, draftVersion)).status, 409);
      const issuedVersion = await reviewPreview('invoices', converted.id);
      assert.notEqual(issuedVersion, draftVersion);
      console.log('STATE fresh preview accepted, converted quotation and issued draft revisions refused');
      assert.equal(await sales.countDocuments({ ...scope, source_invoice_id: saved._id }), 1);
      assert.equal((await items.findOne(key)).available_quantity, --stock);
      console.log(
        'STATE converted quote retained unit, refused tray and issued one piece across retry'
      );
    }
    const issued = await post({
      ...draft,
      action: 'save',
      key: require('node:crypto').randomUUID(),
      revision: preview.revision,
    });
    const doc = await ledger.findOne({ ...scope, [kind + '_id']: issued.number });
    assert.equal(doc.total, total);
    if (invoice && process.argv.includes('--invoice-unit') && label === 'down') {
      const issue = () =>
        page.evaluate(
          (data) =>
            new Promise((resolve) =>
              window.PosnicPro.post(
                {
                  url: 'sales/keyboard-invoice',
                  data: JSON.stringify(data),
                  quietStatuses: [409],
                },
                () => resolve(200),
                (xhr) => resolve([xhr.status, xhr.responseJSON?.code])
              )
            ),
          {
            expectedUser: session.user,
            expectedBranch: session.branch,
            register_id: session.registerId,
            currency: session.currency,
            digits: session.digits,
            action: 'issue',
            id: String(doc._id),
            confirm: true,
            reviewedAt: doc.updated_date.toISOString(),
            reviewedTotal: doc.total,
          }
        );
      const key = { ...scope, _id: product._id };
      assert.equal(product.unit, 'Pc');
      assert.deepEqual(doc.counter_units, [{ item_id: String(product._id), unit: product.unit }]);
      for (const [unit, measured] of [
        ['kg', true],
        ['Tray', false],
      ]) {
        await items.updateOne(key, { $set: { unit, item_weight_machine_based: measured } });
        const status = await issue();
        console.log('STATE invoice changed unit', unit, status);
        assert.deepEqual(status, [409, 'INVOICE_UNIT']);
        const current = await ledger.findOne({ ...scope, _id: doc._id });
        assert.equal(current.status, 'draft');
        assert.ok(!current.issue_attempts?.length);
        assert.equal(await sales.countDocuments({ ...scope, source_invoice_id: doc._id }), 0);
        assert.equal((await items.findOne(key)).available_quantity, stock);
      }
      await items.updateOne(key, {
        $set: { unit: product.unit, item_weight_machine_based: false },
      });
      // Mutate only the isolated fixture after the real claim, before stock booking.
      const repo = require('../../../api/src/repositories/invoice.repository').prototype;
      const begin = repo.beginIssue;
      let claimed = false;
      try {
        repo.beginIssue = async function (invoice, ...args) {
          const attempt = await begin.call(this, invoice, ...args);
          if (attempt && String(invoice._id) === String(doc._id)) {
            claimed = true;
            await items.updateOne(key, { $set: { unit: 'Tray' } });
          }
          return attempt;
        };
        assert.deepEqual(await issue(), [409, 'INVOICE_UNIT']);
        assert.ok(claimed);
        const current = await ledger.findOne({ ...scope, _id: doc._id });
        assert.equal(current.status, 'draft');
        assert.ok(!current.issue_attempts?.length);
        assert.equal(await sales.countDocuments({ ...scope, source_invoice_id: doc._id }), 0);
        assert.equal((await items.findOne(key)).available_quantity, stock);
        console.log('STATE unit changed during issue, claim released, stock unchanged');
      } finally {
        repo.beginIssue = begin;
        await items.updateOne(key, { $set: { unit: product.unit } });
      }
    }
    // Give the two synthetic drafts consecutive calendar labels in the issuing branch.
    if (invoice && !manual) {
      const today = new Intl.DateTimeFormat('sv-SE', {
        timeZone: session.invoiceAccess.zone,
      }).format(new Date());
      const due = new Date(today + 'T00:00:00Z');
      if (label === 'up') due.setUTCDate(due.getUTCDate() - 1);
      const seeded = await ledger.updateOne(
        { ...scope, _id: doc._id, status: 'draft' },
        { $set: { due_date: due } }
      );
      assert.equal(seeded.matchedCount, 1);
    }
    if (mixed) assert.equal(doc.items[0].item_name, product.item_name);
    assert.equal(doc.charges.length, 1);
    assert.equal(doc.charges[0].source, manual ? 'manual' : 'rounding');
    assert.equal(doc.charges[0].computed * doc.charges[0].sign, manual ? 3 : rounding);
    try {
      if (branch.sales_team_enable && !(await page.$('.seller-trigger.assigned'))) {
        await click('.seller-trigger');
        await wait('.seller-options [role=option]');
        await press('Enter');
        await wait('.seller-trigger.assigned');
      }
      if (!(await page.$('.kb-extra[open]'))) await click('.kb-extra summary');
      await wait('#saved-' + kind + 's');
      await click('#saved-' + kind + 's');
      await wait('#' + kind + '-browser .qb-rows button');
      async function open(number) {
        await wait('#' + kind + '-query');
        await page.focus('#' + kind + '-query');
        await change(number);
        await page.waitForFunction(
          ([n, kind]) =>
            document.querySelector('#' + kind + '-browser .qb-rows')?.innerText.includes(n) &&
            document.querySelectorAll('#' + kind + '-browser .qb-rows button').length === 1,
          { timeout: 8000 },
          [number, kind]
        );
        await click('#' + kind + '-browser .qb-rows button');
        await wait('#' + kind + '-browser .qb-detail');
      }

      if (!invoice && label === 'down' && process.argv.includes('--legacy-quote')) {
        const offer = { ...scope, _id: doc._id };
        try {
          await ledger.updateOne(offer, { $unset: { currencyCode: '', currencyDigits: '' } });
          const legacy = await ledger.findOne(offer);
          await open(issued.number);
          await wait('#quote-browser .qb-detail p[role=status]');
          const message = await page.$eval('#quote-browser .qb-detail', el => el.innerText);
          assert.match(message, /No currency was recorded/);
          assert.match(message, /new quotation at current prices/);
          assert.ok(!message.includes(session.currency));
          assert.equal(await page.$('#quote-to-sale'), null);
          await wait('#quote-preview-pdf');
          await snap('legacy-quote');
          await press('Escape');
          await wait('#quote-browser .qb-rows button');
          assert.deepEqual(await ledger.findOne(offer), legacy);
          assert.equal(await sales.countDocuments({ ...scope, source_quote_id: doc._id }), 0);
          console.log('STATE legacy quote readable with preview, no conversion or mutation');
        } finally {
          await ledger.updateOne(offer, { $set: {
            currencyCode: doc.currencyCode, currencyDigits: doc.currencyDigits,
          } });
        }
      }
      await open(issued.number);
      if (process.argv.includes('--counter-sheet')) {
        const button = '#' + kind + '-preview-pdf';
        await wait(button);
        await page.focus(button);
        await press('Enter');
        await wait('#invoice-paper[open] canvas');
        const accessible = await page.$eval('#invoice-paper canvas', el => el.getAttribute('aria-label'));
        assert.ok(accessible.includes(issued.number) && accessible.includes('Croissant'), accessible);
        assert.ok(accessible.includes(total.toFixed(2)), accessible);
        if (mixed) {
          for (const part of ['قهوة عربية', 'SKU-14', 'தேநீர்', '茉莉花茶'])
            assert.ok(accessible.includes(part), accessible);
          assert.equal((await page.accessibility.snapshot({
            root: await page.$('#invoice-paper canvas'), interestingOnly: false,
          })).name, accessible);
        }
        assert.equal(await page.$('#invoice-paper footer, #invoice-preview-message, #quote-preview-message'), null);
        await snap('sheet-' + label);
        await press('Escape');
        await wait(button + ':focus');
        console.log('STATE reviewed counter sheet and returned to trigger',kind,label);
      }

      if (invoice) {
        await wait('#invoice-issue');
        if (process.argv.includes('--invoice-unit'))
          assert.match(
            await page.$eval('#invoice-browser .qb-detail', (el) => el.innerText),
            /Croissant · Pc/
          );
        if (process.argv.includes('--invoice-unit') && label === 'down') {
          await items.updateOne({ ...scope, _id: product._id }, { $set: { unit: 'Tray' } });
          await click('#invoice-issue');
          await wait('#invoice-cancel-issue:focus');
          await press('Tab');
          await wait('#invoice-confirm-issue:focus');
          await press('Enter');
          await wait('#invoice-retry:focus');
          assert.match(
            await page.$eval('#invoice-browser [role=alert]', (el) => el.innerText),
            /Selling unit changed/
          );
          await snap('invoice-unit-review');
          assert.equal(await sales.countDocuments({ ...scope, source_invoice_id: doc._id }), 0);
          await items.updateOne({ ...scope, _id: product._id }, { $set: { unit: product.unit } });
          await press('Enter');
          await wait('#invoice-issue');
        }
        await click('#invoice-issue');
        await wait('#invoice-cancel-issue:focus');
        await snap('confirm-' + label);
        await press('Tab');
        await wait('#invoice-confirm-issue:focus');
        await press('Enter');
        await wait('#invoice-browser h2:focus');
        await wait('#invoice-browser .qb-detail dl');
        if (!manual) {
          const state = await page.$eval('#invoice-browser .qb-detail', (el) => el.innerText);
          const overdue = await page.evaluate(
            (data) =>
              new Promise((resolve, reject) =>
                window.PosnicPro.get(
                  {
                    url: 'sales/keyboard-preview',
                    data,
                  },
                  (result) => resolve(result.rows.map((row) => row.number)),
                  (xhr) => reject(Error(String(xhr.status)))
                )
              ),
            {
              kind: 'invoices',
              register_id: session.registerId,
              expectedUser: session.user,
              expectedBranch: session.branch,
              status: 'overdue',
              search: issued.number,
            }
          );
          assert.equal(overdue.includes(issued.number), label === 'up');
          assert.match(
            state,
            label === 'up' ? /Overdue|தவணை மீறியது/ : /Due date|செலுத்த வேண்டிய தேதி/
          );
          console.log(
            'STATE invoice branch date',
            session.invoiceAccess.zone,
            label === 'up' ? 'overdue yesterday' : 'due today'
          );
        }
        await snap('issued-' + label);
        const saved = await ledger.findOne({ ...scope, _id: doc._id });
        assert.deepEqual([saved.status, saved.balance], ['unpaid', total]);
        if (process.argv.includes('--counter-sheet') && label === 'down') {
          const button = '#invoice-preview-pdf';
          const record = { ...scope, _id: doc._id };
          // Simulate a concurrent change only in the isolated invoice mirror.
          // No collection or payment command may result from opening preview.
          const changed = await ledger.updateOne({ ...record, balance: total }, { $set: { balance: total - 1 } });
          assert.equal(changed.modifiedCount, 1);
          try {
            await click(button);
            await wait('#invoice-retry:focus');
            assert.equal(await page.$('#invoice-paper[open], #invoice-receive'), null);
            await snap('sheet-changed');
          } finally {
            const restored = await ledger.updateOne({ ...record, balance: total - 1 }, { $set: { balance: total } });
            assert.equal(restored.modifiedCount, 1);
          }
          await press('Enter');
          await wait(button);
          await page.focus(button);
          await press('Enter');
          await wait('#invoice-paper[open] canvas');
          const text = await page.$eval('#invoice-paper canvas', el => el.getAttribute('aria-label'));
          assert.ok(text.includes('INR ' + total.toFixed(2)) && text.includes('INR 0.00'), text);
          await snap('sheet-issued');
          const checkFrame = () => page.$eval('#invoice-paper', el => {
            const frame = el.querySelector('section');
            const bounds = el.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight &&
              el.scrollWidth <= el.clientWidth + 1 && frame.clientHeight >= 140 &&
              frame.scrollWidth <= frame.clientWidth + 1 &&
              Math.abs(frame.querySelector('canvas').clientWidth - frame.clientWidth) <= 1 &&
              frame.querySelector('canvas').clientHeight > frame.clientWidth;
          });
          assert.ok(await checkFrame());
          if (!capture) {
            const before = page.viewport();
            await page.setViewport({ width: 360, height: 740 });
            await snap('sheet-phone');
            assert.ok(await checkFrame());
            await page.select('#invoice-paper select', '200');
            assert.ok(await page.$eval('#invoice-paper section', el =>
              el.scrollWidth > el.clientWidth * 1.9 && el.scrollHeight > el.clientHeight));
            await snap('sheet-phone-zoom');
            await page.select('#invoice-paper select', '100');
            await page.setViewport(before);
          }
          await page.select('#invoice-paper select', '200');
          assert.ok(await page.$eval('#invoice-paper section', el => el.scrollWidth > el.clientWidth * 1.9));
          await page.focus('#invoice-paper section');
          await press('End');
          await press('Escape');
          await wait(button + ':focus');
          console.log('STATE refused changed balance, reloaded issued invoice and returned to preview trigger');
        }
        const posted = await sales.find({ ...scope, source_invoice_id: doc._id }).toArray();
        assert.equal(posted.length, 1);
        const sale = posted[0];
        assert.deepEqual(
          [
            sale.items.length,
            sale.round_off,
            sale.sale_extra_discount,
            sale.sales_total,
            sale.payment_pending,
          ],
          [manual ? 2 : 1, rounding, discount, total, total]
        );
        assert.equal(String(sale.customer_id), String(buyer));
        if (branch.sales_team_enable) assert.equal(sale.salesperson_credit.code, 'S014');
        assert.equal((await items.findOne({ _id: product._id })).available_quantity, --stock);
        if (label === 'down') {
          if (!capture) await page.setViewport({ width: 360, height: 740 });
          const start = async () => {
            await wait('#invoice-receive');
            await page.focus('#invoice-receive');
            await press('Enter');
            await wait('#invoice-received:focus');
          };
          const remaining = () => page.$eval('#invoice-remaining', (el) => el.value);
          const confirm = async () => {
            await press('Tab');
            await wait('#invoice-confirm:focus');
            await press('Enter');
          };
          await start();
          assert.match(await remaining(), /0\.00/);
          await change('39');
          assert.equal(await remaining(), '—');
          await press('Enter');
          await wait('#invoice-received[aria-invalid=true]');
          await change('10.25');
          assert.match(await remaining(), /27\.75/);
          await press('Tab');
          await press('Tab');
          await wait('#invoice-reference:focus');
          await page.keyboard.type('QA-1025');
          const visibleInDetail = (selector) =>
            page.$eval(selector, (el) => {
              const detail = el.closest('.qb-detail');
              const bounds = detail.getBoundingClientRect();
              const field = el.getBoundingClientRect();
              return (
                field.top >= bounds.top - 1 &&
                field.bottom <= bounds.bottom + 1 &&
                detail.scrollWidth <= detail.clientWidth + 1
              );
            });
          assert.ok(await visibleInDetail('#invoice-browser .qb-detail > strong'));
          assert.ok(await visibleInDetail('#invoice-review'));
          await snap('collect');
          await press('Enter');
          await wait('#invoice-revise:focus');
          assert.ok(await visibleInDetail('#invoice-confirm'));
          await snap('review');
          await press('Escape');
          await wait('#invoice-received:focus');
          assert.equal(await page.$eval('#invoice-reference', (el) => el.value), 'QA-1025');
          assert.match(await remaining(), /27\.75/);
          await press('Enter');
          await wait('#invoice-revise:focus');
          await confirm();
          await wait('#invoice-receive');
          const partial = await ledger.findOne({ ...scope, _id: doc._id });
          assert.deepEqual(
            [partial.status, partial.paid_amount, partial.balance, partial.payment_revision],
            ['partial', 10.25, 27.75, 1]
          );
          const history = '#invoice-browser .invoice-receipts';
          await wait(history + ' summary');
          assert.equal(await page.$(history + '[open]'), null);
          await snap('partial');
          assert.ok(await visibleInDetail('#invoice-browser .qb-detail dl dd:last-child'));
          await press('Escape');
          await wait('#invoice-browser .qb-rows button:focus');
          const row = '#invoice-browser .qb-rows button';
          assert.match(await page.$eval(row + ' strong', (el) => el.innerText), /27\.75/);
          assert.match(await page.$eval(row + ' b', (el) => el.innerText), /38\.00/);
          assert.match(await page.$eval(row, (el) => el.innerText), /Today|இன்று/);
          await snap('due-list');
          await page.focus('#invoice-browser form summary');
          await press('Enter');
          await press('Tab');
          await wait('#invoice-browser select[name=state]:focus');
          await press('End');
          const chip = '#invoice-browser .qb-applied [data-field=state]';
          await page.keyboard.down('Shift');
          await press('Tab');
          await page.keyboard.up('Shift');
          await wait('#invoice-browser form summary:focus');
          await press('Enter');
          await wait(chip);
          await page.focus('#invoice-query');
          await press('ArrowDown');
          await wait(row + ':focus');
          assert.equal(
            await page.$eval('#invoice-browser select[name=state]', (el) => el.value),
            'due_today'
          );
          assert.ok(await page.$eval(row, (el) => el.scrollWidth <= el.clientWidth + 1));
          await snap('due-filter');
          if (queue) {
            // Only the original invoice is payable. Additional synthetic rows
            // exercise paging without issuing ten sales or changing stock.
            assert.match(partial.customer_name, /^Rounding QA /);
            const others = Array.from({ length: 10 }, (_, i) => ({
              ...scope,
              invoice_id: 'QA-QUEUE-' + partial.customer_name.slice(-8) + '-' + i,
              customer_name: partial.customer_name,
              currencyCode: partial.currencyCode,
              currencyDigits: partial.currencyDigits,
              status: 'unpaid',
              due_date: partial.due_date,
              created_date: new Date(+partial.created_date + 1000 + i),
              balance: 10 + i,
              total: 10 + i,
              paid_amount: 0,
              items: [],
            }));
            await ledger.insertMany(others);
            await page.focus('#invoice-query');
            await change(partial.customer_name);
            await page.waitForFunction((s) => document.querySelectorAll(s).length === 10, {}, row);
            // Delay an actual page response until after a new search. It must
            // not steal focus or replace the new results with the old page.
            await page.evaluate(() => {
              const client = window.PosnicPro,
                get = client.get;
              client.get = function (options, done, fail) {
                if (options.data?.kind !== 'invoices' || options.data.page !== 2)
                  return get.apply(this, arguments);
                client.get = get;
                return get.call(
                  this,
                  options,
                  (result) => {
                    window.releaseInvoicePage = () => done(result);
                  },
                  fail
                );
              };
            });
            await press('PageDown');
            await page.waitForFunction(() => typeof window.releaseInvoicePage === 'function', {
              timeout: 8000,
            });
            const first = others[9].invoice_id;
            await change(first);
            await page.waitForFunction(
              (s, ref) => document.querySelector(s + ' bdi')?.textContent === ref,
              {},
              row,
              first
            );
            await page.evaluate(async () => {
              window.releaseInvoicePage();
              delete window.releaseInvoicePage;
              await new Promise((resolve) => setTimeout(resolve, 0));
            });
            assert.equal(await page.$eval(row + ' bdi', (el) => el.textContent), first);
            assert.ok(await page.$('#invoice-query:focus'));
            assert.equal(await page.$(row + ' b'), null);
            await change(partial.customer_name);
            await page.waitForFunction((s) => document.querySelectorAll(s).length === 10, {}, row);
            await press('PageDown');
            await wait(row + ':focus');
            assert.equal(await page.$eval(row + ' bdi', (el) => el.textContent), issued.number);
            await snap('last-bill');
          }
          await press('Enter');
          await wait('#invoice-receive');
          await start();
          await press('Escape');
          await wait('#invoice-receive:focus');
          await start();
          await press('Enter');
          await wait('#invoice-revise:focus');
          // Drop only the successful reply, then check the existing request.
          await page.evaluate(() => {
            const client = window.PosnicPro,
              post = client.post;
            client.post = function (options, done, fail) {
              if (options.url !== 'sales/keyboard-invoice') return post.apply(this, arguments);
              client.post = post;
              return post.call(this, options, () => fail({ status: 0 }), fail);
            };
          });
          await confirm();
          await wait('#invoice-retry:focus');
          const context = await page.evaluate(
            () => document.querySelector('#invoice-browser [role=status]').innerText
          );
          assert.match(context, /Rounding QA/);
          assert.match(context, /27\.75/);
          await snap('recovery');
          const check = page.waitForRequest(
            (r) => new URL(r.url()).pathname === '/sales/keyboard-invoice' && r.method() === 'POST'
          );
          await press('Enter');
          const request = JSON.parse((await check).postData());
          assert.equal(request.action, 'check-payment');
          assert.equal(request.amount, undefined);
          await wait('#invoice-browser h2:focus');
          await wait('#invoice-browser .qb-detail dl');
          assert.equal(await page.$('#invoice-receive'), null);
          const paid = await ledger.findOne({ ...scope, _id: doc._id });
          assert.deepEqual(
            [paid.status, paid.paid_amount, paid.balance, paid.payment_revision],
            ['paid', 38, 0, 2]
          );
          const postedSale = await sales.findOne({ ...scope, _id: sale._id });
          assert.equal(postedSale.payment_pending, 0);
          assert.equal((await items.findOne({ _id: product._id })).available_quantity, stock);
          await press('Escape');
          if (queue) {
            await wait(row + ':last-child:focus');
            assert.equal(await page.$$eval(row, (els) => els.length), 10);
            assert.equal(
              await page.$eval(row + ':focus bdi', (el) => el.textContent),
              'QA-QUEUE-' + partial.customer_name.slice(-8) + '-0'
            );
            assert.equal(
              await page.$eval('#invoice-query', (el) => el.value),
              partial.customer_name
            );
            assert.equal(
              await page.$eval('#invoice-browser select[name=state]', (el) => el.value),
              'due_today'
            );
            assert.ok(
              await page.$eval(row + ':focus', (el) => {
                const area = el.parentElement.getBoundingClientRect(),
                  box = el.getBoundingClientRect();
                return box.top >= area.top - 1 && box.bottom <= area.bottom + 1;
              })
            );
            if (capture) {
              const columns = await page.$eval(row + ':focus', (el) =>
                ['bdi', 'span', 'small:last-child', 'strong'].map(
                  (s) => el.querySelector(':scope > ' + s).getBoundingClientRect().left
                )
              );
              assert.ok(
                columns.every((x, i) => i === 0 || x > columns[i - 1]),
                JSON.stringify(columns)
              );
            }
            await snap('queue-return');
            await page.focus('#invoice-query');
            await change(issued.number);
          } else {
            await wait('#invoice-query:focus');
            assert.equal(await page.$(row), null);
          }
          await page.focus(chip);
          await press('Enter');
          await wait(row);
          assert.equal(await page.$eval('#invoice-query', (el) => el.value), issued.number);
          await press('ArrowDown');
          await wait(row + ':focus');
          await press('Enter');
          await wait(history + ' summary');
          await page.focus(history + ' summary');
          await press('Enter');
          await wait(history + '[open] time');
          const rows = await page.$$eval(history + ' li', (items) =>
            items.map((item) => item.innerText)
          );
          assert.equal(rows.length, 2);
          assert.match(rows[0], /27\.75/);
          assert.match(rows[1], /10\.25/);
          assert.doesNotMatch(rows.join(' '), /QA-1025|undefined|Invalid Date/);
          await page.$eval(history, (el) => el.scrollIntoView({ block: 'nearest' }));
          await snap('paid');
          await press('Space');
          await wait(history + ':not([open]) summary');
          console.log('STATE invoice paid 10.25 + 27.75, recovered by status, two payments');
          if (!capture) await page.setViewport({ width: 1366, height: 768 });
        }
        await click('#invoice-browser .qb-head button:last-child');
        await page.waitForSelector('#invoice-browser:not([open])');
        console.log(
          'STATE invoice rounding',
          label,
          rounding,
          total,
          manual ? 'manual fee preserved' : 'single item and correct outstanding'
        );
        continue;
      }
      if (process.argv.includes('--quote-unit') && label === 'down') {
        const key = { ...scope, _id: product._id };
        await items.updateOne(key, { $set: { unit: 'Tray' } });
        await wait('#quote-to-sale');
        await click('#quote-to-sale');
        await wait('#cash[open], #quote-retry:focus');
        await snap('stale-unit');
        assert.equal((await page.$('#cash[open]')) !== null, false, 'Changed unit reached payment');
        assert.match(
          await page.$eval('#quote-browser [role=alert]', (el) => el.innerText),
          /Selling unit changed/
        );
        assert.deepEqual(doc.counter_units, [{ item_id: String(product._id), unit: 'Pc' }]);
        assert.equal((await items.findOne(key)).available_quantity, stock);
        assert.equal(await sales.countDocuments({ ...scope, source_quote_id: doc._id }), 0);
        await items.updateOne(key, { $set: { unit: product.unit } });
        await press('Enter');
        await wait('#quote-to-sale');
        assert.match(
          await page.$eval('#quote-browser .qb-detail', (el) => el.innerText),
          /Croissant · Pc/
        );
        console.log('STATE changed quote unit refused before cash, returned to saved piece');
      }
      await wait('#quote-to-sale');
      await snap('quote-' + label);
      await click('#quote-to-sale');
      await wait('#cash[open]');
      await snap('payment-' + label);
      const text = await page.$eval('#cash', (el) => el.innerText);
      assert.equal(text.split('0.20').length - 1, 1, text);
      await wait('#confirm:enabled');
      await click('#confirm');
      await wait('#product-query:focus');
      const bills = await sales.find({ ...scope, source_quote_id: doc._id }).toArray();
      assert.equal(bills.length, 1);
      const bill = bills[0];
      assert.deepEqual(
        [bill.sales_total, bill.round_off, bill.sale_extra_discount],
        [total, rounding, discount]
      );
      assert.equal(bill.charges?.length || 0, 0);
      assert.equal((await items.findOne({ _id: product._id })).available_quantity, --stock);
      await press('F7');
      await wait('.sandbox-receipt[open]');
      await snap('slip-' + label);
      assert.equal(
        (await page.$eval('.sandbox-receipt', (el) => el.innerText)).split('0.20').length - 1,
        1
      );
      await press('Escape');
      await wait('#product-query:focus');
      console.log('STATE quote rounding', label, rounding, total, 'without manual charges');
    } catch (error) {
      await snap('problem');
      console.log('STATE visible', await page.evaluate(() => document.body.innerText.slice(-490)));
      throw error;
    }
  }
  if (pdfRecords) {
    // Exercise the operator's route out of Keyboard after the last receipt.
    const keys = process.argv.includes('--classic-keys');
    if (keys) {
      await page.keyboard.down('Alt');
      try {
        await press('a');
      } finally {
        await page.keyboard.up('Alt');
      }
      await wait('.kb-extra[open]');
      await press('End');
      await wait('#classic:focus');
    } else {
      await click('.kb-extra summary');
    }
    await wait('.kb-extra[open] #classic:enabled');
    await snap('classic-return');
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }),
      keys ? press('Enter') : click('#classic'),
    ]);
    assert.equal(new URL(page.url()).hash, '#/sales/new');
    console.log(
      'STATE document dashboard',
      await page.evaluate(() => [
        location.pathname,
        !!window.PosnicPro?.quotes,
        !!window.PosnicPro?.invoices,
        !!window.PosnicPro?.lazy,
      ])
    );
    await page.waitForFunction(
      () =>
        location.pathname.endsWith('dashboard.html') &&
        window.PosnicPro?.quotes?._buildPdf &&
        typeof window.PosnicPro?.invoices?._pdfOpts === 'function',
      { timeout: process.argv.some(flag => ['--quote-refresh-after-loss', '--basket-quote-recovery'].includes(flag)) ? 45000 : 15000 }
    );
    await wait('#sales_new_item_name');
    await snap('classic-sale');
    if (process.argv.includes('--basket-quote-recovery')) {
      const count = await ledger.countDocuments(scope);
      const add = async () => {
        const tile = await page.waitForFunction(name => [...document.querySelectorAll('.wsk-cp')]
          .find(el => el.offsetWidth && el.innerText.includes(name)), { timeout: 20000 }, productName);
        await tile.asElement().click();
        await wait('#sales_new_items_tbody tr[id^="touch_row_"]');
      };
      const cart = () => page.evaluate(() => window.PosnicPro.quotes._basketQuote().items);
      await add();
      const first = await cart();
      assert.equal(first.length, 1);
      const issueUI = invoice && process.argv.includes('--classic-issue-ui');
      const money = process.argv.includes('--basket-quote-money');
      const discounted = process.argv.includes('--basket-quote-discount');
      if (money) {
        await wait('#sale_add_charge');
        await page.focus('#sale_add_charge');
        await press('Enter');
        await wait('#sale_charge_entry .sc-name:focus');
        await change('Packing');
        await press('Tab');
        await wait('#sale_charge_entry .sc-amt:focus');
        const exact = process.argv.includes('--start-whole');
        await page.keyboard.type(exact ? '4.00' : issueUI ? '3.80' : '4.20');
        await press('Enter');
        const payable = expected => page.waitForFunction(amount =>
          Number(document.querySelector('#sales_new_grand_total').textContent) === amount,
          { timeout: 8000 }, expected);
        console.log('STATE packing and line amounts', await page.evaluate(() => {
          const q = window.PosnicPro.quotes._basketQuote();
          return [q.items[0].unit_price, q.items[0].tax_value, q.items[0].discount?.value, q.tax_total, q.total];
        }));
        await payable(taxedBasket ? 193 : 44);
        await snap('basket-money');
        if (discounted) {
          await page.focus('#sale_add_discount');
          await press('Enter');
          await wait('.editable-input input:focus');
          await change('5');
          await press('Enter');
          await payable(taxedBasket ? 188 : 39);
          await snap('discounted-basket');
        }
      }
      if (invoice) {
        assert.ok(taxedBasket);
        const beforeSales = await sales.countDocuments(scope);
        const beforeStock = (await items.findOne({ ...scope, _id: product._id })).available_quantity;
        const saveDraft = async () => {
          await wait('#saveInvoiceButton');
          await page.focus('#saveInvoiceButton');
          const response = page.waitForResponse(r => r.request().method() === 'POST' &&
            new URL(r.url()).pathname.endsWith('/invoices'), { timeout: 10000 });
          await press('Enter');
          return response;
        };
        await page.evaluate(() => {
          const app = window.PosnicPro, post = app.post;
          let step = 0;
          app.post = function (options, done, fail) {
            if (options.url !== 'invoices') return post.apply(this, arguments);
            if (step++ === 0) {
              const data = JSON.parse(options.data);
              data.total = 189;
              return post.call(this, { ...options, data: JSON.stringify(data) }, done, fail);
            }
            app.post = post;
            return post.call(this, options, () => fail({ status: 0 }), fail);
          };
        });
        const mismatch = await saveDraft();
        assert.equal(mismatch.status(), 409);
        assert.equal((await mismatch.json()).code, 'INVOICE_BASKET_MISMATCH');
        await wait('#basket-invoice-issue[role=alert]');
        assert.equal(await ledger.countDocuments(scope), count);
        assert.deepEqual(await cart(), first);
        await snap('invoice-stale');
        const lost = await saveDraft();
        assert.equal(lost.status(), 200);
        const prior = (await lost.json()).data;
        await page.waitForFunction(() => document.querySelector('#basket-invoice-issue')?.innerText.includes('Retry'));
        await snap('invoice-retry');
        assert.deepEqual(await cart(), first);
        assert.equal(await ledger.countDocuments(scope), count + 1);
        // Change the submitted note on two successive presses after a lost reply.
        await page.evaluate(() => {
          const app = window.PosnicPro, post = app.post;
          let remaining = 2;
          app.post = function (options) {
            if (options.url === 'invoices') {
              options.data = JSON.stringify({ ...JSON.parse(options.data), notes: 'Changed after retry' });
              if (--remaining === 0) app.post = post;
            }
            return post.apply(this, arguments);
          };
        });
        for (let n = 0; n < 2; n++) {
          const conflict = await saveDraft();
          assert.equal(conflict.status(), 409);
          assert.equal((await conflict.json()).code, 'INVOICE_REQUEST_CONFLICT');
          await wait('#basket-invoice-issue button');
          assert.equal(await ledger.countDocuments(scope), count + 1);
          assert.deepEqual(await cart(), first);
        }
        await snap('invoice-conflict');
        console.log('STATE repeated changed requests blocked without duplicate');
        const response = await saveDraft();
        assert.equal(response.status(), 200);
        const result = (await response.json()).data;
        assert.equal(result.id, prior.id);
        assert.equal(result.invoice_id, prior.invoice_id);
        assert.equal(result.recovered, true);
        console.log('STATE stale amount refused and same invoice recovered');
        const draft = await ledger.findOne({ ...scope, invoice_id: result.invoice_id });
        console.log('STATE invoice draft total, balance, tax, line, discount, charges',
          [draft.total, draft.balance, draft.tax_total, draft.items[0].line_total,
            draft.discount?.computed, draft.charges_total]);
        await wait('#ie_disc_value');
        await snap('invoice-editor');
        assert.equal(draft.status, 'draft');
        assert.equal(draft.total, 188);
        assert.equal(draft.paid_amount, 0);
        assert.equal(draft.balance, 188);
        assert.equal(draft.tax_total, 9);
        assert.equal(draft.items[0].line_total, 189);
        assert.equal(draft.items[0].discount.computed, 20);
        assert.equal(draft.discount.computed, 5);
        assert.equal(draft.charges_total, 4);
        assert.equal(await ledger.countDocuments(scope), count + 1);
        assert.equal(await sales.countDocuments(scope), beforeSales);
        assert.equal((await items.findOne({ ...scope, _id: product._id })).available_quantity, beforeStock);
        assert.equal(await page.$eval('#ie_disc_value', el => Number(el.value)), 5);
        assert.match(await page.$eval('#ie_preview', el => el.innerText), /188[.]00/);
        assert.equal((await cart()).length, 0);
        console.log('STATE invoice editor 188 and no sale, payment or stock change');
        if (issueUI || process.argv.includes('--classic-issue-draft')) {
          const issue = () => page.evaluate(id => new Promise(resolve => {
            window.PosnicPro.post({ url: 'invoices/' + id + '/issue', data: '{}' },
              r => resolve([r.type, r.message]), xhr => resolve([xhr.status, xhr.responseJSON?.message]));
          }), result.id);
          const revise = issueUI && process.argv.includes('--revise-packing');
          if (issueUI) {
            const geometry = await page.evaluate(() => {
              const table = document.querySelector('#ie_lines_table');
              return [table.parentElement.scrollWidth - table.parentElement.clientWidth,
                ...['.qe-l-qty', '.qe-l-price'].map(selector => {
                  const field = table.querySelector(selector);
                  return [field.value, field.clientWidth, field.getAttribute('aria-label')];
                })];
            });
            console.log('STATE invoice line widths', geometry);
            assert.ok(geometry[0] <= 1 && geometry[1][1] >= 60 && geometry[2][1] >= 85);
            assert.ok(geometry[1][2] && geometry[2][2]);
            if (process.argv.includes('--invoice-widths')) {
              const original = page.viewport();
              for (const width of [1024, 390]) {
                await page.setViewport({ width, height: 768 });
                await page.focus('#ie_lines .qe-l-price');
                await page.evaluate(() => document.activeElement.scrollIntoView({ block: 'center' }));
                const state = await page.evaluate(() => {
                  const field = document.activeElement, box = field.getBoundingClientRect();
                  const table = field.closest('table').parentElement;
                  return {
                    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                    tableOverflow: table.scrollWidth - table.clientWidth,
                    visible: box.left >= 0 && box.right <= innerWidth && field.value === '200',
                    focused: field.matches('.qe-l-price:focus'),
                  };
                });
                console.log('STATE invoice width', width, JSON.stringify(state));
                await snap('invoice-width-' + width);
                assert.ok(state.visible && state.focused && state.overflow <= 1);
                assert.ok(state.tableOverflow <= 1);
                assert.ok(await page.$eval('#ie_charges', el => el.scrollWidth <= el.clientWidth + 1));
                assert.ok(await page.$$eval('#ie_charges input, #ie_charges button, #ie_charges select',
                  fields => fields.length === 5 && fields.every(field => field.getAttribute('aria-label')?.trim())));
              }
              await page.setViewport(original);
            }
            if (revise) {
              await page.focus('#ie_charges .qe-c-val');
              await change('4.20');
              const revised = await page.$eval('#ie_preview', el => el.innerText);
              console.log('STATE revised invoice', revised.slice(-180));
              await snap('revised-packing');
              assert.match(revised, /188[.]00/);
              assert.equal(await page.$$eval('#ie_charges .qe-c-val', rows => rows.length), 1);
            }
            await page.focus('#ie_notes');
            await change('Collect after noon');
            await page.focus('#ie_save');
            await press('Enter');
            const button = 'button[onclick*="invoices.issue("]';
            await wait(button);
            const edited = await ledger.findOne({ ...scope, _id: draft._id });
            assert.equal(edited.notes, 'Collect after noon');
            assert.equal(edited.charges.at(-1).source, 'rounding');
            assert.equal(edited.total, 188);
            await snap('before-issue');
            const confirm = async accept => {
              await page.focus(button);
              let prompt;
              page.once('dialog', async dialog => {
                prompt = dialog.message();
                if (accept) await dialog.accept();
                else await dialog.dismiss();
              });
              await press('Enter');
              assert.ok(prompt?.includes(draft.invoice_id));
            };
            await confirm(false);
            assert.equal(await sales.countDocuments(scope), beforeSales);
            assert.equal((await ledger.findOne({ ...scope, _id: draft._id })).status, 'draft');
            assert.equal(await page.$eval(button, el => document.activeElement === el), true);
            console.log('STATE keyboard note saved, issue cancelled with focus retained');
            const issueReply = () => page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/' + result.id + '/issue'));
            if (process.argv.includes('--invoice-branch-change')) {
              const outlets = db.collection('branches');
              const key = { _id: branch._id, license: branch.license };
              const before = await outlets.findOne(key);
              for (const [field, value] of [['currencyCode', edited.currencyCode === 'USD' ? 'EUR' : 'USD'], ['roundOff', false]]) {
                try {
                  assert.equal((await outlets.updateOne(key, { $set: { [field]: value } })).modifiedCount, 1);
                  const refused = issueReply();
                  await confirm(true);
                  const reply = await refused;
                  assert.equal(reply.status(), 400);
                  const message = (await reply.json()).message;
                  assert.match(message, field === 'currencyCode' ? /currency/i : /rounding/i);
                  await page.waitForFunction(text => document.querySelector('#invoice-issue-error[role=alert]')?.innerText === text,
                    { timeout: 5000 }, message);
                  assert.ok(await page.$eval(button, el => document.activeElement === el));
                  await snap('blocked-' + field);
                  assert.equal(await sales.countDocuments(scope), beforeSales);
                  const unchanged = await ledger.findOne({ ...scope, _id: draft._id });
                  assert.deepEqual([unchanged.status, unchanged.total, unchanged.currencyCode, unchanged.notes],
                    ['draft', 188, edited.currencyCode, 'Collect after noon']);
                  assert.equal((await items.findOne({ ...scope, _id: product._id })).available_quantity, beforeStock);
                  console.log('STATE refused outlet change, draft and stock preserved', field);
                } finally {
                  const restore = Object.hasOwn(before, field) ? { $set: { [field]: before[field] } } : { $unset: { [field]: '' } };
                  await outlets.updateOne(key, restore);
                }
              }
            }
            const issued = issueReply();
            await confirm(true);
            assert.equal((await issued).status(), 200);
            await page.waitForSelector(button, { hidden: true, timeout: 8000 });
            assert.equal(await page.$('#invoice-issue-error'), null);
            await snap('after-issue');
            console.log('STATE keyboard issue confirmed');
          } else {
            const issued = await issue();
            console.log('STATE issue result', issued);
            assert.equal(issued[0], 'success');
          }
          await issue();
          const posted = await sales.find({ ...scope, source_invoice_id: draft._id }).toArray();
          assert.equal(posted.length, 1);
          const bill = posted[0];
          const amounts = [bill.sales_total, bill.round_off, bill.sale_extra_discount, bill.tax];
          console.log('STATE booked total rounding discount tax', amounts);
          assert.equal((await items.findOne({ ...scope, _id: product._id })).available_quantity, beforeStock - 1);
          assert.deepEqual(amounts, [188, issueUI && !revise ? 0.2 : -0.2, 5, 9]);
          if (process.argv.includes('--classic-collect')) {
            const button = 'button[onclick*="invoices.payOpen("]';
            await wait(button);
            await page.focus(button);
            await press('Enter');
            await wait('#ie_pay_amount:focus');
            await change('50');
            await page.focus('#ie_pay_reference');
            await change('Collect-50');
            const collect = async () => {
              const reply = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/' + result.id + '/payment'),
                { timeout: 10000 });
              await page.focus('#ie_pay_confirm');
              await press('Enter');
              const response = await reply;
              console.log('STATE counter payment', response.status(), (await response.json()).message);
              return response;
            };
            const outlets = db.collection('branches');
            const key = { _id: branch._id, license: branch.license };
            const before = await outlets.findOne(key);
            const record = { _id: bill._id, ...scope };
            const original = await sales.findOne(record);
            console.log('STATE payment currency', draft.currencyCode, bill.currencyCode, bill.currencyDigits);
            try {
              await outlets.updateOne(key, { $set: { currencyCode: draft.currencyCode === 'USD' ? 'EUR' : 'USD' } });
              const refused = await collect();
              const changed = await ledger.findOne({ ...scope, _id: draft._id });
              console.log('STATE balance after currency change', changed.balance);
              assert.equal(refused.status(), 409);
              assert.match((await refused.json()).message, /currency/i);
              await wait('#invoice-payment-error[role=alert]');
              assert.equal(await page.$eval('#ie_pay_amount', el => el.value), '50');
              assert.equal(await page.$eval('#ie_pay_reference', el => el.value), 'Collect-50');
              await snap('payment-currency');
              assert.equal(changed.balance, 188);
              assert.deepEqual(await sales.findOne(record), original);
            } finally {
              await outlets.updateOne(key, Object.hasOwn(before, 'currencyCode')
                ? { $set: { currencyCode: before.currencyCode } } : { $unset: { currencyCode: '' } });
            }
            await page.focus('#ie_pay_amount');
            await change('50.005');
            const fractional = await collect();
            assert.equal(fractional.status(), 409);
            assert.match((await fractional.json()).message, /precision/i);
            assert.deepEqual(await sales.findOne(record), original);
            await page.focus('#ie_pay_amount');
            await change('50');
            const postConflict = process.argv.includes('--invoice-post-conflict');
            const lostPayment = postConflict || process.argv.includes('--lost-invoice-payment');
            if (lostPayment && !postConflict) await page.evaluate(() => {
              const app = window.PosnicPro, post = app.post;
              app.post = function (options, done, fail) {
                if (!options.url.endsWith('/payment')) return post.apply(this, arguments);
                app.post = post;
                return post.call(this, options, () => fail({ status: 0 }), fail);
              };
            });
            // Interrupt the local API after the sale claim, before the drawer is credited.
            const saved = postConflict
              ? await require('./shop.cjs').withDrawerConflict(collect)
              : await collect();
            assert.equal(saved.status(), postConflict ? 503 : 200);
            const registers = db.collection('cashregister');
            const active = await registers.findOne({ ...scope, register_status: 'Opened' });
            const replay = JSON.parse(saved.request().postData());
            const verifyPosted = async () => {
              const paid = await ledger.findOne({ ...scope, _id: draft._id });
              assert.equal(paid.balance, 138);
              assert.equal(paid.paid_amount, 50);
              const sale = await sales.findOne(record);
              assert.equal(sale.invoice_payment_receipts.length, 1);
              assert.equal(sale.invoice_payment_pending, undefined);
              const shift = await registers.findOne({ _id: active._id });
              assert.equal(shift.invoice_collections?.length, 1);
              assert.equal(shift.invoice_collections[0].request_id, replay.request_id);
              assert.equal(shift.invoice_payment_locks?.length || 0, 0);
            };
            if (postConflict) {
              assert.equal((await sales.findOne(record)).invoice_payment_pending, replay.request_id);
              assert.equal((await ledger.findOne({ ...scope, _id: draft._id })).balance, 188);
              assert.equal(active.invoice_collections?.length || 0, 0);
              console.log('STATE post-claim conflict 503, drawer uncredited, original request pending');
            } else await verifyPosted();
            if (lostPayment) {
              await wait('#invoice-payment-error');
              const checkPendingView = async () => {
                const view = await page.evaluate(() => {
                  const text = id => document.getElementById(id).innerText;
                  return [text('invoices_view_body'),text('invoices_view_actions'),
                    document.getElementById('invoices_summary').getClientRects().length];
                });
                assert.equal(view[2], 0);
                assert.doesNotMatch(view[0], /balance due|unpaid|overdue/i);
                assert.doesNotMatch(view[1], /Record payment|Share|Print|Download PDF/i);
              };
              await checkPendingView();
              await snap('lost-payment');
              await page.focus('#ie_pay_cancel');
              await press('Enter');
              await page.focus(button);
              await press('Enter');
              await wait('#invoices_pay_strip');
              const reopened = await page.$eval('#ie_pay_amount', field => [field.value, field.disabled]);
              console.log('STATE reopened payment amount and locked', reopened);
              assert.deepEqual(reopened, ['50', true]);
              await wait('#ie_pay_confirm:focus');
              assert.equal(await page.$eval('#ie_pay_balance', el => el.getClientRects().length), 0);
              // Erase the JS heap while payment confirmation is outstanding.
              await page.reload({ waitUntil: 'domcontentloaded' });
              await page.waitForFunction(() => window.PosnicPro?.invoices?.showDetails && window.hasher?.isActive());
              await page.evaluate(id => window.hasher.setHash('invoices/' + id), result.id);
              await wait(button);
              await checkPendingView();
              assert.match(await page.$eval(button, el => el.textContent), /Check payment status/i);
              await page.focus(button);
              await press('Enter');
              await wait('#ie_pay_confirm:focus');
              assert.equal(await page.$eval(button, el => el.getClientRects().length), 0);
              for (const selector of ['#ie_pay_amount', '#ie_pay_method', '#ie_pay_reference']) {
                assert.equal(await page.$eval(selector, el => el.disabled && !el.getClientRects().length), true);
              }
              console.log('STATE reload restored status only, without tender details');
              const missing = await page.evaluate(({ id, register_id }) => new Promise(resolve => {
                window.PosnicPro.post({ url: 'invoices/' + id + '/payment-status',
                  data: JSON.stringify({ request_id: 'counter-unmatched', register_id }), quietStatuses: [409] },
                  () => resolve(200), xhr => resolve(xhr.status));
              }), { id: result.id, register_id: replay.register_id });
              assert.equal(missing, 409);
              assert.equal((await sales.findOne(record)).invoice_payment_receipts.length, 1);
              console.log('STATE unmatched status refused without collecting');
              await snap('check-reopened');
              if (process.argv.includes('--invoice-layout-switch')) {
                const classic = new URL('dashboard.html#/invoices/' + result.id, page.url()).href;
                console.log('STATE saved route matches invoice', page.url() === classic);
                const invoiceNumber = await page.evaluate(() => window.PosnicPro.invoices._current.invoice_id);
                await page.goto(new URL('keyboard-sale.html', classic).href);
                await wait('.kb-extra summary');
                await page.click('.kb-extra summary');
                await page.click('#saved-invoices');
                await wait('#invoice-query:focus');
                await page.keyboard.sendCharacter(invoiceNumber);
                const row = '#invoice-browser button[data-id="' + result.id + '"]';
                await wait(row);
                await page.click(row);
                await wait('#invoice-resume:focus');
                assert.equal(await page.$('#invoice-receive'), null);
                await snap('counter-check');
                await page.goto(classic);
                try {
                  await page.waitForSelector('#ie_pay_open', { visible: true, timeout: 20000 });
                } catch (error) {
                  await snap('classic-return-error');
                  console.log('STATE return route matches', page.url() === classic,
                    await page.evaluate(() => [!!window.PosnicPro?.invoices, !!window.hasher?.isActive(),
                      !!document.querySelector('#ie_pay_open'), !!document.querySelector('.keyboard-sale')]));
                  throw error;
                }
                await page.focus('#ie_pay_open');
                await press('Enter');
                await wait('#ie_pay_confirm:focus');
                console.log('STATE Classic to counter and back kept the pending payment isolated');
              }
              const checked = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/payment-status'));
              await press('Enter');
              const reply = await checked;
              assert.equal(reply.status(), 200);
              const statusRequest = JSON.parse(reply.request().postData());
              assert.equal(statusRequest.request_id, replay.request_id);
              assert.equal(statusRequest.amount, undefined);
              await page.waitForSelector('#invoices_pay_strip', { hidden: true });
              await wait('#ie_pay_open');
              assert.match(await page.$eval('#invoices_view_actions',el=>el.innerText),/Share/i);
              assert.match(await page.$eval('#invoices_view_body',el=>el.innerText),/balance due/i);
              await page.waitForFunction(() => {
                const summary = document.getElementById('invoices_summary');
                return summary.getClientRects().length && summary.innerText.includes('138.00');
              });
              console.log('STATE status-only recovery after closing and reopening, share and balance restored');
            }
            if (lostPayment) await verifyPosted();
            try {
              await outlets.updateOne(key, { $set: { currencyCode: 'USD' } });
              const duplicate = await page.evaluate(({ id, replay }) => new Promise(resolve =>
                window.PosnicPro.post({ url: 'invoices/' + id + '/payment', data: JSON.stringify(replay) },
                  body => resolve(body.data?.already), () => resolve(false))), { id: result.id, replay });
              assert.equal(duplicate, true);
              assert.equal((await registers.findOne({ _id: active._id })).invoice_collections.length, 1);
              assert.equal((await sales.findOne(record)).invoice_payment_receipts.length, 1);
              assert.equal((await ledger.findOne({ ...scope, _id: draft._id })).balance, 138);
            } finally {
              await outlets.updateOne(key, Object.hasOwn(before, 'currencyCode')
                ? { $set: { currencyCode: before.currencyCode } } : { $unset: { currencyCode: '' } });
            }
            await snap('payment-recovered');
            console.log('STATE one payment 50 balance 138, same-key replay after outlet change');
          }
        }
        return;
      }
      if (!discounted) await page.evaluate(() => {
        const app = window.PosnicPro, post = app.post;
        app.post = function (options, done, fail) {
          if (options.url !== 'quotes') return post.apply(this, arguments);
          app.post = post;
          return post.call(this, options, () => fail({ status: 0 }), fail);
        };
      });
      await wait('#saveQuoteButton');
      if (taxedBasket) {
        // Simulate a stale client subtotal for the first request only.
        await page.evaluate(() => {
          const app = window.PosnicPro, post = app.post;
          app.post = function (options, done, fail) {
            if (options.url !== 'quotes') return post.apply(this, arguments);
            app.post = post;
            const data = JSON.parse(options.data);
            data.total = 189;
            return post.call(this, { ...options, data: JSON.stringify(data) }, done, fail);
          };
        });
        const refused = page.waitForResponse(r => r.request().method() === 'POST' &&
          new URL(r.url()).pathname.endsWith('/quotes'), { timeout: 10000 });
        await page.focus('#saveQuoteButton');
        await press('Enter');
        const rejected = await refused;
        assert.equal(rejected.status(), 409);
        assert.equal((await rejected.json()).code, 'QUOTE_BASKET_MISMATCH');
        await page.waitForFunction(() => !window.PosnicPro.quotes._creating);
        assert.equal(await ledger.countDocuments(scope), count);
        assert.deepEqual(await cart(), first);
        assert.equal(await page.$eval('#sales_new_grand_total', el => Number(el.innerText)), 188);
        await wait('#basket-quote-issue[role=alert]');
        assert.match(await page.$eval('#basket-quote-issue', el => el.textContent), /cannot match this cart/);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'saveQuoteButton');
        await snap('quote-basket-mismatch');
        console.log('STATE Rejected 189, retained 188 and original items');
      }
      await page.focus('#saveQuoteButton');
      const response = page.waitForResponse(r => r.request().method() === 'POST' &&
        new URL(r.url()).pathname.endsWith('/quotes'), { timeout: 10000 });
      await press('Enter');
      const saved = await response;
      assert.equal(saved.status(), 200);
      const original = (await saved.json()).data;
      if (money) {
        const quote = await ledger.findOne({ ...scope, quote_id: original.quote_id });
        assert.equal(quote.total, taxedBasket ? 188 : discounted ? 39 : 44);
        assert.equal(quote.items[0].line_total, taxedBasket ? 189 : 40);
        if (taxedBasket) {
          assert.equal(quote.tax_total, 9);
          assert.equal(quote.items[0].discount.computed, 20);
          assert.equal(quote.items[0].tax_type, 'exclusive');
        }
        assert.deepEqual(quote.charges.map(c => [c.name, c.sign, c.value]), [
          ['Packing', 1, 4.2], ['Rounding', -1, 0.2],
        ]);
        if (discounted) {
          assert.equal(quote.discount.computed, 5);
          assert.equal(quote.discount.type, 'amount');
          await wait('#qe_disc_value');
          assert.equal(await page.$('#basket-quote-issue'), null);
          assert.equal(await page.$eval('#qe_disc_value', el => Number(el.value)), 5);
          await page.waitForFunction(expected => document.querySelector('#qe_preview').innerText.includes(expected),
            { timeout: 8000 }, taxedBasket ? '188.00' : '39.00');
          await snap('discounted-quotation');
          assert.equal(await ledger.countDocuments(scope), count + 1);
          assert.equal((await cart()).length, 0);
          console.log('STATE Classic saved and reopened', quote.total, 'tax', quote.tax_total);
          return;
        }
        console.log('STATE Classic basket 40 + Packing 4.20 - rounding 0.20 saved as 44');
      }
      await page.waitForFunction(() => !window.PosnicPro.quotes._creating);
      assert.deepEqual(await cart(), first);
      assert.equal(await ledger.countDocuments(scope), count + 1);
      const state = () => page.evaluate(() => [
        location.hash === '#/sales/new', !!window.PosnicPro?.quotes?._quoteReceipt(false).read(),
        !!document.querySelector('#basket-quote-recovery'), !!document.querySelector('#basket-quote-recovery a'),
        !!document.querySelector('#saveQuoteButton')?.offsetWidth, !!window.PosnicPro?.sales?._quoteBasketGeneration
      ]);
      const status = res => {
        if (new URL(res.url()).pathname.endsWith('/quotes/creation-status'))
          console.log('STATE basket check', res.status());
      };
      page.on('response', status);
      console.log('STATE before basket reload', await state());
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#sales_new_item_name', { visible: true, timeout: 45000 });
      const link = '#basket-quote-recovery a';
      try {
        await wait(link);
      } catch (error) {
        console.log('STATE missing recovery', await state());
        await snap('basket-missing');
        throw error;
      } finally {
        page.off('response', status);
      }
      assert.equal(await page.$eval(link, el => el.hash), '#/quotes/' + original.id);
      const paymentTop = () => page.$eval('#saveQuoteButton', button =>
        button.getBoundingClientRect().top + window.scrollY);
      await snap('basket-quote-recovered');
      if (!(await cart()).length) await add();
      const newer = await cart();
      assert.equal(newer[0].item_name, first[0].item_name);
      await page.focus(link);
      await press('Enter');
      assert.deepEqual(await cart(), newer);
      assert.equal(new URL(page.url()).hash, '#/sales/new');
      const withNotice = await paymentTop();
      await snap('basket-quote-kept');
      await page.focus('#basket-quote-recovery button');
      await press('Enter');
      await wait('#sales_new_item_name:focus');
      assert.deepEqual(await cart(), newer);
      assert.equal(await page.$('#basket-quote-recovery'), null);
      const shift = withNotice - await paymentTop();
      console.log('STATE payment area displacement', shift);
      assert.ok(Math.abs(shift) <= 2);
      assert.equal(await ledger.countDocuments(scope), count + 1);
      console.log('STATE Recovered saved basket quote, protected newer basket and returned scan focus');
      return;
    }
    for (const [kind, id] of pdfRecords) {
      const encoded = await page.evaluate(
        async (kind, id) => {
          const app = window.PosnicPro;
          const document = await new Promise((resolve, reject) =>
            app.get(
              { url: kind + '/' + id },
              (body) => resolve(body.data),
              (xhr) => reject(Error(String(xhr.status)))
            )
          );
          await app.lazy.load('jspdf');
          const options = kind === 'invoices' ? app.invoices._pdfOpts(document) : {};
          options.paperSize = 'a5';
          const pdf = app.quotes._buildPdf(
            window.jspdf.jsPDF,
            document,
            app.quotes._seller(),
            null,
            options
          );
          if (kind === 'quotes') {
            const expected = document.currencyCode + ' ' + Number(document.total).toFixed(document.currencyDigits);
            if (!document.currencyCode || !pdf.output().includes(expected)) throw Error('Quotation currency missing');
          }
          if (kind === 'invoices' && document.currencyCode) {
            const text = pdf.output();
            for (const value of [document.total, document.balance, document.paid_amount]) {
              const expected = document.currencyCode + ' ' + Number(value || 0).toFixed(document.currencyDigits);
              if (!text.includes('(' + expected + ')')) throw Error('Missing saved invoice amount ' + expected);
            }
          }
          return pdf.output('datauristring').split(',')[1];
        },
        kind,
        id
      );
      const bytes = Buffer.from(encoded, 'base64');
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      if (process.env.BOARD)
        require('node:fs').writeFileSync(
          require('node:path').join(process.env.BOARD, kind + '.pdf'),
          bytes
        );
      assert.ok(bytes.includes(Buffer.from('(1 Pc)')), 'Missing reviewed unit on ' + kind);
      console.log('STATE saved document PDF', kind, bytes.length);
    }
    if (process.argv.includes('--legacy-quote')) {
      const historical = {
        ...scope, quote_id: 'OLD-Q-14', status: 'open', created_date: new Date(), updated_date: new Date(),
        items: [{ kind: 'item', item_id: product._id, item_name: 'Coffee', qty: 2, unit_price: 20, line_total: 40 }],
        customer_name: 'Test counter', subtotal: 40, total: 40, charges: [],
      };
      const { insertedId } = await ledger.insertOne(historical);
      await page.evaluate(id => { location.hash = '#/quotes/' + id; }, String(insertedId));
      const fresh = '#quotes_view_actions a[href="#/quotes/new"]';
      await wait(fresh);
      assert.match(await page.$eval('#quotes_view_body', el => el.innerText), /new quotation at current prices/);
      assert.doesNotMatch(await page.$eval('#quotes_view_actions', el => el.textContent), /Convert to sale|Create invoice/i);
      await wait('#quotes_list_rows .rs-pill');
      await page.evaluate(() => document.fonts.ready);
      const original = page.viewport();
      for (const width of [1366, 1024]) {
        await page.setViewport({ width, height: 768 });
        await page.focus(fresh);
        await snap(width === 1366 ? 'legacy-classic' : 'legacy-compact');
        const rail = await page.$eval('#quotes_list_rows .table-responsive', el => ({
          visible: el.clientWidth,
          content: el.scrollWidth,
          wrapped: [...el.querySelectorAll('.rs-pill')].some(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getClientRects().length > 1;
          }),
          clipped: [...el.querySelectorAll('td, .rs-pill')].some(node =>
            node.clientWidth && node.scrollWidth > node.clientWidth + 1),
        }));
        console.log('STATE quote rail', width, rail);
        assert.ok(rail.visible && rail.content <= rail.visible + 1 && !rail.clipped && !rail.wrapped);
      }
      await page.setViewport(original);
      await page.focus(fresh);
      await press('Enter');
      await wait('#qe_cust_name');
      assert.equal(await page.$eval('#qe_cust_name', el => el.value), '');
      assert.equal(await page.evaluate(() => window.PosnicPro.quotes._ed.lines.length), 0);
      assert.deepEqual(await ledger.findOne({ ...scope, _id: insertedId }), historical);
      console.log('STATE Classic unverified quote to blank editor by keyboard, original intact');
      if (process.argv.includes('--quote-currency-retry')) {
        const branches = db.collection('branches');
        const filter = { _id: branch._id, branch_name: 'Test Bakery' };
        const before = await branches.findOne(filter);
        const count = await ledger.countDocuments(scope);
        const fields = ['currency', 'currencyCode', 'currencyDigits', 'currency_code',
          'currency_digits', 'currency_text', 'currency_type'];
        const reset = {}, missing = {};
        for (const key of fields) {
          const op = Object.hasOwn(before, key) ? '$set' : '$unset';
          (reset[op] ||= {})[key] = op === '$set' ? before[key] : '';
          missing[key] = '';
        }
        await page.setViewport({ width: 1366, height: 768 });
        await page.focus('#qe_cust_name');
        await change('Test offer');
        const addLine = '#quotes_edit_card button[onclick*="quotes.edAddCustom"]';
        await wait(addLine);
        await page.focus(addLine);
        await wait(addLine + ':focus');
        await press('Enter');
        try {
          await wait('#qe_lines .qe-l-name:focus');
        } catch (error) {
          await snap('line-focus');
          console.log('STATE focus', await page.evaluate(() => [
            document.activeElement.tagName, document.activeElement.id, document.activeElement.className,
            window.PosnicPro.quotes._ed.lines.length, document.querySelectorAll('#qe_lines .qe-l-name').length,
          ]));
          throw error;
        }
        await change('Coffee service');
        await page.focus('#qe_lines .qe-l-price');
        await change('17');
        const save = async () => {
          await page.focus('#qe_save');
          const response = page.waitForResponse(r =>
            r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/quotes'),
            { timeout: 8000 });
          await press('Enter');
          return response;
        };
        try {
          await branches.updateOne(filter, { $unset: missing });
          const denied = await save();
          assert.equal(denied.status(), 409);
          assert.equal((await denied.json()).code, 'QUOTE_CURRENCY_UNAVAILABLE');
          await page.waitForFunction(() => !window.PosnicPro.quotes._creating);
          assert.equal(await ledger.countDocuments(scope), count);
          assert.equal(await page.$eval('#qe_cust_name', el => el.value), 'Test offer');
          assert.equal(await page.$eval('#qe_lines .qe-l-price', el => Number(el.value)), 17);
          await wait('#qe_save_issue[role=alert]');
          assert.match(await page.$eval('#qe_save_issue', el => el.innerText), /Recheck currency/);
          assert.equal(await page.evaluate(() => document.activeElement.id), 'qe_save');
          const contrast = await page.$eval('#qe_save_issue', el => {
            const style = getComputedStyle(el);
            const luminance = rgb => rgb.match(/[0-9.]+/g).slice(0, 3).reduce((sum, value, i) => {
              const c = Number(value) / 255;
              return sum + [0.2126, 0.7152, 0.0722][i] *
                (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
            }, 0);
            const a = luminance(style.color), b = luminance(style.backgroundColor);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          });
          console.log('STATE warning contrast', contrast);
          assert.ok(contrast >= 4.5);
          await snap('quote-save-refused');
        } finally {
          await branches.updateOne(filter, reset);
        }
        // Drop only the success callback after a real API write. No auto retry.
        await page.evaluate(() => {
          const app = window.PosnicPro, post = app.post;
          app.post = function (options, done, fail) {
            if (options.url !== 'quotes') return post.apply(this, arguments);
            app.post = post;
            return post.call(this, options, () => fail({ status: 0 }), fail);
          };
        });
        const lost = await save();
        assert.equal(lost.status(), 200);
        const original = (await lost.json()).data;
        await wait('#qe_save_issue[role=alert]');
        assert.match(await page.$eval('#qe_save_issue', el => el.innerText), /Not confirmed/i);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'qe_save');
        assert.equal(await ledger.countDocuments(scope), count + 1);
        await snap('quote-confirmation-lost');
        if (process.argv.includes('--quote-refresh-after-loss')) {
          const markers = () => page.evaluate(() => Object.keys(sessionStorage)
            .filter(k => k.startsWith('posnic.quote.pending.')).map(k => sessionStorage.getItem(k)));
          const pending = await markers();
          assert.equal(pending.length, 1);
          assert.match(pending[0], /^[a-f0-9]{32}$/);
          const requests = [];
          const record = req => {
            if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/quotes')) requests.push(1);
          };
          page.on('request', record);
          const start = Date.now();
          const status = response => {
            if (new URL(response.url()).pathname.endsWith('/quotes/creation-status'))
              console.log('STATE status lookup', response.status(), Date.now() - start);
          };
          page.on('response', status);
          await page.reload({ waitUntil: 'domcontentloaded' });
          const link = '#qe_save_issue a';
          try {
            await page.waitForSelector('#qe_cust_name', { visible: true, timeout: 45000 });
            console.log('STATE editor ready after reload ms', Date.now() - start);
            await wait(link);
          } catch (error) {
            console.log('STATE after reload', await page.evaluate(() => [
              location.hash === '#/quotes/new', Boolean(document.querySelector('#qe_save_issue')),
              !!window.PosnicPro?.quotes?._quoteReceipt?.(true).read()
            ]));
            await snap('reload-state');
            throw error;
          } finally {
            page.off('response', status);
          }
          assert.ok((await page.$eval(link, el => el.innerText)).includes(original.quote_id));
          assert.equal(await page.$eval(link, el => el.hash), '#/quotes/' + original.id);
          assert.equal(await page.$eval('#qe_cust_name', el => el.value), '');
          await page.focus('#qe_cust_name');
          await change('New unsaved draft');
          await page.focus(link);
          let prompt = '';
          page.once('dialog', async dialog => {
            prompt = dialog.message();
            await dialog.dismiss();
          });
          await press('Enter');
          assert.match(prompt, /Discard unsaved changes/);
          assert.equal(await page.$eval('#qe_cust_name', el => el.value), 'New unsaved draft');
          assert.deepEqual(await markers(), pending);
          await page.focus('#qe_cust_name');
          await page.keyboard.down('Control');
          await press('a');
          await page.keyboard.up('Control');
          await press('Backspace');
          await page.focus(link);
          await wait(link + ':focus');
          await snap('quote-recovered-after-refresh');
          assert.equal(await page.$eval(link, el => getComputedStyle(el).outlineStyle), 'solid');
          const unexpected = dialog => dialog.dismiss();
          page.once('dialog', unexpected);
          await press('Enter');
          page.off('dialog', unexpected);
          await page.waitForFunction(id => window.PosnicPro.quotes._current?._id === id, {}, original.id);
          assert.deepEqual(await markers(), []);
          assert.equal(await ledger.countDocuments(scope), count + 1);
          assert.equal(requests.length, 0);
          page.off('request', record);
          console.log('STATE Reload recovered the original by keyboard without another create or stored draft');
          return;
        }
        if (process.argv.includes('--quote-change-after-loss')) {
          await page.focus('#qe_cust_name');
          await change('Revised offer');
          const conflict = await save();
          assert.equal(conflict.status(), 409);
          assert.equal((await conflict.json()).code, 'QUOTE_REQUEST_CONFLICT');
          const dialog = '#quote-retry-choice[open]';
          await wait(dialog + ' button:focus');
          assert.equal(await page.$eval(dialog + ' button:focus', el => el.innerText.trim()), 'Cancel');
          assert.ok((await page.$eval(dialog, el => el.innerText)).includes(original.quote_id));
          assert.match(await page.$eval(dialog, el => el.innerText), /newer unsaved changes/);
          await snap('quote-retry-choice');
          await page.setViewport({ width: 360, height: 640 });
          // Exercise the real dialog with strings from the shipped pack while
          // keeping the signed-in fixture language intact for the next submit.
          const ar = require('../../../languages/ar.json');
          const geometry = await page.$eval(dialog, (box, strings) => {
            box.dir = 'rtl';
            box.lang = 'ar';
            box.querySelector('strong').firstChild.nodeValue = strings[0];
            box.querySelector('p').textContent = strings[1];
            box.querySelectorAll('button').forEach((b, i) => { b.textContent = strings[i + 2]; });
            for (const el of box.querySelectorAll('strong, p')) {
              const style = getComputedStyle(el);
              if (style.direction !== 'rtl' || !['start', 'right'].includes(style.textAlign))
                throw new Error('Quotation recovery text must start on the right');
            }
            return [box, ...box.querySelectorAll('button')].map(el => {
              const rect = el.getBoundingClientRect();
              return rect.left >= 0 && rect.right <= innerWidth && rect.height >= 44 &&
                rect.bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
            });
          }, [ar.lang_quotation_2, ar.lang_rd_saved_you_have_newer_unsaved_changes_,
            ar.lang_cancel, ar.lang_save_title + ' · ' + ar.lang_new_quotation]);
          assert.deepEqual(geometry, [true, true, true]);
          await snap('quote-retry-arabic');
          await page.setViewport({ width: 1366, height: 768 });
          await press('Escape');
          await wait('#qe_save:focus');
          assert.equal(await page.$eval('#qe_cust_name', el => el.value), 'Revised offer');
          assert.equal(await ledger.countDocuments(scope), count + 1);
          assert.equal((await save()).status(), 409);
          await wait(dialog + ' button:focus');
          await press('Tab');
          await wait(dialog + ' button:last-child:focus');
          const another = page.waitForResponse(r =>
            r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/quotes'),
            { timeout: 8000 });
          await press('Enter');
          const created = await another;
          assert.equal(created.status(), 200);
          assert.notEqual((await created.json()).data.id, original.id);
          assert.equal(await ledger.countDocuments(scope), count + 2);
          assert.equal(await ledger.countDocuments({ ...scope, customer_name: 'Revised offer' }), 1);
          assert.equal(await ledger.countDocuments({ ...scope, customer_name: 'Test offer' }), 1);
          console.log('STATE Conflict retained edits and original. Only explicit Save · New quotation saved a second offer');
          return;
        }
        const accepted = await save();
        assert.equal(accepted.status(), 200);
        assert.deepEqual((await accepted.json()).data, original);
        console.log('STATE Classic recovered original quote id and number after dropped confirmation');
        assert.equal(await page.$('#qe_save_issue'), null);
        const saved = await ledger.findOne({ ...scope, customer_name: 'Test offer' });
        assert.equal(saved.currencyCode, session.currency);
        assert.equal(saved.items[0].item_name, 'Coffee service');
        assert.equal(saved.total, 17);
        assert.equal(await ledger.countDocuments(scope), count + 1);
        console.log('STATE Classic currency failure retained editor, keyboard retry produced one quote');
      }
    }
  }
};
