'use strict';
const { postedSales, reportStockUnits } = require('../helpers/reportable-sales');
const { activeCatalog } = require('./ask-posnic-catalog');

// An explicit full-history stock check still runs the scoped, time-limited
// aggregation. Never extend custom date windows or other ranking types.
function recordedHistory(intent, from, to) {
  return intent === 'no_sale_items' && from === null && +to <= Date.now();
}
function unsoldHistory(question) {
  const text = question
    .trim()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ');
  // “आज तक” covers the outlet's history. “आज अभी तक” starts today.
  if (
    /^आज तक (?:किन|कौन सी) (?:चीज़ों|चीजों|वस्तुओं|उत्पादों) की (?:एक भी|कोई) बिक्री नहीं हुई(?: है)?$/u.test(
      text.normalize('NFC').trim()
    )
  )
    return true;
  // Match the whole request so a shorter period or another branch cannot
  // silently become the entire history of the current outlet.
  const subject = text
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\b(have|has)n't\b/g, '$1 not')
    .replace(
      /^(?:please )?(?:(?:show|list|find)(?: me)? |which |what (?:are )?)?(?:all )?(?:the )?/,
      ''
    )
    .replace(/ (?:at|in) this (?:branch|outlet)$/, '');
  const history = / (?:ever|(?:for )?all[ -]time|since (?:we opened|opening|the beginning))$/;
  const explicit = history.test(subject);
  const request = subject.replace(history, '');
  if (/^unsold (?:stock|items|products|skus)$/.test(request)) return explicit;
  const product = /^(?:(?:in[ -]stock|stocked) )?(?:products|items|skus) (.+)$/.exec(request);
  if (!product) return false;
  const predicate = product[1]
    .replace(/^(?:that|which) /, '')
    .replace(/^(?:we have|have we) /, 'have ');
  if (/^(?:(?:have|has) )?never (?:been )?sold(?: even once)?$/.test(predicate)) return true;
  if (/^(?:have|has) not (?:been )?sold even once$/.test(predicate)) return true;
  return (
    explicit &&
    /^(?:(?:(?:with|had|have) )?(?:zero|no) sales|(?:have|has) not (?:been )?sold(?: at all)?)$/.test(
      predicate
    )
  );
}
function scopedMatch(model, range, intent) {
  if (!model?.branchId || !model?.licenseId)
    throw new Error('An authenticated shop and outlet are required.');
  const from = new Date(range?.start_date),
    to = new Date(range?.end_date);
  if (
    !Number.isFinite(+from) ||
    !Number.isFinite(+to) ||
    (+to - +from > 367 * 86400000 && !recordedHistory(intent, range?.start_date, to))
  )
    throw new Error('Choose a valid report period up to one year.');
  return model.getContextMatch({
    date: range.start_date === null ? { $lte: to } : { $gte: from, $lte: to },
    ...postedSales(),
  });
}
const string = (value) => ({ $convert: { input: value, to: 'string', onError: '', onNull: '' } });
const number = (value) => ({ $convert: { input: value, to: 'double', onError: 0, onNull: 0 } });
const segments = require('./ai-assist-customer-segments');
const stockQuery = require('../utils/stock-report-query');
const { branchScope } = require('../utils/item-barcodes');

