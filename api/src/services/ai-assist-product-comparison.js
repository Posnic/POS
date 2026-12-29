'use strict';

const { ObjectId } = require('mongodb');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const { purchaseProductScope } = require('./purchase-visibility');
const { policy } = require('../utils/currency');
const { checkedAmount } = require('./ai-assist-recorded-sales');
const { productProfit } = require('./ask-posnic-product-profit');

async function compareProduct(req, model, selection, previous, current) {
  if (
    !moduleAccessAllowed(req.user, 'item', 'read') ||
    !moduleAccessAllowed(req.user, 'sales', 'read')
  )
    throw Object.assign(new Error('Item and sales access are required.'), { statusCode: 403 });
  const filter = await purchaseProductScope(req.tenantContext);
  const items = await model.getCollection('items');
  const key = selection.id
    ? { _id: new ObjectId(selection.id) }
    : { $or: [{ name: selection.name }, { itemid: selection.name }] };
  const found = await items
    .find(
      {
        $and: [filter, key],
        deleted: { $ne: true },
        is_deleted: { $ne: true },
        training: { $ne: true },
        is_training: { $ne: true },
      },
      { projection: { name: 1, itemid: 1 } }
    )
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (found.length !== 1)
    return {
      intent: 'clarification',
      answer: found.length
        ? 'More than one item matches. Repeat the comparison with its unique SKU.'
        : 'I couldn’t find that item at this outlet. Check the name or SKU and repeat the comparison.',
    };
  const id = String(found[0]._id),
    name = found[0].name || found[0].itemid;
  const currencies = new Map();
  for (const [index, range] of [previous, current].entries()) {
    const { groups, outlet } = await productProfit(model, range, null, 'product_revenue', null, id);
    for await (const row of groups) {
      const code = row._id.code;
      const digits = policy({
        currencyCode: code,
        currencyDigits:
          row.digits ?? (code === outlet.currencyCode ? outlet.currencyDigits : undefined),
      }).currencyDigits;
      const group = currencies.get(code) || { digits, values: [0, 0] };
      if (
        !row.complete ||
        group.digits !== digits ||
        typeof code !== 'string' ||
        !/^([A-Z]{3}|\p{Sc})$/u.test(code)
      )
        throw Object.assign(
          new Error('Check product amounts, returns and currency precision before comparing.'),
          { statusCode: 409 }
        );
      group.values[index] = checkedAmount(row.revenue, digits);
      currencies.set(code, group);
    }
  }
  const views = [],
    answers = [];
  for (const [
    code,
    {
      digits,
      values: [a, b],
    },
  ] of currencies) {
    const title = name + ' · Revenue before tax';
    answers.push(title + ' (' + code + ') ' + a.toFixed(digits) + ' → ' + b.toFixed(digits) + '.');
    views.push({
      version: 1,
      title,
      columns: ['Period', 'Revenue (' + code + ')'],
      rows: [
        ['Previous period', a],
        ['Current period', b],
      ],
      chartColumn: 1,
      currencyColumn: 1,
      currencyDigits: digits,
    });
  }
  return {
    productId: id,
    source: 'Product revenue before tax',
    answer: answers.join('\n') || 'No recorded sales for ' + name + ' in either period.',
    ...(views.length === 1
      ? { presentation: views[0] }
      : views.length
        ? { presentations: views }
        : {}),
  };
}
module.exports = { compareProduct };
