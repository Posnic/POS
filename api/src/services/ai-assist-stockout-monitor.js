'use strict';

const moment = require('moment-timezone');
const { ObjectId } = require('mongodb');
const { activeCatalog } = require('./ask-posnic-catalog');

// Read only completed ledger intervals. An item can sell out and be replenished
// between checks, so the current balance alone cannot identify these events.
async function stockoutReport(model, schedule, at, branch) {
  const from = schedule.stock_checked_until || schedule.created_at;
  if (!from || !(at > from)) throw new Error('Invalid stock monitoring interval.');
  const filter = model.getContextMatch({
    ...(schedule.stock_after_id
      ? { $or: [{ date: { $gt: from } }, { date: from, _id: { $gt: schedule.stock_after_id } }] }
      : {}),
    date: { $gte: from, $lt: at },
    stocklog: { $ne: false },
    is_training: { $ne: true },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
  });
  if (schedule.stock_target !== undefined) {
    const spec = schedule.stock_target;
    if (!spec?.id || spec.below !== 0 || spec.inclusive !== true)
      throw new Error('Review the selected product alert.');
    const { target } = await require('./ai-assist-product-watch').read(
      { licenseId: schedule.license, branchId: schedule.branch_id },
      spec
    );
    filter.view_item_id = { $in: [new ObjectId(target.id), target.id] };
  }
  const demo = await require('./demo-data').filter({
    branchId: model.branchId,
    licenseId: model.licenseId,
  });
  const { branch_id: outlet, ...catalog } = model.getContextMatch(activeCatalog());
  const balance = (input) => ({
    $cond: [
      { $in: [{ $type: input }, ['double', 'decimal', 'int', 'long', 'string']] },
      { $convert: { input, to: 'double', onError: null, onNull: null } },
      null,
    ],
  });
  const logs = await model.getCollection('stocklogs');
  await require('../db/ensure-index').ensureIndexOnce(logs, {
    license: 1,
    branch_id: 1,
    date: 1,
    _id: 1,
  });
  const events = await logs
    .aggregate(
      [
        { $match: { ...filter, ...demo } },
        { $sort: { date: 1, _id: 1 } },
        {
          $project: {
            date: 1,
            before: balance('$opening_balance'),
            after: balance('$closing_balance'),
            item: {
              $convert: { input: '$view_item_id', to: 'objectId', onError: null, onNull: null },
            },
          },
        },
        {
          $match: {
            before: { $gt: 0, $lte: Number.MAX_VALUE },
            after: { $gte: -Number.MAX_VALUE, $lte: 0 },
          },
        },
        {
          $lookup: {
            from: 'items',
            localField: 'item',
            foreignField: '_id',
            pipeline: [
              {
                $match: {
                  ...catalog,
                  ...demo,
                  track_inventory: { $in: [true, 'true'] },
                  $or: [
                    { 'branch_access.branch_id': outlet },
                    { 'branch_access.0': { $exists: false }, branch_id: outlet },
                  ],
                },
              },
              {
                $project: {
                  name: 1,
                  itemid: 1,
                  sku: 1,
                  available_quantity: 1,
                  'branch_access.branch_id': 1,
                },
              },
            ],
            as: 'product',
          },
        },
        { $unwind: '$product' },
        { $limit: 501 },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  // A bulk update may write hundreds of movements in the same millisecond.
  const selected = events.slice(0, 500);
  const boundary = events.length > 500 ? selected.at(-1) : null;
  const until = boundary ? boundary.date : at;
  const rows = selected.map((e) => {
    const item = e.product;
    const sku = item.itemid || item.sku;
    const qty = String(item.available_quantity ?? '').trim();
    const shared =
      Array.isArray(item.branch_access) &&
      new Set(item.branch_access.map((b) => String(b?.branch_id))).size > 1;
    const status = shared
      ? 'Shared balance'
      : qty && Number.isFinite(Number(qty))
        ? Number(qty) > 0
          ? 'Restocked'
          : 'Out of stock'
        : 'Check stock';
    return [
      String(item.name || 'Item') + (sku ? ' · ' + sku : ''),
      moment.tz(e.date, schedule.timezone).format('D MMM HH:mm:ss'),
      String(e.before) + ' to ' + String(e.after),
      status,
    ];
  });
  return {
    branch,
    quiet: rows.length === 0,
    metrics: [],
    monitorTitle: 'Stockout alert',
    source: 'Outlet stock movements',
    range: { starting_date: from, ending_date: boundary ? until : new Date(+until - 1) },
    stockCheckedUntil: until,
    stockAfterId: boundary?._id || null,
    answer:
      rows.length +
      ' recorded stockout' +
      (rows.length === 1 ? '' : 's') +
      '. ' +
      rows.filter((r) => r[3] === 'Restocked').length +
      ' already restocked. Check current availability before ordering.' +
      (boundary ? ' More movements will follow on the next check.' : ''),
    tables: [
      {
        title: 'Products that ran out',
        columns: ['Product', 'Time', 'Balance', 'Now'],
        rows,
        note:
          'Active tracked products with recorded balances only. Repeated stockouts appear separately.' +
          (rows.some((r) => r[3] === 'Shared balance')
            ? ' Check shared balances at this outlet before reordering.'
            : ''),
      },
    ],
  };
}

module.exports = { stockoutReport };
