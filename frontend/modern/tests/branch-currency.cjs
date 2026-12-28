'use strict';

// sandbox.cjs --branch-currency. Exercise real branch changes after sign-in.
const assert = require('node:assert/strict');
const cases = [
  ['East Market', 'Japan Yen / JPY or ¥', '¥', 0],
  ['West Market', 'Kuwaiti Dinar / KWD or KD', 'KD', 3],
  ['North Market', 'Afghanistan Afghani / AFN or؋ ', '؋',
    new Intl.NumberFormat('en', { style: 'currency', currency: 'AFN' }).resolvedOptions().maximumFractionDigits],
];
const shops = [];

const seed = async db => {
  const branches = db.collection('branches');
  const { _id, ...bakery } = await branches.findOne({ branch_name: 'Test Bakery' });
  for (const [branch_name, currency, sign, digits] of cases) {
    const { insertedId } = await branches.insertOne({
      ...bakery, branch_name, currency, currency_type: [], sales_prefix: branch_name[0],
    });
    await db.collection('users').updateOne({ username: 'bakery' }, {
      $push: { branch_access: { branch_id: insertedId, branch_name } },
    });
    shops.push([String(insertedId), sign, digits]);
  }
  shops.push([String(_id), '₹', 2]);
};

module.exports = async page => {
  assert.ok(['127.0.0.1', 'localhost'].includes(new URL(page.url()).hostname));
  await page.waitForFunction(() => location.hash === '#/dashboard' && window.PosnicPro?.settings?.listBranchName);
  const verify = async ([id, sign, digits]) => {
    await page.waitForFunction((outlet, symbol, places) =>
      PosnicPro.local.get('branch_id_set') === outlet &&
      PosnicPro.local.get('currencySign') === symbol && PosnicPro.sales.currencyDigits === places &&
      PosnicPro.local.get('checkout_digits_' + outlet) === String(places),
    { timeout: 15000 }, id, sign, digits);
    console.log('STATE branch currency', sign, digits);
  };
  await verify(shops.at(-1));
  for (const shop of shops) {
    const response = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/users/changeBranch'));
    await page.evaluate(id => { location.hash = '#/branches/' + id + '/change'; }, shop[0]);
    assert.equal((await response).status(), 200);
    await verify(shop);
  }
};
module.exports.seed = seed;
