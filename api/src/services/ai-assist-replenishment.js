'use strict';

const { policy, toMinor, fromMinor } = require('../utils/currency');
const inventory = require('./ask-posnic-inventory-drafts.service');
const platform = require('./ask-posnic-platform.service');

function allowed(req, preferences) {
  return (
    req.assistAccess?.cloud &&
    req.user.email?.trim() &&
    require('./ai-assist-operator').allowed(req.user, 'receiving', 'write') &&
    preferences.allowed_actions?.includes('purchase_order') &&
    platform.capabilityAllowed(preferences, 'actions', req.user) &&
    platform.capabilityAllowed(preferences, 'insights', req.user)
  );
}

// Caps apply to a single review, before freight and tax. Keep complete
// reorder lines so a fractional unit or supplier pack isn't split silently.
function budget(text, branch) {
  const currency = policy(branch);
  const match =
    typeof text === 'string' &&
    /^(?:[A-Za-z]{3}\s*|₹|[$€£]|rs\.?\s*)?(\d+(?:\.\d+)?)$/i.exec(text.trim());
  if (!match || !currency.currencyCode || match[1].split('.')[1]?.length > currency.currencyDigits)
    throw Error('Enter a positive proposal limit in the outlet currency.');
  const prefix = text.trim().slice(0, -match[1].length).trim();
  if (
    prefix.length === 3 &&
    prefix.toUpperCase() !== currency.currencyCode &&
    prefix.toLowerCase() !== 'rs.'
  )
    throw Error('Use ' + currency.currencyCode + ' for this outlet.');
  const { limit, error } = require('./ai-assist-purchase-budget').parse(text.trim(), currency);
  if (error) throw Error(error);
  return currency.currencyCode + ' ' + fromMinor(limit, currency).toFixed(currency.currencyDigits);
}
// A scheduled proposal and its signed review must agree with the two-decimal
// purchase order, even when the owner has not set a spending limit.
function proposalLine(item, currency) {
  const unit = toMinor(item.unit_cost, currency);
  const units = Math.round(item.qty_ordered * 1000);
  if (
    !Number.isSafeInteger(units) ||
    !Number.isSafeInteger(unit) ||
    fromMinor(unit, currency) !== item.unit_cost
  )
    throw Error('Check purchase costs and quantities before planning.');
  const amount = Number((BigInt(unit) * BigInt(units) + 500n) / 1000n);
  if (
    !Number.isSafeInteger(amount) ||
    require('../utils/purchase-order-amount').lineCents(item.qty_ordered, item.unit_cost) / 100 !==
      fromMinor(amount, currency)
  )
    throw Error(
      'Check order rounding against the purchase order currency before preparing proposals.'
    );
  return { unit, amount };
}
function applyBudget(plan, branch, cap, onDeferred) {
  if (cap != null && budget(cap, branch) !== cap)
    throw Error('Review the purchase limit in the current outlet currency.');
  const currency = policy(branch);
  const lines = [];
  for (const order of plan.orders) {
    for (const item of order.items) {
      const { amount } = proposalLine(item, currency);
      if (cap != null)
        lines.push({ item, amount, urgent: item.current_quantity + item.incoming_quantity <= 0 });
    }
  }
  if (cap == null) return plan;
  let remaining = toMinor(cap.split(' ')[1], currency);
  lines.sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) ||
      a.amount - b.amount ||
      a.item.item_id.localeCompare(b.item.item_id)
  );
  const deferred = [],
    accepted = new Set();
  for (const { item, amount } of lines) {
    if (amount <= 0 || amount > remaining) {
      onDeferred?.(item.item_id, amount <= 0 ? 'cost' : 'limit');
      deferred.push([
        item.item_name,
        item.qty_ordered,
        amount <= 0 ? 'Check cost' : 'Over remaining limit',
      ]);
      continue;
    }
    remaining -= amount;
    accepted.add(item);
  }
  const orders = plan.orders
    .map((order) => ({ ...order, items: order.items.filter((item) => accepted.has(item)) }))
    .filter((order) => order.items.length);
  const balance = fromMinor(remaining, currency).toFixed(currency.currencyDigits);
  const summary =
    'Limit ' +
    cap +
    ' per review before tax and freight. ' +
    balance +
    ' unallocated. ' +
    deferred.length +
    ' deferred. Stockouts first, then lowest complete line cost.';
  return { ...plan, orders, deferred, summary, notes: summary + ' ' + plan.notes };
}

