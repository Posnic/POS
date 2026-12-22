'use strict';
const moment = require('moment-timezone');
const { reportableSales } = require('../helpers/reportable-sales');
const {
  dailyWindow,
  units,
  currencyProjection,
  recordedCurrency,
  series,
} = require('./ai-assist-daily-ledger');
const { format } = require('./ai-assist-stock-value');
const intent = 'daily_discounts';
const source = 'Recorded sales discounts';

function matches(text) {
  return (
    /\bdiscount(?:s|ed|ing)?\b/i.test(text) &&
    /\b(?:daily|trends?|chart|graph|by date|by day|each day|per day|day.by.day|over time)\b/i.test(
      text
    ) &&
    !/\b(?:apply|give a|add|set|make|issue|create|update|change|remove|enable|disable|schedule|how to|purchase|supplier|refunds?|returns?)\b/i.test(
      text
    )
  );
}

function unavailable(answer) {
  return { answer, source, metrics: [] };
}
async function read(model, range, question) {
  const { start, end, zone, totals, error } = dailyWindow(model, range);
  if (error) return unavailable(error);
  if (
    /\b(?:only|except|excluding|including|sku|cash|upi|card|branches|stores|outlets|employees?|staff|cashiers?|salesperson|customers?|online|offline|monthly|weekly|hourly|coupons?|loyalty|rewards?|rate|percentage|percent|average|compare|versus|vs|categories|category|products?|items?|manual|by user)\b|%/i.test(
      question
    )
  )
    return unavailable(
      'This daily trend covers line and bill discount amounts across the current outlet. Remove the extra filter to see it.'
    );
  const branch = await (
    await model.getCollection('branches')
  ).findOne({ _id: model.branchId, license: model.licenseId });
  if (!branch) throw Error('Missing outlet.');
  const sales = await model.getCollection('sales');
  const filter = model.getContextMatch({
    ...reportableSales(),
    date: { $gte: start, $lte: end },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
    training: { $ne: true },
    is_training: { $ne: true },
  });
  const projection = {
    date: 1,
    ...currencyProjection,
    discount: 1,
    sale_extra_discount: 1,
    extra_discount: 1,
    refund_reconciliation_pending: 1,
  };
  let code,
    digits,
    lineTotal = 0n,
    billTotal = 0n,
    count = 0;
  const invalid = () =>
    unavailable(
      'A bill has incomplete discount or return records. Review it in Sales History before using these totals.'
    );
  for await (const sale of sales.find(filter, { projection }).maxTimeMS(15000)) {
    const currency = recordedCurrency(sale, branch);
    if (!currency || sale.refund_reconciliation_pending) return invalid();
    if (code && (currency.currencyCode !== code || currency.currencyDigits !== digits))
      return unavailable(
        'The bills use different currencies or precision. Choose a shorter period to avoid combining values.'
      );
    code = currency.currencyCode;
    digits = currency.currencyDigits;
    // These saved amounts are net of returns. The raw extra_discount may
    // instead be a percentage and cannot substitute for sale_extra_discount.
    if (sale.sale_extra_discount == null && units(sale.extra_discount ?? 0, 10) !== 0n)
      return invalid();
    const line = units(sale.discount ?? 0, digits),
      bill = units(sale.sale_extra_discount ?? 0, digits);
    if (line === null || bill === null) return invalid();
    if (line + bill === 0n) continue;
    const row = totals.get(moment(sale.date).tz(zone).format('YYYY-MM-DD'));
    row.amount += line + bill;
    row.count++;
    lineTotal += line;
    billTotal += bill;
    count++;
  }
  if (!count)
    return unavailable('No line or bill discounts were recorded on posted sales in this period.');
  const total = lineTotal + billTotal;
  if (total > BigInt(Number.MAX_SAFE_INTEGER) / 2n) return invalid();
  const money = (n) => code + ' ' + format(n, digits);
  const rows = series(totals, digits);
  const peak = rows.reduce((a, b) => (a[1] >= b[1] ? a : b));
  const unique = rows.length > 1 && rows.filter((row) => row[1] === peak[1]).length === 1;
  return {
    answer:
      money(total) +
      ' in discounts across ' +
      count +
      ' bill' +
      (count === 1 ? '' : 's') +
      '.' +
      (unique
        ? ' Discounts peaked at ' + money(totals.get(peak[0]).amount) + ' on ' + peak[0] + '.'
        : ''),
    source,
    link: '#/sales',
    presentation: {
      version: 1,
      title: 'Daily discounts',
      currency: code,
      columns: ['Sale date', 'Discounts (' + code + ')', 'Discounted bills'],
      rows,
      chartColumn: 1,
      currencyColumn: 1,
      currencyDigits: digits,
      timeAxis: 'day',
      paginate: rows.length > 31,
      stats: [
        ['Discounts', money(total)],
        ['Discounted bills', count],
        ['Line discounts', money(lineTotal)],
        ['Bill discounts', money(billTotal)],
      ],
      note: 'By local sale date, after returns. Excludes coupons and loyalty redemptions. A bill with both discount types counts once.',
    },
  };
}
module.exports = { intent, matches, read };
