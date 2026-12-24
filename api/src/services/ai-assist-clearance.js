'use strict';

const moment = require('moment-timezone');
const { activeCatalog } = require('./ask-posnic-catalog');
const { postedSales, reportStockUnits } = require('../helpers/reportable-sales');
const platform = require('./ask-posnic-platform.service');

function parse(input) {
  if (!/\b(?:slow[ -]?(?:moving|selling)|unsold|stagnant|dead stock)\b/i.test(input)) return;
  const m =
    /^(?:create|prepare|set(?: up)?|give|run|add|make|launch|offer|start|apply)\s+(?:(?:a|an)\s+)?(?:(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)\s+)?(?:clearance\s+)?(?:offers?|discounts?|sale|promotion|coupons?|off)(?:\s+of\s+(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent))?\s+(?:(?:for|on|to)\s+)?(?:all\s+)?(slow[ -]?(?:moving|selling)|unsold|stagnant|dead)\s+(?:products|items|stock|inventory)(?:\s+for\s+(\d{1,3})\s+days?)?$/i.exec(
      input
    );
  if (!m || (m[1] && m[2])) return;
  return {
    kind: 'clearance_coupon',
    rate: m[1] || m[2] ? Number(m[1] || m[2]) : null,
    days: m[4] ? Number(m[4]) : 7,
    maxUnits: /^slow/i.test(m[3]) ? 1 : 0,
  };
}

async function follow(req, text) {
  const m =
    /^(?:make it |use |try )?(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)(?: off)?(?: for (\d{1,3}) days?)?[.!]?$/i.exec(
      text.trim()
    );
  if (!m || !req.body.conversation_id) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id);
  if (last?.pendingClearance && last.catalog_branch === String(req.tenantContext.branchId))
    return {
      ...last.pendingClearance,
      rate: Number(m[1]),
      days: m[2] ? Number(m[2]) : last.pendingClearance.days,
    };
}

async function review(req, db, op, branch, scope) {
  const { fail } = require('./ai-assist-catalog');
  const zone = branch.time_zone || req.tenantContext.timeZone;
  require('./ai-assist-setup-guide').requirePromotionZone(zone);
  if (!Number.isInteger(op.days) || op.days < 1 || op.days > 90)
    fail('Choose a clearance period of 1 to 90 days.', 400);
  const criterion = op.maxUnits ? 'at most one unit sold' : 'no units sold';
  if (op.rate === null)
    return {
      changes: [],
      pendingClearance: op,
      reason:
        'What percentage should the clearance code take off? I’ll check products with ' +
        criterion +
        ' over 30 days. The offer lasts ' +
        op.days +
        ' days unless you choose another duration.',
    };
  if (!(op.rate > 0 && op.rate <= 100)) fail('Choose a discount above 0% and up to 100%.', 400);
  const now = moment.tz(zone),
    start = now.format('YYYY-MM-DD');
  const from = now.clone().startOf('day').subtract(29, 'days');
  const end = now
    .clone()
    .add(op.days - 1, 'days')
    .format('YYYY-MM-DD');
  const demo = await require('./demo-data').filter(req.tenantContext);
  const totals = await db
    .collection('sales')
    .aggregate(
      [
        {
          $match: {
            ...scope,
            ...demo,
            ...postedSales(),
            date: { $gte: from.toDate(), $lte: now.toDate() },
          },
        },
        { $unwind: '$items' },
        {
          $project: {
            id: {
              $convert: {
                input: { $ifNull: ['$items.item_id', '$items.item'] },
                to: 'string',
                onError: null,
                onNull: null,
              },
            },
            units: reportStockUnits(),
          },
        },
        {
          $group: {
            _id: '$id',
            units: { $sum: '$units' },
            invalid: { $max: { $cond: [{ $gt: ['$units', 0] }, 0, 1] } },
          },
        },
      ],
      { maxTimeMS: 12000 }
    )
    .toArray();
  const sold = new Map(totals.map((r) => [r._id, r]));
  const products = [],
    items = [];
  const cursor = db
    .collection('items')
    .find(
      {
        ...scope,
        ...demo,
        ...activeCatalog(true),
        available_for_sale: { $nin: [false, 0, 'false', '0'] },
        created_date: { $lte: from.toDate() },
      },
      {
        projection: {
          name: 1,
          itemid: 1,
          available_quantity: 1,
          selling_price: 1,
          discount_amount: 1,
          discount_percentage: 1,
          selling_price_hold_until: 1,
          items_expiry_date: 1,
          open_price: 1,
        },
      }
    )
    .sort({ _id: 1 });
  for await (const item of cursor) {
    const row = sold.get(String(item._id));
    const units = row?.units ?? 0,
      stock = Number(item.available_quantity),
      price = Number(item.selling_price);
    if (
      row?.invalid ||
      !Number.isFinite(units) ||
      units > op.maxUnits ||
      !Number.isFinite(stock) ||
      stock <= 0 ||
      !Number.isFinite(price) ||
      price <= 0 ||
      [true, 'true', 1, '1'].includes(item.open_price) ||
      [item.discount_amount, item.discount_percentage].some((v) => Number(v ?? 0) !== 0) ||
      new Date(item.selling_price_hold_until) > now.toDate()
    )
      continue;
    if (item.items_expiry_date) {
      const expiry = moment.utc(item.items_expiry_date, moment.ISO_8601, true);
      if (!expiry.isValid() || expiry.format('YYYY-MM-DD') <= end) continue;
    }
    items.push(item);
    products.push([item.name, String(item.itemid || ''), stock, units, price]);
    if (items.length > 500)
      return {
        changes: [],
        reason: 'More than 500 products qualify. Review a smaller selection in Marketing.',
      };
  }
  if (!items.length)
    return {
      changes: [],
      reason:
        'No eligible stock had ' +
        criterion +
        ' over the last 30 days. I excluded newer or undated products, existing discounts, held or variable prices and stock expiring during the offer.',
    };
  const code = 'CLR' + now.format('YYMMDD') + String(scope.branch_id).slice(-8).toUpperCase();
  const plan = await require('./ai-assist-coupons').selection(
    db,
    branch,
    scope,
    req,
    op,
    items,
    { zone, start, end, code },
    'This outlet already has a clearance code for today. Review ' + code + ' in Marketing.'
  );
  return { ...plan, products, criterion, from: from.format('YYYY-MM-DD') };
}

function preview(op, plan) {
  const rule = plan.changes[0];
  return {
    answer:
      'Create ' +
      rule.code +
      ' for ' +
      op.rate +
      '% off ' +
      plan.products.length +
      ' clearance products at ' +
      plan.branch +
      '?',
    presentation: {
      version: 1,
      title: 'Clearance offer',
      paginate: true,
      layout: 'visitHistory',
      stats: [
        ['Discount', op.rate + '%'],
        ['Last day', rule.end_date],
      ],
      columns: ['Product', 'SKU', 'In stock', 'Sold', 'Price (' + rule.currency + ')'],
      rows: plan.products,
      note:
        'Selection from ' +
        plan.from +
        ' through today · ' +
        plan.criterion +
        ' in 30 days. Enter the code at checkout from ' +
        rule.start_date +
        ' through ' +
        rule.end_date +
        ' (' +
        plan.zone +
        '). Unlimited uses on these products, even after new deliveries. Check margins and other offers before approving.',
    },
  };
}

module.exports = { parse, follow, review, preview };