async function reviewSchedule(req, model, id, preferences) {
  const { ObjectId } = require('mongodb');
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id) || !allowed(req, preferences))
    throw Error('Reopen a current purchase schedule with purchase order access.');
  const schedule = await req.db.collection('ask_posnic_schedules').findOne({
    _id: new ObjectId(id),
    ...platform.scope(req),
    report: 'replenishment',
    enabled: true,
    channel: 'email',
    destination: req.user.email.trim().toLowerCase(),
  });
  const { branch } = await require('../utils/branch-access').context(req);
  if (!schedule || branch.stock_management !== true)
    throw Error('Reopen an active schedule in the original outlet.');
  const plan = applyBudget(await inventory.lowStock(model), branch, schedule.proposal_limit);
  if (!plan.orders.length)
    throw Error(plan.summary + ' No complete, priced lines fit. Review the proposed limit.');
  const plan_digest = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify(plan.orders))
    .digest('hex');
  return { ...plan, plan_digest, schedule_id: id, proposal_limit: schedule.proposal_limit || null };
}

async function recheck(req, model, payload) {
  const fresh = await reviewSchedule(
    req,
    model,
    payload.schedule_id,
    await platform.getPreferences(req)
  );
  if (fresh.proposal_limit !== payload.proposal_limit || fresh.plan_digest !== payload.plan_digest)
    throw Error('The inventory plan or limit changed. Review current orders again.');
}

// Scheduled runs only produce private documents. Creating a PO draft
// still requires a signed review and a fresh stock check.
async function prepare(model, branch, at, cap) {
  // Keep a shortage visible even when no order is ready. Track the reason
  // separately so a newly affordable or assigned line gets a fresh review.
  const exceptions = [];
  const shortages = await inventory.lowStock(model, {
    allowEmpty: true,
    onMissingSupplier: (id) => exceptions.push('supplier:' + id),
  });
  const plan = applyBudget(shortages, branch, cap, (id, reason) =>
    exceptions.push(reason + ':' + id)
  );
  const currency = policy(branch),
    code = currency.currencyCode;
  if (!code) throw new Error('Set the outlet currency before preparing purchase orders.');
  const fmt = (n) => fromMinor(n, currency).toFixed(currency.currencyDigits);
  const missing = plan.skipped_without_supplier;
  let total = 0;
  const tables = plan.orders.map((order, index) => {
    let subtotal = 0;
    const rows = order.items.map((item) => {
      const { unit, amount } = proposalLine(item, currency);
      subtotal += amount;
      return [
        item.item_name + (item.barcode_id ? ' · ' + item.barcode_id : ''),
        item.current_quantity,
        item.incoming_quantity,
        item.qty_ordered + (item.unit ? ' ' + item.unit : ''),
        fmt(unit),
        fmt(amount),
      ];
    });
    total += subtotal;
    if (!Number.isSafeInteger(total)) throw Error('Check the purchase proposal total.');
    return {
      title:
        'Draft ' + (index + 1) + ' · ' + order.supplier_name + ' · ' + code + ' ' + fmt(subtotal),
      columns: ['Item / SKU', 'On hand', 'Due', 'Buy', 'Cost', 'Amount'],
      rows,
    };
  });
  if (plan.deferred?.length)
    tables.push({
      title: 'Deferred products',
      columns: ['Product', 'Need', 'Reason'],
      rows: plan.deferred,
    });
  if (missing.length)
    tables.push({
      title: 'Supplier needed',
      columns: ['Item', 'Status', 'Next step'],
      rows: missing.map((name) => [name, 'Skipped', 'Assign a supplier before ordering']),
    });
  return {
    branch,
    range: { snapshot: true, starting_date: at, ending_date: at },
    monitorTitle: 'Low-stock purchase proposals',
    source: 'Current inventory and outstanding supplier orders',
    proposalItems: plan.orders
      .flatMap((order) => order.items.map((item) => item.item_id))
      .concat(exceptions)
      .sort(),
    quiet: !tables.length,
    tables,
    answer:
      (plan.summary ? plan.summary + ' ' : '') +
      plan.orders.length +
      (plan.orders.length === 1 ? ' proposed order · ' : ' proposed orders · ') +
      code +
      ' ' +
      fmt(total) +
      ' before tax and freight. ' +
      missing.length +
      (missing.length === 1 ? ' item needs a supplier. ' : ' items need suppliers. ') +
      'Open orders reduce quantities. Existing drafts do not. ' +
      'No purchase order was saved or sent. ' +
      (plan.orders.length
        ? 'Open AI Assist settings → Schedules → Review current orders to check live stock and approve drafts.'
        : exceptions.length
          ? 'Check the listed issues before preparing orders.'
          : 'No top-up is needed.'),
  };
}
module.exports = { prepare, allowed, budget, reviewSchedule, recheck };
