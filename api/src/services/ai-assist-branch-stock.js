'use strict';

const { ObjectId } = require('mongodb');
const moment = require('moment-timezone');
const outlets = require('./ask-posnic-outlet-insights.service');
const { activeCatalog } = require('./ask-posnic-catalog');
const { allowed } = require('./ai-assist-operator');
const demand = require('./ask-posnic-reorder.service');

const { transferable } = require('./stock-transfer');
const intents = ['branch_stock', 'transfer_advice'];
function intentFrom(text) {
  if (
    !/\b(?:branches|locations|outlets|stores|shops|by branch|branch to branch)\b/i.test(text) ||
    !/\b(?:stock|inventory|products?|items?|quantities|levels|surplus)\b/i.test(text) ||
    /\b(?:last|yesterday|previous|days?|weekly|monthly|sales|valuation|costs?|prices?|history|how to|how do|guide|email|schedule|send|only|except|excluding|sku)\b/i.test(
      text
    )
  )
    return null;
  if (/\b(?:transfer\w*|mov\w*|redistribut\w*|rebalanc\w*|shift\w*)\b/i.test(text))
    return /\b(?:recommend\w*|suggest\w*|advise|should|could|opportunit\w*|plan|where|which)\b/i.test(
      text
    ) && !/\b(?:execute|confirm|approve|apply|\d+)\b/i.test(text)
      ? 'transfer_advice'
      : null;
  return /\b(?:compare|comparison|across|between|by|each|every|all|versus|vs)\b/i.test(text)
    ? 'branch_stock'
    : null;
}

function canRead(user, advice) {
  return (
    allowed(user, 'item', 'read') &&
    user?.access?.report?.read === true &&
    (!advice ||
      (allowed(user, 'sales', 'read') &&
        allowed(user, 'receiving', 'read') &&
        !user.access.sales?.session_filter))
  );
}

async function access(req, advice) {
  const result = await outlets.authorized(req, { directory: !advice });
  if (!canRead(result.user, advice))
    throw Object.assign(new Error('Check inventory, report and planning permissions.'), {
      statusCode: 403,
    });
  return result;
}

async function granted(req, intent) {
  try {
    const { branches } = await access(req, intent === 'transfer_advice');
    return new Set(branches.map((b) => String(b._id)));
  } catch {
    return new Set();
  }
}

function visible(req, payload, ids) {
  return (
    payload.scope?.branch_id === String(req.tenantContext.branchId) &&
    outlets.canReadSaved(payload, ids)
  );
}

async function canReadSaved(req, payload) {
  return visible(req, payload, await granted(req, payload.intent));
}

const text = (value) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
function quantity(value, unit) {
  const label =
    Math.abs(value) === 1 ? unit.replace(/^(piece|unit|pack|bottle|bag|carton)s$/i, '$1') : unit;
  return label ? value + ' ' + label : String(value);
}

function recommendations(groups, zone, at, choices) {
  const today = moment.tz(at, zone).format('YYYY-MM-DD');
  const rows = [];
  for (const entries of groups.values()) {
    const sources = [],
      needs = [];
    for (const item of entries) {
      if (item.issue || !item.plan) continue;
      const { target, incoming, expiry } = item.plan;
      // Pending deliveries can cover demand but cannot be donated.
      const need = Math.ceil(target - item.stock - incoming);
      if (need > 0 && Number.isSafeInteger(need)) needs.push({ ...item, need });
      const excess = Math.floor(item.stock - target);
      if (excess <= 0 || !Number.isSafeInteger(excess)) continue;
      if (expiry) {
        const date = moment.tz(expiry, moment.ISO_8601, true, zone);
        if (!date.isValid() || date.format('YYYY-MM-DD') <= today) {
          item.issue = 'Check expiry';
          continue;
        }
      }
      sources.push({ ...item, excess });
    }
    sources.sort((a, b) => b.excess - a.excess);
    needs.sort((a, b) => b.need - a.need);
    for (const dest of needs) {
      for (const src of sources) {
        if (!dest.need) break;
        if (!src.excess || src.branch === dest.branch || src.id === dest.id) continue;
        const qty = Math.min(src.excess, dest.need);
        // Keep machine identities with the saved report. Never parse the
        // formatted table or accept a client-supplied recommendation as an order.
        choices.push({
          from: src.outlet,
          to: dest.outlet,
          sku: src.sku,
          unit: src.unit,
          quantity: qty,
          source: src.id,
          destination: dest.id,
          fromBranch: src.branch,
          toBranch: dest.branch,
        });
        rows.push([src.label, src.outlet, dest.outlet, quantity(qty, src.unit)]);
        src.excess -= qty;
        dest.need -= qty;
      }
    }
  }
  return rows;
}

