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

// A relative request refers to the visible products, never to a fresh
// outlet-wide list. Qualifiers that could change the order require a new request.
function reference(question) {
  const text = require('./ai-assist-request-prefix')
    .conversationalBody(question)
    .replace(/^(?:can|could|would) you (?:please )?/, '');
  // A forecast reference can stand for a complete recommendation, never
  // an arbitrary stock list. Keep modifiers out of the complete-list path.
  const convert =
    /^(?:turn|convert) (.+?) (?:into|to) (?:a |an |the )?(?:purchase orders?|pos?)$/.exec(text);
  const verb =
    /^(?:just )?(?:(?:prepare|create|make|draft|raise|place) (?:a |an |the |one )?(?:purchase orders?|pos?|orders?)(?: for| from)?|reorder|restock|order|replenish|buy(?: more of)?) /.exec(
      text
    );
  if (!verb && !convert) return null;
  const phrase = convert ? convert[1] : text.slice(verb[0].length);
  // A partial low-stock order cannot become an order for the entire outlet.
  if (
    /^(?:all )?(?:the )?low[ -]stock\b/.test(phrase) &&
    !/^(?:all )?(?:the )?low[ -]stock(?: products| items| skus)?$/.test(phrase)
  )
    return { qualified: true };
  const target = phrase.replace(/^all (?:of )?/, '');
  if (
    /^(?:these|those|the|your|the above|the listed|the previous) (?:(?:reorder |purchase |stock )?(?:recommendations|suggestions)|(?:recommended|suggested) (?:quantities|items|products))$/.test(
      target
    )
  )
    return { qualified: false, forecast: true };
  if (
    /^(?:this|that|the|your) (?:(?:reorder |purchase |stock )?(?:recommendation|suggestion)|(?:recommended|suggested) (?:quantity|item|product))$/.test(
      phrase
    )
  )
    return { qualified: false, forecast: true, single: true };
  if (/\b(?:recommendations?|suggestions?|recommended|suggested)\b/.test(target))
    return { qualified: true };
  if (convert) return null;
  // The stock report already identifies the products. Group their top-ups by
  // assigned supplier, without treating “each supplier” as a supplier name.
  const bySupplier =
    /^(?:each|every|per) (?:supplier|vendor)$/.test(phrase) ||
    /^(?:these|those|them|these items|those items|the listed items|the above items) (?:grouped |split )?by (?:supplier|vendor)$/.test(
      target
    );
  const wholeList =
    /^(?:(?:everything|all|all items|all products) (?:on|in|from) |(?:the )?(?:items|products) (?:on|in|from) )(?:this|that|the) (?:list|report)$/.test(
      phrase
    );
  if (wholeList || (bySupplier && /(?:purchase orders?|pos?|orders?)\b/.test(verb[0])))
    return { qualified: false, stockReportOnly: true };
  const group =
    /^(?:(?:these|those|them)(?: (?:products|items|skus|ones))?|(?:the )?(?:(?:above|listed|shown|previous) (?:products|items|skus)|(?:items|products|skus) (?:above|shown|listed|in (?:the|this) (?:list|report))))$/.test(
      target
    );
  if (group) return { qualified: false };
  // A partial or modified reference cannot authorize a whole-list preview.
  return /\b(?:these|those|them|above|listed|shown|previous|of each|first|last|(?:this|the) (?:list|report))\b/.test(
    target
  )
    ? { qualified: true }
    : null;
}

async function fromReport(model, previous, request) {
  if (request.qualified)
    return {
      answer:
        'Please specify the products, quantities and supplier for that order. I haven’t prepared a draft.',
    };
  const branch = String(model.branchId);
  if (
    previous?.intent === 'purchase_budget' &&
    previous.scope?.shortfalls &&
    previous.scope.branch_id === branch
  )
    return {
      answer:
        'Shortages are not order quantities. Request a fresh budget plan before ordering.\nNo order was created.',
    };
  const low = previous?.intent === 'low_stock' && previous.scope?.branch_id === branch;
  const balance =
    ['out_of_stock', 'negative_stock', 'zero_stock'].includes(previous?.intent) &&
    previous.catalog_branch === branch;
  const table = previous?.presentation;
  const ids = low ? previous.stock_item_ids : balance && table?.itemIds;
  const count = low ? table?.stats?.[0]?.[1] : table?.stockCount;
  const unavailable = {
    answer: 'Open a current stock report for this outlet, then ask me to reorder those products.',
  };
  if (
    !Array.isArray(ids) ||
    !Array.isArray(table?.rows) ||
    ids.length !== table.rows.length ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !/^[a-f0-9]{24}$/i.test(id))
  )
    return unavailable;
  if (count !== ids.length)
    return {
      answer:
        'The report shows only part of the list. Specify the products to order or request all low-stock products.',
    };
  if (!ids.length) return { answer: 'That stock report has no products to reorder.' };
  const selection = new Map(
    ids.map((id, index) => {
      const row = table.rows[index];
      return [
        id,
        { name: row[0], quantity: row[low ? 1 : 2], threshold: low ? row[2] : undefined },
      ];
    })
  );
  const payload = await lowStock(model, { selection, allowEmpty: true });
  if (!payload.orders.length)
    return {
      answer: payload.skipped_without_supplier.length
        ? 'Assign suppliers to the products needing stock, then request a fresh review.'
        : 'No top-up is needed for those products after incoming orders are counted.',
    };
  payload.from_stock_report = true;
  return { payload };
}

async function lowStock(model, { allowEmpty = false, selection, onMissingSupplier } = {}) {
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
        ...(selection
          ? { _id: { $in: [...selection.keys()].map((id) => new ObjectId(id)) } }
          : { $expr: { $lt: [number('$available_quantity'), target] } }),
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
  let checked = 0;
  const stale = 'The stock report changed. Run it again before preparing the order.';
  let totalMinor = 0;
  for await (const { item, onOrder } of itemsWithIncoming(model, cursor)) {
    const stock = Number(item.available_quantity);
    if (selection) {
      const row = selection.get(String(item._id));
      if (
        !row ||
        row.name !== item.name ||
        item.available_quantity == null ||
        row.quantity !== stock ||
        (row.threshold !== undefined && row.threshold !== item.target_quantity)
      )
        throw new Error(stale);
      checked++;
    }
    const quantity = orderQuantity(item.target_quantity - stock - onOrder);
    if (!Number.isFinite(stock) || !Number.isFinite(quantity))
      throw new Error('Check item stock quantities before preparing this draft.');
    if (!quantity) continue;
    if (!item.supplier_name) {
      onMissingSupplier?.(String(item._id));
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
  if (selection && checked !== selection.size) throw new Error(stale);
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

module.exports = { reference, fromReport, outletReorderLevel, incoming, lowStock, stockCount };
