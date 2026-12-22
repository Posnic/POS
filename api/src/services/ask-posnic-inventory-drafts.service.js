'use strict';

const { orderQuantity, pendingLine } = require('./ai-assist-order-quantities');

const { ObjectId } = require('mongodb');
const { activeCatalog, purchaseCost } = require('./ask-posnic-catalog');
const number = (value) => ({ $convert: { input: value, to: 'double', onError: null, onNull: 0 } });

function requireScope(model) {
  if (!model?.branchId || !model?.licenseId)
    throw new Error('An authenticated shop and outlet are required.');
}

async function incoming(model, ids) {
  requireScope(model);
  const orders = await model.getCollection('purchase_orders');
  const rows = await orders
    .aggregate(
      [
        { $match: model.getContextMatch({ status: { $in: ['ordered', 'partial'] } }) },
        { $unwind: '$items' },
        { $project: pendingLine() },
        { $match: { _id: { $in: ids.map(String) } } },
        {
          $group: {
            _id: '$_id',
            quantity: { $sum: '$incoming' },
            invalid: { $sum: '$incoming_invalid' },
          },
        },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  if (rows.some((row) => row.invalid || !Number.isFinite(row.quantity)))
    throw new Error('Check quantities on open purchase orders before preparing this draft.');
  return new Map(rows.map((row) => [row._id, row.quantity]));
}

async function outletReorderLevel(model) {
  requireScope(model);
  const id = (value) => (ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : value);
  const branch = await (
    await model.getCollection('branches')
  ).findOne(
    { _id: id(model.branchId), license: id(model.licenseId) },
    { projection: { notification_range: 1 } }
  );
  const raw = branch?.notification_range;
  return raw != null && String(raw).trim() && Number.isFinite(Number(raw)) && Number(raw) >= 0
    ? Number(raw)
    : 10;
}

async function* itemsWithIncoming(model, cursor) {
  async function attach(batch) {
    const quantities = await incoming(
      model,
      batch.map((item) => item._id)
    );
    return batch.map((item) => ({ item, onOrder: quantities.get(String(item._id)) || 0 }));
  }
  let batch = [];
  try {
    for await (const item of cursor) {
      batch.push(item);
      if (batch.length === 100) {
        yield* await attach(batch);
        batch = [];
      }
    }
    if (batch.length) yield* await attach(batch);
  } finally {
    await cursor.close();
  }
}

async function lowStock(model, { allowEmpty = false } = {}) {
  requireScope(model);
  const items = await model.getCollection('items');
  const fallback = await outletReorderLevel(model);
  const target = {
    $convert: { input: '$reorder_point', to: 'double', onError: fallback, onNull: fallback },
  };
  const cursor = items
    .find(
      model.getContextMatch({
        ...activeCatalog(true),
        $expr: { $lt: [number('$available_quantity'), target] },
      }),
      {
        projection: {
          name: 1,
          itemid: 1,
          available_quantity: 1,
          supplier_id: 1,
          supplier_name: 1,
          target_quantity: target,
          company_price: 1,
          cost_price: 1,
          purchase_price: 1,
          unit: 1,
        },
      }
    )
    .sort({ available_quantity: 1, _id: 1 })
    .batchSize(100);
  const grouped = new Map(),
    skipped = [];
  let totalMinor = 0;
  for await (const { item, onOrder } of itemsWithIncoming(model, cursor)) {
    const stock = Number(item.available_quantity);
    const quantity = orderQuantity(item.target_quantity - stock - onOrder);
    if (!Number.isFinite(stock) || !Number.isFinite(quantity))
      throw new Error('Check item stock quantities before preparing this draft.');
    if (!quantity) continue;
    if (!item.supplier_name) {
      skipped.push(item.name);
      continue;
    }
    const cost = purchaseCost(item);
    if (!Number.isFinite(cost) || cost < 0)
      throw new Error(`Enter a valid purchase cost for ${item.name} before preparing this draft.`);
    totalMinor += require('../utils/purchase-order-amount').lineCents(quantity, cost);
    if (!Number.isSafeInteger(totalMinor))
      throw new Error('The planned order value is too large. Check quantities and costs.');
    const key = String(item.supplier_id || item.supplier_name);
    if (!grouped.has(key))
      grouped.set(key, {
        supplier_id: item.supplier_id ? String(item.supplier_id) : '',
        supplier_name: item.supplier_name,
        items: [],
      });
    grouped.get(key).items.push({
      item_id: String(item._id),
      item_name: item.name,
      barcode_id: item.itemid || '',
      qty_ordered: quantity,
      unit_cost: cost,
      current_quantity: stock,
      incoming_quantity: onOrder,
      target_quantity: item.target_quantity,
      unit: item.unit || '',
    });
  }
  if (!grouped.size && !allowEmpty)
    throw new Error(
      'No tracked low-stock items need an order with an assigned supplier after incoming quantities are included.'
    );
  return {
    source: 'low_stock',
    orders: [...grouped.values()].flatMap((order) => {
      const batches = [];
      for (let start = 0; start < order.items.length; start += 500) {
        batches.push({ ...order, items: order.items.slice(start, start + 500) });
      }
      return batches;
    }),
    skipped_without_supplier: skipped,
    notes:
      'Top up tracked items to their reorder points or the outlet threshold, less outstanding quantities on ordered or partially received purchase orders. Draft orders are excluded. Review pack sizes before ordering.',
  };
}

async function stockCount(model) {
  requireScope(model);
  const rows = await (
    await model.getCollection('items')
  )
    .find(model.getContextMatch(activeCatalog(true)), {
      projection: { name: 1, itemid: 1, available_quantity: 1, unit: 1 },
    })
    .sort({ name: 1, _id: 1 })
    .limit(1001)
    .toArray();
  if (rows.length > 1000)
    throw new Error(
      'More than 1,000 tracked products. Use Stock Counts to count in smaller groups.'
    );
  if (!rows.length) throw new Error('There are no tracked inventory items to count.');
  const items = rows.map((item) => {
    const expected = Number(item.available_quantity || 0);
    if (!Number.isFinite(expected))
      throw new Error('Check item stock quantities before preparing this draft.');
    return {
      item_id: String(item._id),
      item_name: item.name,
      barcode_id: item.itemid || '',
      expected_quantity: expected,
      unit: item.unit || '',
    };
  });
  return { source: 'inventory', scope: 'all', items };
}

module.exports = { outletReorderLevel, incoming, lowStock, stockCount };
