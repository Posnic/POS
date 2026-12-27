'use strict';
const assert = require('node:assert/strict');

// Isolated Test Bakery only. No card or provider charge.
exports.exercise = async (page, { db, capture, productName = 'Croissant' }, session) => {
  const branch = await db.collection('branches').findOne({ branch_name: 'Test Bakery' });
  assert.equal(String(branch._id), session.branch);
  const scope = { branch_id: branch._id, license: branch.license };
  const items = db.collection('items'),
    quotes = db.collection('quotes'),
    sales = db.collection('sales');
  const base = await items.findOne({ ...scope, item_name: productName });
  assert.ok(branch.roundOff && !branch.custom_charges_enable);
  const product = base;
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

  const post = (draft) =>
    page.evaluate(
      (data) =>
        new Promise((resolve, reject) =>
          window.PosnicPro.post(
            {
              url: 'sales/keyboard-quotation',
              data: JSON.stringify(data),
            },
            resolve,
            (xhr) => reject(Error('quotation ' + xhr.status))
          )
        ),
      draft
    );
  let stock = product.available_quantity;
  for (const [discount, rounding, total, label] of [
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
      customer_id: '',
      extra_discount_type: 'price',
      extra_discount: discount,
      action: 'review',
    };
    const preview = await post(draft);
    assert.equal(preview.total, total, JSON.stringify(preview));
    const issued = await post({
      ...draft,
      action: 'save',
      key: require('node:crypto').randomUUID(),
      revision: preview.revision,
    });
    const doc = await quotes.findOne({ ...scope, quote_id: issued.number });
    assert.equal(doc.total, total);
    assert.equal(doc.charges.length, 1);
    assert.equal(doc.charges[0].source, 'rounding');
    assert.equal(doc.charges[0].computed * doc.charges[0].sign, rounding);
    try {
      if (branch.sales_team_enable && !(await page.$('.seller-trigger.assigned'))) {
        await click('.seller-trigger');
        await wait('.seller-options [role=option]');
        await press('Enter');
        await wait('.seller-trigger.assigned');
      }
      if (!(await page.$('.kb-extra[open]'))) await click('.kb-extra summary');
      await wait('#saved-quotes');
      await click('#saved-quotes');
      await wait('#quote-browser .qb-rows button');
      async function open(number) {
        await wait('#quote-query');
        await page.focus('#quote-query');
        await change(number);
        await page.waitForFunction(
          (n) =>
            document.querySelector('#quote-browser .qb-rows')?.innerText.includes(n) &&
            document.querySelectorAll('#quote-browser .qb-rows button').length === 1,
          { timeout: 8000 },
          number
        );
        await click('#quote-browser .qb-rows button');
        await wait('#quote-browser .qb-detail');
      }

      await open(issued.number);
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
};
