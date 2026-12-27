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
  const name = 'QA Fees ' + require('node:crypto').randomUUID().slice(0, 8);
  const product = {
    ...scope,
    branch_access: [{ branch_id: branch._id }],
    category_id: base.category_id,
    category_name: base.category_name,
    name,
    item_name: name,
    itemid: name,
    price: 40,
    selling_price: 40,
    available_quantity: 10,
    quantity: 10,
    track_inventory: true,
    tax: 5,
    tax_type: 'exclusive',
    unit: 'Pc',
    item_status: 'regular',
    status: 'active',
    demo_pack: 'training',
  };
  await items.insertOne(product);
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
  const issue = (credit) =>
    page.evaluate(
      (data) =>
        new Promise((resolve, reject) =>
          window.PosnicPro.post(
            {
              url: 'quotes',
              data: JSON.stringify(data),
            },
            (body) => resolve(body.data),
            (xhr) => reject(Error('create quote ' + xhr.status))
          )
        ),
      {
        items: [
          {
            item_name: name,
            item_id: String(product._id),
            qty: 2,
            unit_price: 40,
            discount: { type: 'percent', value: 10 },
            tax_value: 5,
            tax_type: 'exclusive',
          },
        ],
        charges: [
          { name: 'Delivery', type: 'amount', value: 6 },
          {
            name: credit ? 'Box credit' : 'Packing',
            type: 'amount',
            value: 2,
            sign: credit ? -1 : 1,
          },
        ],
        discount: { type: 'amount', value: 5 },
        total: credit ? 74.6 : 78.6,
      }
    );
  const adjusted = await issue(true);
  const issued = await issue(false);
  const doc = await quotes.findOne({ ...scope, quote_id: issued.quote_id });
  assert.deepEqual([doc.tax_total, doc.subtotal, doc.total], [3.6, 75.6, 78.6]);
  try {
    if (branch.sales_team_enable && !(await page.$('.seller-trigger.assigned'))) {
      await click('.seller-trigger');
      await wait('.seller-options [role=option]');
      await press('Enter');
      await wait('.seller-trigger.assigned');
    }
    await click('.kb-extra summary');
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
    await open(adjusted.quote_id);
    assert.equal(await page.$('#quote-to-sale'), null);
    assert.ok(
      await page.$eval('#quote-browser .qb-detail', (el) => el.innerText.includes('Box credit'))
    );
    await snap('credit');
    await press('Escape');
    await open(issued.quote_id);
    await wait('#quote-to-sale');
    await snap('fees');
    await click('#quote-to-sale');
    await wait('#cash[open]');
    await snap('fee-check');
    const text = await page.$eval('#cash', (el) => el.innerText);
    for (const part of ['Delivery', 'Packing', '78.60', '3.60', '5.00'])
      assert.ok(text.includes(part), text);
    if ((await page.evaluate(() => document.documentElement.lang)) === 'ta')
      assert.ok(text.includes('விலையுடன் சேர்க்கப்படும் வரி'), text);
    else if (!capture) assert.match(text, /Line discount 10%.*Tax added/);
    await wait('#confirm:enabled');
    await click('#confirm');
    await page.waitForSelector('#cash:not([open])', { timeout: 10000 });
    const bills = await sales.find({ ...scope, source_quote_id: doc._id }).toArray();
    assert.equal(bills.length, 1);
    const bill = bills[0];
    assert.deepEqual(
      [bill.sales_total, bill.tax, bill.discount, bill.sale_extra_discount],
      [78.6, 3.6, 8, 5]
    );
    assert.ok(bill.charges.every((c) => c.source === 'quote'));
    assert.deepEqual(
      bill.charges.map((c) => [c.name, c.amount]),
      [
        ['Delivery', 6],
        ['Packing', 2],
      ]
    );
    assert.equal((await items.findOne({ _id: product._id })).available_quantity, 8);
    console.log(
      'STATE quotation fees',
      bill.sales_total,
      bill.items[0].tax_amount,
      bill.sale_extra_discount
    );
  } catch (error) {
    await snap('problem');
    console.log('STATE visible', await page.evaluate(() => document.body.innerText.slice(-500)));
    throw error;
  }
};
