'use strict';
const moment = require('moment-timezone');
const {
  dailyWindow,
  units,
  currencyProjection,
  recordedCurrency,
  series,
} = require('./ai-assist-daily-ledger');
const { reportableSales } = require('../helpers/reportable-sales');
const { format } = require('./ai-assist-stock-value');
const intent = 'daily_refunds';

function matches(text) {
  // A dated total reads posted return events. An actual refund request,
  // a specific bill or a filtered subtotal must stay on its own route.
  const total =
    /^(?:how much (?:did (?:we|i) refund|(?:was|has been) refunded|have (?:we|i) refunded)|(?:what (?:is|was|were)|show(?: me)?) (?:the |our )?(?:total refunds?|refund totals?|amount refunded)|how many refunds? (?:did (?:we|i) (?:issue|process)|were (?:issued|processed))) (?:for )?(?:today|yesterday|(?:this|last|previous) (?:week|month|year))[?!.]*$/i;
  if (total.test(text.trim().replace(/\s+/g, ' '))) return true;
  return (
    /\b(?:refunds?|returns?|refunded)\b/i.test(text) &&
    /\b(?:daily|trends?|chart|graph|by date|by day|each day|per day|day.by.day|over time)\b/i.test(
      text
    ) &&
    !/\b(?:issue|give a|make a|process|purchase|supplier|vendor|how to|tax|inventory|items?|products?|customers?|cashiers?|employee|discount|rate|ratio|vs|versus|compare)\b/i.test(
      text
    )
  );
}

function unavailable(reason) {
  return { answer: reason, source: 'Recorded returns', metrics: [] };
}
async function read(model, range, question) {
  const { start, end, zone, totals, error } = dailyWindow(model, range);
  if (error) return unavailable(error);
  if (
    /\b(?:only|except|for sku|cash|upi|card|branches|stores|outlets|employee|staff|salesperson|by customer|online|offline|monthly|weekly|hourly)\b/i.test(
      question
    )
  )
    return unavailable(
      'Daily refunds include all recorded sales returns at the current outlet. Remove the extra filter to see this trend.'
    );
  const branch = await (
    await model.getCollection('branches')
  ).findOne({ _id: model.branchId, license: model.licenseId });
  if (!branch) throw Error('Missing outlet.');
  const sales = await model.getCollection('sales');
  const window = { $gte: start, $lte: end };
  const filter = model.getContextMatch({
    ...reportableSales(['PartialReturn', 'FullReturn']),
    deleted: { $ne: true },
    is_deleted: { $ne: true },
    training: { $ne: true },
    is_training: { $ne: true },
    $or: [
      { 'items_return.returnArray.returnDate': window },
      { 'return_refund_transactions.created_at': window },
      // Legacy records can have text timestamps or missing dates. Verify them before reporting.
      { items_return: { $elemMatch: { 'returnArray.returnDate': { $not: { $type: 'date' } } } } },
      { return_refund_transactions: { $elemMatch: { created_at: { $not: { $type: 'date' } } } } },
    ],
  });
  const projection = {
    ...currencyProjection,
    refund_reconciliation_pending: 1,
    'items_return.returnArray.returnDate': 1,
    'items_return.returnArray.returnId': 1,
    'items_return.returnArray.itemsTotalAmount': 1,
    'return_refund_transactions.return_id': 1,
    'return_refund_transactions.created_at': 1,
    'return_refund_transactions.amount': 1,
  };
  let code,
    digits,
    total = 0n,
    count = 0;
  const incomplete = () =>
    unavailable(
      'A return has incomplete or inconsistent records. Reconcile returns in Sales History before using the daily totals.'
    );
  for await (const sale of sales.find(filter, { projection }).maxTimeMS(15000)) {
    if (
      (sale.items_return != null && !Array.isArray(sale.items_return)) ||
      (sale.return_refund_transactions != null && !Array.isArray(sale.return_refund_transactions))
    )
      return incomplete();
    const recorded = recordedCurrency(sale, branch);
    if (!recorded) return incomplete();
    const markers = new Map();
    function parse(eventDate, amount) {
      if (
        !(eventDate instanceof Date) &&
        typeof eventDate !== 'string' &&
        typeof eventDate !== 'number'
      )
        return null;
      const stamp = +new Date(eventDate);
      const value = units(amount, recorded.currencyDigits);
      return Number.isFinite(stamp) && value !== null ? { stamp, units: value } : null;
    }
    // A native return writes a line snapshot and a payment marker. Reconcile
    // them by receipt-local return ID instead of summing both collections.
    for (const entry of sale.return_refund_transactions || []) {
      const record = parse(entry?.created_at, entry?.amount);
      if (!record || !entry.return_id || markers.has(entry.return_id)) return incomplete();
      markers.set(entry.return_id, record);
    }
    const seen = new Set();
    for (const block of sale.items_return || []) {
      const entries = Array.isArray(block?.returnArray) ? block.returnArray : [block?.returnArray];
      for (const item of entries) {
        const record = parse(item?.returnDate, item?.itemsTotalAmount);
        if (!record || !item.returnId || seen.has(item.returnId)) return incomplete();
        seen.add(item.returnId);
        const marker = markers.get(item.returnId);
        if (marker && (marker.units !== record.units || marker.stamp !== record.stamp))
          return incomplete();
        markers.delete(item.returnId);
        if (record.stamp < +start || record.stamp > +end) continue;
        if (sale.refund_reconciliation_pending || !recorded.currencyCode) return incomplete();
        if (count && (code !== recorded.currencyCode || digits !== recorded.currencyDigits))
          return unavailable(
            'The selected period has different currencies or currency precision. Choose a shorter period to avoid combining values.'
          );
        code = recorded.currencyCode;
        digits = recorded.currencyDigits;
        const row = totals.get(moment(record.stamp).tz(zone).format('YYYY-MM-DD'));
        row.amount += record.units;
        row.count++;
        total += record.units;
        count++;
      }
    }
    if (markers.size) return incomplete();
  }
  if (!count) return unavailable('No sales returns were recorded in this period.');
  if (total > BigInt(Number.MAX_SAFE_INTEGER) / 2n) return incomplete();
  const money = (n) => code + ' ' + format(n, digits);
  const rows = series(totals, digits);
  const peak = rows.reduce((best, row) => (row[1] > best[1] ? row : best));
  const leaders = rows.filter((row) => row[1] === peak[1]);
  return {
    answer:
      money(total) +
      ' across ' +
      count +
      ' recorded sales return' +
      (count === 1 ? '' : 's') +
      '.' +
      (total > 0n && rows.length > 1 && leaders.length === 1
        ? ' The highest refund amount was ' +
          money(totals.get(peak[0]).amount) +
          ' on ' +
          peak[0] +
          '.'
        : ''),
    source: 'Recorded returns',
    link: '#/sales',
    presentation: {
      version: 1,
      title: 'Daily refunds',
      currency: code,
      columns: ['Return date', 'Refunds (' + code + ')', 'Returns'],
      rows,
      chartColumn: 1,
      currencyColumn: 1,
      currencyDigits: digits,
      timeAxis: 'day',
      paginate: rows.length > 31,
      stats: [
        ['Refunds', money(total)],
        ['Returns', count],
      ],
      note: 'Grouped by local return date, including returns on earlier sales. These are POS records. External settlement is not verified.',
    },
  };
}
module.exports = { matches, read, intent };