async function read(req, intent, zone) {
  const advice = intent === 'transfer_advice';
  const { branches, scope, db } = await access(req, advice);
  const at = new Date(),
    groups = new Map(),
    entries = [];
  const report = {
    intent,
    mode: 'direct',
    period: 'current',
    source: 'Assigned outlet inventory',
    scope: {
      branch_id: scope.branch_id,
      outlets: branches.map((b) => ({ branch_id: String(b._id) })),
      as_of: at.toISOString(),
    },
  };
  if (advice && branches.length < 2) {
    return {
      ...report,
      answer: 'Transfer recommendations need access to at least two outlets. No stock was moved.',
    };
  }
  const visible = new Map(branches.map((b) => [String(b._id), b]));
  const ids = branches.flatMap((b) => [b._id, String(b._id)]);
  // A demo tag is visible only in the outlet whose preference allows it.
  const demoHidden = new Set();
  for (const branch of branches) {
    const demo = await require('./demo-data').filter({
      branchId: branch._id,
      licenseId: scope.license,
    });
    if (demo.demo_pack) demoHidden.add(String(branch._id));
  }
  const catalog = await db
    .collection('items')
    .find(
      {
        license: { $in: [new ObjectId(scope.license), scope.license] },
        ...activeCatalog(),
        track_inventory: { $in: [true, 'true'] },
        $or: [
          { 'branch_access.branch_id': { $in: ids } },
          { 'branch_access.0': { $exists: false }, branch_id: { $in: ids } },
        ],
      },
      {
        projection: {
          demo_pack: 1,
          track_inventory: 1,
          ...(advice
            ? {
                batch_number: 1,
                items_expiry_date: 1,
                expiry_date: 1,
                serial_number: 1,
                pending_stock_journals: 1,
              }
            : {}),
          itemid: 1,
          sku: 1,
          name: 1,
          unit: 1,
          branch_id: 1,
          branch_access: 1,
          available_quantity: 1,
        },
      }
    )
    .sort({ itemid: 1, _id: 1 })
    .limit(5001)
    .toArray();
  if (catalog.length > 5000)
    throw Object.assign(
      new Error('More than 5,000 stock records. Narrow the assigned outlet set before comparing.'),
      { statusCode: 400 }
    );
  const seen = new Map();
  for (const p of catalog) {
    const assigned = [
      ...new Set((p.branch_access?.length ? p.branch_access : [p]).map((b) => String(b.branch_id))),
    ];
    const sku = text(p.itemid) || text(p.sku),
      unit = text(p.unit);
    const stock = Number(String(p.available_quantity ?? '').trim() || NaN);
    const key = JSON.stringify([sku, unit]);

    for (const branch of assigned) {
      if (!visible.has(branch)) continue;
      const hidden = p.demo_pack !== undefined && demoHidden.has(branch);
      if (hidden && !advice) continue;
      const identity = JSON.stringify([branch, sku]);
      const duplicate = sku && seen.has(identity);
      const previous = seen.get(identity);
      if (previous) previous.issue ||= 'Duplicate SKU';
      if (sku) seen.set(identity, null);
      if (hidden) continue;
      if (!groups.has(key)) groups.set(key, []);
      const item = {
        branch,
        sku,
        id: String(p._id),
        outlet: visible.get(branch).branch_name || 'Unnamed outlet',
        name: p.name,
        label: [text(p.name), sku].filter(Boolean).join(' · ') || 'Unnamed item',
        stock,
        unit,
        issue:
          assigned.length > 1
            ? 'Shared balance'
            : !sku
              ? 'Missing SKU'
              : !unit
                ? 'Missing unit'
                : !Number.isFinite(stock)
                  ? 'Check balance'
                  : '',
      };
      if (duplicate) item.issue ||= 'Duplicate SKU';
      if (sku) seen.set(identity, item);
      if (advice && (!transferable(p, branch) || p.itemid !== sku || p.unit !== unit))
        item.issue ||= 'Check transfer eligibility';
      entries.push(item);
      groups.get(key).push(item);
    }
  }
  for (const group of groups.values()) {
    const names = new Set(group.filter((item) => !item.issue).map((item) => item.name));
    if (names.size > 1) for (const item of group) item.issue ||= 'Check product name';
  }
  if (advice) {
    const Dashboard = require('../models/dashboard.model');
    for (const branch of branches) {
      const candidates = entries.filter(
        (item) => item.branch === String(branch._id) && !item.issue
      );
      if (!candidates.length) continue;
      // Approval matches an exact SKU against every active item. Non-stock
      // items must not enter the comparison or consume its 5,000-row allowance.
      const branchIds = [branch._id, String(branch._id)];
      const collisions = new Set(
        await db.collection('items').distinct(
          'itemid',
          {
            license: new ObjectId(scope.license),
            ...activeCatalog(),
            itemid: { $in: candidates.map((item) => item.sku) },
            track_inventory: { $nin: [true, 'true'] },
            $or: [
              { 'branch_access.branch_id': { $in: branchIds } },
              { 'branch_access.0': { $exists: false }, branch_id: { $in: branchIds } },
            ],
          },
          { collation: { locale: 'simple' } }
        )
      );
      for (const item of candidates) if (collisions.has(item.sku)) item.issue = 'Duplicate SKU';
      if (candidates.every((item) => item.issue)) continue;
      const model = new Dashboard();
      Object.assign(model, {
        branchId: branch._id,
        licenseId: req.tenantContext.licenseId,
        timeZone: zone,
      });
      const result = await demand.read(
        model,
        { coverage_days: 30, lookback_days: 30 },
        at,
        'stock_cover',
        { transfer: true }
      );
      const plans = new Map(result.rows.map((p) => [p.item_id, p]));
      for (const item of entries) {
        if (item.branch !== String(branch._id) || item.issue) continue;
        const plan = plans.get(item.id);
        if (
          !plan ||
          plan.current_quantity !== item.stock ||
          plan.unit.trim() !== item.unit ||
          plan.barcode_id.trim() !== item.sku
        )
          item.issue = 'Check history';
        else item.plan = plan;
      }
    }
  }
  if (advice) report.scope.transfer_choices = [];
  const rows = advice
    ? recommendations(groups, zone, at, report.scope.transfer_choices)
    : entries.map((i) => [
        i.label,
        i.outlet,
        Number.isFinite(i.stock) ? quantity(i.stock, i.unit) : '—',
        i.issue || 'Tracked',
      ]);
  const held = entries.filter((i) => i.issue).length;
  const note = advice
    ? 'Reserves the higher of 30 days of recorded demand and the reorder level. Open purchase orders reduce shortages. Check lots and transit time before moving stock.'
    : 'Current tracked balances by SKU and unit. Shared balances appear for each assigned branch and must be counted only once.';
  return {
    ...report,
    answer:
      (advice
        ? (rows.length
            ? rows.length + ' suggested stock transfer' + (rows.length === 1 ? '' : 's') + '.'
            : 'No safe transfer matched the recorded shortages.') + ' No stock was moved.'
        : branches.length < 2
          ? 'You have access to only one outlet. I can show its stock, but cannot compare outlets.'
          : entries.length +
            (entries.length === 1 ? ' listed balance across ' : ' listed balances across ') +
            branches.length +
            ' assigned outlets.') +
      (held ? ' ' + held + (held === 1 ? ' record needs review.' : ' records need review.') : ''),
    presentation: {
      version: 1,
      title: advice ? 'Suggested stock transfers' : 'Branch stock comparison',
      layout: 'visitHistory',
      paginate: true,
      columns: advice
        ? ['Product', 'From', 'To', 'Quantity']
        : ['Product', 'Branch', 'On hand', 'Status'],
      rows,
      note,
    },
  };
}

module.exports = { intents, intentFrom, canRead, canReadSaved, granted, visible, read };
