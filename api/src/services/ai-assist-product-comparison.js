'use strict';

const { ObjectId } = require('mongodb');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const { purchaseProductScope } = require('./purchase-visibility');
const { policy } = require('../utils/currency');
const { checkedAmount } = require('./ai-assist-recorded-sales');
const { productProfit } = require('./ask-posnic-product-profit');

// Only a short substitution may inherit the immediately preceding report.
// Let the existing date, metric and window handlers resolve those requests.
function substitution(text) {
  const match =
    /^(?:(?:what|how) about |and |instead (?:use )?|for |(sku[: ]+))(.{1,120}?)\s*[?!]*$/i.exec(
      text.trim()
    );
  if (!match) return;
  const name = match[2].trim();
  if (!name) return;
  if (match[1]) return { sku: name };
  if (/^(?:sku[: ]+)/i.test(name)) return { sku: name.replace(/^sku[: ]+/i, '') };
  if (
    /\b(?:today|yesterday|tomorrow|weeks?|months?|days?|years?|branches|outlets|sales|revenue|profit|margin|cashiers?|inventory|stock|tax|payments?|discounts?|refunds?|customers?|expenses?|suppliers?|cash|all time)\b/i.test(
      name
    )
  )
    return;
  return { name };
}

function followup(selection, previous) {
  if (!selection || !previous) return;
  const scope = previous.scope;
  if (!scope?.branch_id || !scope.from || !scope.to) return;
  if (
    !(
      previous.intent === 'comparison' &&
      scope.product_id &&
      previous.comparison_metric === 'sales'
    ) &&
    !(previous.intent === 'clarification' && previous.product_choice)
  )
    return;
  return {
    intent: 'comparison',
    comparison_metric: 'sales',
    period: previous.period,
    sales_branch: scope.branch_id,
    product_selection: selection,
    product_period: scope,
  };
}

function movement(group, code) {
  const {
    units: [a, b],
    average: [before, after],
    digits,
  } = group;
  if (!a || !b)
    return !a ? 'No units sold in the earlier period.' : 'No units sold in the current period.';
  if (group.mixedUnits) return 'The recorded units differ, so quantities cannot be compared.';
  return (
    'Units ' +
    a +
    ' → ' +
    b +
    ' · Avg/unit ' +
    code +
    ' ' +
    before.toFixed(digits) +
    ' → ' +
    after.toFixed(digits) +
    '.'
  );
}

async function compareProduct(req, model, selection, previous, current, explain) {
  if (
    !moduleAccessAllowed(req.user, 'item', 'read') ||
    !moduleAccessAllowed(req.user, 'sales', 'read')
  )
    throw Object.assign(new Error('Item and sales access are required.'), { statusCode: 403 });
  const filter = await purchaseProductScope(req.tenantContext);
  const items = await model.getCollection('items');
  const key = selection.id
    ? { _id: new ObjectId(selection.id) }
    : selection.sku
      ? { itemid: selection.sku }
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
        ? 'More than one item matches. Reply with SKU followed by its code.'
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
      const group = currencies.get(code) || {
        digits,
        values: [0, 0],
        units: [0, 0],
        average: [0, 0],
        unit: row.firstUnit,
      };
      if (
        !row.complete ||
        !Number.isFinite(Number(row.units)) ||
        Number(row.units) <= 0 ||
        group.digits !== digits ||
        typeof code !== 'string' ||
        !/^([A-Z]{3}|\p{Sc})$/u.test(code)
      )
        throw Object.assign(
          new Error('Check product amounts, returns and currency precision before comparing.'),
          { statusCode: 409 }
        );
      group.units[index] = Number(row.units);
      if (explain) group.average[index] = checkedAmount(row.average, digits);
      group.mixedUnits = group.unit !== row.firstUnit;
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
    answers.push(
      name + ' before tax · ' + code + ' ' + a.toFixed(digits) + ' → ' + b.toFixed(digits) + '.'
    );
    if (explain) answers.push(movement(currencies.get(code), code));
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
// The report note retains both full timestamps and the outlet time zone.
// Only share a year or cut-off time when the two ranges actually agree.
function shortDates(start, end, from, to) {
  if (
    !start.isSame(end, 'month') ||
    !from.isSame(to, 'month') ||
    end.format('HH:mm') !== to.format('HH:mm')
  )
    return;
  const span = (a, b, year) =>
    (a.isSame(b, 'day') ? '' : a.format('D') + '–') + b.format(year ? 'D MMM YYYY' : 'D MMM');
  return (
    span(start, end, !end.isSame(to, 'year')) +
    ' → ' +
    span(from, to, true) +
    (to.isSame(to.clone().endOf('day')) ? '' : ' · ' + to.format('HH:mm'))
  );
}
module.exports = { compareProduct, substitution, followup, shortDates };