async function read(model, range, intent, fullRanking = false) {
  const match = scopedMatch(model, range, intent);
  const sales = await model.getCollection('sales');
  let pipeline;
  if (['slow_items', 'no_sale_items', 'inventory_health'].includes(intent)) {
    // Restrict the sort to the requested top ten in each facet. Both
    // inventory-health rankings use the same sales and stock observations.
    const rank = { $sort: { units: 1, stock: -1, label: 1, _id: 1 } };
    // Receipts belong to the selling outlet. Current stock follows explicit
    // product assignments, with branch_id as the legacy fallback.
    const { branch_id, ...catalogScope } = model.getContextMatch();
    const limit = 10;
    const top = [rank, { $limit: limit }];
    const count = [{ $count: 'value' }];
    // The overall top ten is contained in the union of the top ten from
    // each partition. Keep the database collation and ID tie-breaker when
    // merging those candidates, including any negative net quantities.
    const partitions = [
      {
        $group: {
          _id: { $eq: ['$units', 0] },
          total: { $sum: 1 },
          best: { $topN: { sortBy: rank.$sort, output: '$$ROOT', n: limit } },
        },
      },
      {
        $facet: {
          rows: [{ $unwind: '$best' }, { $replaceWith: '$best' }, ...top],
          count: [{ $group: { _id: null, value: { $sum: '$total' } } }],
          unsoldRows: [
            { $match: { _id: true } },
            { $unwind: '$best' },
            { $replaceWith: '$best' },
            rank,
          ],
          unsoldCount: [{ $match: { _id: true } }, { $project: { value: '$total' } }],
        },
      },
    ];
    const combined = intent === 'inventory_health';
    // Group sales and scoped catalog entries once by product ID. This
    // includes unsold stock without running a sales query for every item.
    pipeline = [
      { $match: match },
      { $unwind: '$items' },
      {
        $project: {
          _id: string({ $ifNull: ['$items.item_id', '$items.item'] }),
          units: reportStockUnits(),
        },
      },
      {
        $unionWith: {
          coll: 'items',
          pipeline: [
            {
              $match: {
                ...catalogScope,
                ...branchScope(branch_id),
                ...activeCatalog(),
                track_inventory: { $in: [true, 'true'] },
              },
            },
            {
              $project: {
                _id: string('$_id'),
                label: '$name',
                stock: number('$available_quantity'),
                unit: { $ifNull: ['$unit', ''] },
              },
            },
            { $match: { stock: { $gt: 0 } } },
          ],
        },
      },
      {
        $group: {
          _id: '$_id',
          units: { $sum: '$units' },
          stock: { $max: '$stock' },
          label: { $max: '$label' },
          unit: { $max: '$unit' },
        },
      },
      { $match: { stock: { $gt: 0 }, ...(intent === 'no_sale_items' ? { units: 0 } : {}) } },
      ...(fullRanking ? [rank] : combined ? partitions : [{ $facet: { rows: top, count } }]),
    ];
  } else if (intent === 'category_performance') {
    return require('./ai-assist-category-revenue').read(model, sales, match);
  } else if (intent === 'customer_segments' || intent === 'customer_average') {
    return segments.read(model, sales, match);
  } else throw new Error('Unsupported commerce insight.');
  const result = await stockQuery(sales, pipeline);
  if (fullRanking) return stockRows({ rows: result, count: [{ value: result.length }] });
  const data = result[0] || {};
  if (intent === 'inventory_health') {
    return {
      slow_items: stockRows(data),
      no_sale_items: stockRows({ rows: data.unsoldRows, count: data.unsoldCount }),
    };
  }
  return stockRows(data);
}

function stockRows(data) {
  return {
    rows: (data.rows || []).map((row) => ({
      id: row._id,
      label: row.label || 'Unnamed item',
      units: Number(row.units || 0),
      stock: Number(row.stock || 0),
      unit: row.unit || '',
    })),
    count: data.count?.[0]?.value || 0,
  };
}

function answer(data, intent, period, question = '') {
  const selected =
    period === 'all_time' ? 'all available outlet history' : String(period).replace(/_/g, ' ');
  if (['slow_items', 'no_sale_items'].includes(intent))
    return {
      answer: data.count
        ? intent === 'no_sale_items'
          ? `${data.count} stocked ${data.count === 1 ? 'product' : 'products'} had no recorded sales for ${selected}.`
          : `The slowest-selling stocked products for ${selected}. Showing ${data.rows.length} of ${data.count} eligible products. Quantities follow completed and partially returned sales; inactive and out-of-stock items are excluded.`
        : `No eligible stocked products ${intent === 'no_sale_items' ? 'without recorded sales ' : ''}were found for ${selected}.`,
      metrics: data.rows.map((row) => ({
        label: row.label,
        value: `${row.units} sold · ${row.stock}${row.unit ? ` ${row.unit}` : ''} in stock`,
      })),
      presentation: {
        version: 1,
        title: intent === 'no_sale_items' ? 'Stock without sales' : 'Slow-moving stock',
        ...(intent === 'no_sale_items' && data.rows.length < data.count
          ? { note: `Showing ${data.rows.length} of ${data.count} eligible products.` }
          : {}),
        columns: ['Product', 'Units sold', 'In stock', 'Unit'],
        itemIds: data.rows.map((row) => row.id),
        rows: data.rows.map((row) => [row.label, row.units, row.stock, row.unit]),
        stats: [['Eligible products', data.count]],
      },
      source: 'Sales quantities and current inventory',
      link: '#/itemReport',
    };
  if (intent === 'category_performance')
    return require('./ai-assist-category-revenue').answer(
      data,
      selected,
      /\b(?:pareto|concentration)\b/i.test(question)
    );
  if (intent === 'customer_average') return segments.average(data, selected);
  return segments.answer(data, selected);
}

module.exports = { read, answer, recordedHistory, unsoldHistory };
