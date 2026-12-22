'use strict';

const crypto = require('crypto');
const { isDeepStrictEqual } = require('node:util');
const { ObjectId } = require('mongodb');

function recordId(draftId, step, collectionName) {
  if (
    !/^[a-f0-9]{24}$/i.test(String(draftId || '')) ||
    !Number.isSafeInteger(step) ||
    step < 0 ||
    step > 1000 ||
    ![
      'purchase_orders',
      'inventory_counts',
      'campaigns',
      'quotes',
      'supplier_message_drafts',
    ].includes(collectionName)
  )
    throw new Error('Invalid action record identity.');
  return new ObjectId(
    crypto
      .createHash('sha256')
      .update(`ask-posnic:${draftId}:${collectionName}:${step}`)
      .digest('hex')
      .slice(0, 24)
  );
}

// Only the authenticated action executor supplies this context. Normal form
// submissions keep the repository's existing creation behavior.
async function insertOnce(collection, doc, context) {
  const action = context?.askPosnicAction;
  if (!action) return { ...(await collection.insertOne(doc)), document: doc };
  if (!doc.license || !doc.branch_id) throw new Error('Action records require a shop and outlet.');
  const id = recordId(action.id, action.step, collection.collectionName);
  const match = {
    _id: id,
    license: doc.license,
    branch_id: doc.branch_id,
    ask_posnic_action_id: String(action.id),
    ask_posnic_step: action.step,
  };
  const existing = await collection.findOne(match);
  if (existing) return { insertedId: existing._id, document: existing, reused: true };
  Object.assign(doc, match);
  try {
    return { ...(await collection.insertOne(doc)), document: doc };
  } catch (error) {
    // A lost acknowledgement can follow a successful insert. The stored identity
    // proves the outcome without issuing a second write or replaying side effects.
    const persisted = await collection.findOne(match).catch(() => null);
    if (persisted) return { insertedId: persisted._id, document: persisted, reused: true };
    throw error;
  }
}

function records(draft) {
  const collection = {
    purchase_order: 'purchase_orders',
    stock_count: 'inventory_counts',
    campaign: 'campaigns',
    sale_draft: 'quotes',
    supplier_message: 'supplier_message_drafts',
  }[draft.type];
  const count = draft.type === 'purchase_order' ? draft.payload?.orders?.length || 0 : 1;
  if (!collection || !count || count > 1000) throw new Error('Invalid action record set.');
  return Array.from({ length: count }, (_, step) => ({
    collection,
    step,
    id: recordId(String(draft._id), step, collection),
  }));
}

// Confirmation, status and stopped-worker recovery must verify the same facts.
// Receipt progress may change status and qty_received after a partial batch.
// It must never change the ordered quantities, supplier or approved amounts.
const supplierFields = [
  'purchase_order_id',
  'po_id',
  'supplier_name',
  'kind',
  'subject',
  'body',
  'note',
  'source_fingerprint',
];
const campaignFields = ['name', 'channel', 'message', 'segment'];
const quotationFields = [
  'kind',
  'item_name',
  'qty',
  'unit_price',
  'discount',
  'tax_name',
  'tax_value',
  'tax_type',
  'tax_amount',
  'line_total',
];

function outputProjection(type) {
  const projection = { _id: 1, po_id: 1, quote_id: 1, is_deleted: 1, ask_posnic_step: 1 };
  if (type === 'purchase_order')
    Object.assign(projection, {
      status: 1,
      'items.qty_received': 1,
      supplier_id: 1,
      supplier_name: 1,
      total: 1,
      grand_total: 1,
      additional_total: 1,
      additional_costs: 1,
      'items.item_id': 1,
      'items.qty_ordered': 1,
      'items.unit_cost': 1,
      'items.line_total': 1,
    });
  if (type === 'sale_draft') {
    Object.assign(projection, {
      total: 1,
      subtotal: 1,
      tax_total: 1,
      customer_id: 1,
      customer_name: 1,
      pricing_mode: 1,
      charges: 1,
      charges_total: 1,
      discount: 1,
      'items.item_id': 1,
    });
    for (const field of quotationFields) projection['items.' + field] = 1;
  }
  if (type === 'campaign' || type === 'supplier_message') {
    const fields =
      type === 'campaign'
        ? [
            ...campaignFields,
            'schedule_at',
            'sent_count',
            'failed_count',
            'skipped_count',
            'last_run_date',
          ]
        : [...supplierFields, 'user_id'];
    projection.status = 1;
    for (const field of fields) projection[field] = 1;
  }
  if (type === 'stock_count')
    Object.assign(projection, { 'items.item_id': 1, 'items.expected_quantity': 1 });
  return projection;
}

