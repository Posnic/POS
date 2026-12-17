'use strict';
const { postedSales, reportStockUnits } = require('../helpers/reportable-sales');
const { activeCatalog } = require('./ask-posnic-catalog');

function scopedMatch(model, range) {
  if (!model?.branchId || !model?.licenseId)
    throw new Error('An authenticated shop and outlet are required.');
  const from = new Date(range?.start_date),
    to = new Date(range?.end_date);
  if (!Number.isFinite(+from) || !Number.isFinite(+to) || +to - +from > 367 * 86400000)
    throw new Error('Choose a valid report period up to one year.');
  return model.getContextMatch({
    date: { $gte: from, $lte: to },
    ...postedSales(),
  });
}
const string = (value) => ({ $convert: { input: value, to: 'string', onError: '', onNull: '' } });
const number = (value) => ({ $convert: { input: value, to: 'double', onError: 0, onNull: 0 } });
const segments = require('./ai-assist-customer-segments');

async function read(model, range, intent) {
  const match = scopedMatch(model, range);
  const sales = await model.getCollection('sales');
  let pipeline;
  if (['slow_items', 'no_sale_items'].includes(intent)) {
    // Aggregate sales once, then join the scoped catalog by union/group. This
    // includes unsold stock without running a sales query for every item.
    pipeline = [
      { $match: match },
      { $unwind: '$items' },
      {
        $group: {
          _id: string({ $ifNull: ['$items.item_id', '$items.item'] }),
          units: { $sum: reportStockUnits() },
        },
      },
      {
        $unionWith: {
          coll: 'items',
          pipeline: [
            {
              $match: model.getContextMatch({
                ...activeCatalog(),
                track_inventory: { $in: [true, 'true'] },
              }),
            },
            { $set: { stock: number('$available_quantity') } },
            { $match: { stock: { $gt: 0 } } },
            {
              $project: {
                _id: string('$_id'),
                label: '$name',
                stock: 1,
                unit: { $ifNull: ['$unit', ''] },
                catalog: { $literal: 1 },
                units: { $literal: 0 },
              },
            },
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
          catalog: { $max: '$catalog' },
        },
      },
      { $match: { catalog: 1, ...(intent === 'no_sale_items' ? { units: 0 } : {}) } },
      { $sort: { units: 1, stock: -1, label: 1, _id: 1 } },
      { $facet: { rows: [{ $limit: 10 }], count: [{ $count: 'value' }] } },
    ];
  } else if (intent === 'category_performance') {
    return require('./ai-assist-category-revenue').read(model,sales,match);
  } else if (intent === 'customer_segments') {
    return segments.read(model,sales,match);
  } else throw new Error('Unsupported commerce insight.');
  const result = await sales
    .aggregate(pipeline, { maxTimeMS: 15000, allowDiskUse: true })
    .toArray();
  const data = result[0] || {};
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

function answer(data, intent, period, question='') {
  const selected = String(period).replace(/_/g, ' ');
  if (['slow_items', 'no_sale_items'].includes(intent))
    return {
      answer: data.count
        ? `${intent === 'no_sale_items' ? `${data.count} stocked products had no recorded sales` : 'The slowest-selling stocked products'} for ${selected}. Showing ${data.rows.length} of ${data.count} eligible products. Quantities follow completed and partially returned sales; inactive and out-of-stock items are excluded.`
        : `No eligible stocked products ${intent === 'no_sale_items' ? 'without recorded sales ' : ''}were found for ${selected}.`,
      metrics: data.rows.map((row) => ({
        label: row.label,
        value: `${row.units} sold · ${row.stock}${row.unit ? ` ${row.unit}` : ''} in stock`,
      })),
      presentation: {
        version: 1, title: intent === 'no_sale_items' ? 'Stock without sales' : 'Slow-moving stock',
        columns: ['Product', 'Units sold', 'In stock', 'Unit'],
        itemIds: data.rows.map(row => row.id),
        rows: data.rows.map(row => [row.label, row.units, row.stock, row.unit]),
        stats: [['Eligible products', data.count]],
      },
      source: 'Sales quantities and current inventory',
      link: '#/itemReport',
    };
  if (intent === 'category_performance') return require('./ai-assist-category-revenue').answer(data,selected,/\b(?:pareto|concentration)\b/i.test(question));
  return segments.answer(data,selected);

}

module.exports = { read, answer };
