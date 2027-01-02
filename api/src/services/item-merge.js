'use strict';

const { createHash } = require('node:crypto');
const { activeCatalog } = require('./ask-posnic-catalog');
const { isDeepStrictEqual } = require('node:util');

function conflict(message) {
  throw Object.assign(new Error(message), { statusCode: 409 });
}

function comparable(row) {
  const copy = { ...row };
  for (const field of [
    '_id',
    'name',
    'itemid',
    'sku',
    'available_quantity',
    'created_date',
    'updated_date',
    'created_by',
    'updated_by',
  ])
    delete copy[field];
  return copy;
}

// Both balances change. A pending count against the retained SKU is just as
// important as a transfer into the SKU being retired. Run inside the approval
// transaction as well as during preview, without exposing another user's work.
async function checkStockWork(db, scope, pair, options) {
  const ids = pair.flatMap((row) => [row._id, String(row._id)]);
  const now = new Date();
  const lookup = { ...options, projection: { _id: 1 } };
  const operation = await db.collection('inventory_operations').findOne(
    {
      ...scope,
      'lines.itemId': { $in: ids },
      state: { $nin: ['cancelled', 'complete'] },
      $nor: [
        { state: 'prepared', 'assistReview.expires': { $lte: now } },
        { state: 'conflict', assistReview: { $exists: true } },
      ],
    },
    lookup
  );
  if (operation)
    conflict(
      'Resolve the open inventory operation for these products before merging. Then request a fresh review.'
    );
  // Incoming transfers are owned by the sending branch. Match immutable
  // product IDs in either leg, never a SKU that another outlet can reuse.
  const transfer = await db.collection('stock_transfer_reviews').findOne(
    {
      license: scope.license,
      completed: { $exists: false },
      expires: { $gt: now },
      $or: [{ 'plan.source.item': { $in: ids } }, { 'plan.destination.item': { $in: ids } }],
    },
    lookup
  );
  if (transfer)
    conflict(
      'Finish or cancel the pending stock transfer before merging. Then request a fresh review.'
    );
}

// Keep receipt and return identities intact. A duplicate with dependent records
// needs reconciliation outside this simple stock consolidation.
async function prepare(db, context, scope, op, options) {
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches)
    conflict('Choose products managed at this outlet only.');
  const demo = await require('./demo-data').filter(context);
  const pair = [];
  for (const sku of [op.source, op.keep]) {
    const matches = await db
      .collection('items')
      .find({ ...scope, ...activeCatalog(true), ...demo, itemid: sku }, options)
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (matches.length !== 1)
      conflict('Choose two unique, active, stock-tracked SKUs at this outlet.');
    const row = matches[0];
    if (
      row.branch_access?.some((a) => String(a.branch_id) !== String(scope.branch_id)) ||
      row.variant_value ||
      row.variant_id ||
      row.batch_id ||
      row.batches?.length ||
      row.expiry_date ||
      row.serial_numbers?.length ||
      row.serial_number ||
      row.batch_number ||
      row.items_expiry_date ||
      row.pending_stock_journals?.length ||
      row.reserved_quantity ||
      row.merged_into ||
      row.available_for_sale === false ||
      (row.sku && row.sku !== row.itemid) ||
      !Number.isSafeInteger(row.available_quantity) ||
      row.available_quantity < 0
    )
      conflict('Choose simple, unreserved outlet products with whole stock quantities.');
    pair.push(row);
  }
  if (
    op.pairIds &&
    !isDeepStrictEqual(
      pair.map((row) => String(row._id)),
      op.pairIds
    )
  )
    conflict('The duplicate products changed. Find duplicates again before merging.');
  const [source, keep] = pair;
  const normal = (row) => normalizedName(row.name);
  const total = source.available_quantity + keep.available_quantity;
  if (
    source._id.equals(keep._id) ||
    !normal(source) ||
    normal(source) !== normal(keep) ||
    !Number.isSafeInteger(total) ||
    !isDeepStrictEqual(comparable(source), comparable(keep)) ||
    require('../utils/item-barcodes').codes(source).length
  )
    conflict(
      'Choose distinct duplicates with matching names, units, costs, prices and tax settings. Review barcodes and other differences in Items.'
    );
  await checkStockWork(db, scope, pair, options);
  const ids = [source._id, String(source._id), source.itemid];
  for (const collection of [
    'sales',
    'receivings',
    'purchase_orders',
    'product_bundles',
    'quotes',
    'invoices',
    'kots',
    'stocklogs',
  ]) {
    const paths = [
      'items.item_id',
      'items._id',
      'items.itemid',
      'items.itemId',
      'lines.itemId',
      'components.id',
      'view_item_id',
    ];
    if (
      await db
        .collection(collection)
        .findOne(
          { license: scope.license, $or: paths.map((path) => ({ [path]: { $in: ids } })) },
          { ...options, projection: { _id: 1 } }
        )
    )
      conflict('The source SKU has linked records. Keep it for returns and stock reconciliation.');
  }
  return {
    name: keep.name,
    branch: branch.name || branch.branch_name || 'this outlet',
    changes: pair.map((row, index) => ({
      id: row._id,
      sku: row.itemid,
      before: row.available_quantity,
      after: index ? total : 0,
      version: createHash('sha256').update(JSON.stringify(row)).digest('hex'),
    })),
  };
}

async function consolidate(db, scope, changes, options, req, reference) {
  if (!options.session)
    conflict('Merging stock requires a transaction-enabled server. No products were changed.');
  const items = db.collection('items');
  const [source, keep] = changes;
  const at = new Date();
  const verified = [];
  for (const line of changes) {
    const sourceLine = line === source;
    const update = { available_quantity: line.after, updated_date: at, merge_reference: reference };
    if (sourceLine)
      Object.assign(update, {
        merged_into: keep.id,
        available_for_sale: false,
        is_active: false,
        item_status: 'inactive',
        del_status: 1,
      });
    const match = {
      ...scope,
      _id: line.id,
      itemid: line.sku,
      available_quantity: line.before,
      ...activeCatalog(true),
    };
    const result = await items.updateOne(match, { $set: update }, options);
    const saved = await items.findOne({ ...scope, _id: line.id, ...update }, options);
    if (!result.matchedCount || !saved) conflict('Stock changed. Review the two products again.');
    verified.push({ sku: line.sku, before: line.before, after: saved.available_quantity });
    await db.collection('stocklogs').insertOne(
      {
        ...scope,
        view_item_id: line.id,
        item_name: saved.name,
        process: 'Merge duplicate products',
        action: 'merge',
        reference,
        stocklog: true,
        note: source.sku + ' into ' + keep.sku,
        opening_balance: line.before,
        closing_balance: line.after,
        count: String(line.after - line.before),
        date: at,
        created_date: at,
        updated_date: at,
        changed_by_userid: req.user._id,
        changed_by: req.user.name || String(req.user._id),
      },
      options
    );
  }
  return { saved: 2, verified, skipped: [] };
}
function normalizedName(name) {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}
module.exports = { prepare, consolidate, normalizedName };