function matchesPurchase(order, row) {
  // A cancellation can preserve every price and quantity on the order.
  // Closing a short shipment also cancels outstanding units.
  if (!['draft', 'ordered', 'partial', 'closed'].includes(row.status)) return false;
  if (
    !row.po_id ||
    !order ||
    !Array.isArray(order.items) ||
    !order.items.length ||
    !Array.isArray(row.items) ||
    row.items.length !== order.items.length ||
    !Array.isArray(order.line_totals_cents) ||
    order.line_totals_cents.length !== order.items.length ||
    !row.supplier_name ||
    row.supplier_name !== String(order.supplier_name || '').trim() ||
    String(row.supplier_id || '') !== String(order.supplier_id || '') ||
    !Array.isArray(row.additional_costs) ||
    row.additional_costs.length ||
    row.additional_total !== 0
  )
    return false;
  let total = 0;
  for (const [i, line] of order.items.entries()) {
    const actual = row.items[i],
      cents = order.line_totals_cents[i];
    if (row.status === 'closed' && actual?.qty_received !== actual?.qty_ordered) return false;
    if (
      !actual?.item_id ||
      String(actual.item_id) !== String(line?.item_id) ||
      actual.qty_ordered !== Number(line.qty_ordered) ||
      actual.unit_cost !== Number(line.unit_cost) ||
      !Number.isSafeInteger(cents) ||
      cents < 0 ||
      actual.line_total !== cents / 100
    )
      return false;
    total += cents;
  }
  return (
    Number.isSafeInteger(total) &&
    total === order.order_total_cents &&
    row.total === total / 100 &&
    row.grand_total === total / 100
  );
}

function matchesMessage(draft, row) {
  const campaign = draft.type === 'campaign';
  const fields = campaign ? campaignFields : supplierFields;
  if (
    row.status !== 'draft' ||
    !fields.every(
      (field) =>
        draft.payload?.[field] != null && isDeepStrictEqual(row[field], draft.payload[field])
    )
  )
    return false;
  if (!campaign) return Boolean(draft.user_id) && String(row.user_id) === String(draft.user_id);
  return (
    row.schedule_at === null &&
    row.last_run_date === null &&
    row.sent_count === 0 &&
    row.failed_count === 0 &&
    row.skipped_count === 0
  );
}

function matchesQuotation(payload, row) {
  if (
    !row.quote_id ||
    !Array.isArray(payload?.lines) ||
    !payload.lines.length ||
    !payload.lines.every((line) => line?.item_id) ||
    payload.lines.length !== row.items.length ||
    String(row.customer_id || '') !== String(payload.customer_id || '') ||
    row.customer_name !== String(payload.customer_name || '').trim() ||
    row.pricing_mode !== 'discount' ||
    !Array.isArray(row.charges) ||
    row.charges.length ||
    row.charges_total !== 0 ||
    row.discount !== null
  )
    return false;
  // Rebuild the approved line breakdown. Matching header totals alone cannot
  // detect changes that redistribute tax or discounts between products.
  const math = require('./document-math');
  const parsed = math.normalizeLines(payload.lines, 'sales draft');
  if (parsed.error || parsed.lines.length !== row.items.length) return false;
  const amounts = math.computeTotals({ lines: parsed.lines, charges: [], discount: null });
  return (
    row.subtotal === amounts.subtotal &&
    row.total === amounts.total &&
    row.total === payload.total &&
    row.tax_total === amounts.tax_total &&
    row.tax_total === payload.tax_total &&
    parsed.lines.every((line, i) => {
      const item = row.items[i];
      return (
        Boolean(item?.item_id) &&
        String(item.item_id) === String(line.item_id) &&
        quotationFields.every((field) => isDeepStrictEqual(item[field], line[field]))
      );
    })
  );
}

function matchesApprovedRows(draft, row) {
  if (row.is_deleted === true) return false;
  if (draft.type === 'purchase_order')
    return matchesPurchase(draft.payload?.orders?.[row.ask_posnic_step], row);
  if (draft.type === 'campaign' || draft.type === 'supplier_message')
    return matchesMessage(draft, row);
  if (!Array.isArray(row.items) || !row.items.length) return false;
  if (draft.type === 'sale_draft') return matchesQuotation(draft.payload, row);
  const approved = draft.payload?.items;
  if (
    draft.type !== 'stock_count' ||
    !Array.isArray(approved) ||
    row.items.length !== approved.length
  )
    return false;
  return row.items.every((item, i) => {
    const line = approved[i];
    return (
      Boolean(item?.item_id && line?.item_id) &&
      String(item.item_id) === String(line.item_id) &&
      item.expected_quantity === Number(line.expected_quantity)
    );
  });
}

module.exports = { recordId, insertOnce, records, outputProjection, matchesApprovedRows };
