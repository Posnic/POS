'use strict';

const moment = require('moment-timezone');
const platform = require('./ask-posnic-platform.service');
const { activeCatalog } = require('./ask-posnic-catalog');

function dates(zone, next) {
  const saturday = moment
    .tz(zone)
    .startOf('isoWeek')
    .add(next ? 12 : 5, 'days');
  const start = saturday.format('YYYY-MM-DD'),
    end = saturday.clone().add(1, 'day').format('YYYY-MM-DD');
  return { saturday, start, end };
}

function parse(input) {
  if (!/\bweekend\b/i.test(input)) return;
  const text = input.replace(
    /^(?:set(?: up)?|create|make|give|add|offer|run|apply|start|launch|schedule)\s+(?:a\s+)?/i,
    ''
  );
  const match =
    /^(?:(this|next)\s+)?(?:weekend\s+)?(?:(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)\s+)?(?:weekend\s+)?(?:discount|offer|off|promotion)(?:\s+of\s+(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent))?\s+(?:(?:on|for|in|to)\s+)?(?:all\s+)?(?:the\s+)?(?:category\s+)?(.+?)(?:\s+(?:items|products|category))?(?:\s+(?:for\s+)?(this|next)\s+weekend)?$/i.exec(
      text
    );
  if (
    !match ||
    (text === input && !match[2] && !match[3]) ||
    (match[2] && match[3]) ||
    /\b(?:weekend|except|exclude|excluding|only|every|branches|outlets|above|below|unless|and|or|if)\b|%/i.test(
      match[4]
    ) ||
    match[4].length > 90 ||
    (match[1] && match[5])
  )
    return;
  return {
    kind: 'weekend_coupon',
    category: match[4].trim(),
    next: (match[1] || match[5] || '').toLowerCase() === 'next',
    rate: match[2] || match[3] ? Number(match[2] || match[3]) : null,
  };
}

async function follow(req, text) {
  const rate =
    /^(?:make it |use |try )?(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)(?: off)?[.!]?$/i.exec(
      text.trim()
    );
  if (!req.body.conversation_id || !rate) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id);
  if (last?.pendingWeekend && last.catalog_branch === String(req.tenantContext.branchId))
    return { ...last.pendingWeekend, kind: 'weekend_coupon', rate: Number(rate[1]) };
}

async function review(req, db, op, branch, scope) {
  const { fail } = require('./ai-assist-catalog');
  const zone = branch.time_zone || req.tenantContext.timeZone;
  require('./ai-assist-setup-guide').requirePromotionZone(zone);
  const demo = await require('./demo-data').filter(req.tenantContext);
  const filter = { ...scope, ...demo, ...activeCatalog() };
  const categories = await db
    .collection('categories')
    .find({ ...filter, name: op.category })
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (categories.length !== 1)
    return { changes: [], reason: 'Choose one active category by its exact name in this outlet.' };
  const category = categories[0];
  if (op.rate === null)
    return {
      changes: [],
      pendingWeekend: op,
      reason:
        'What percentage should the weekend checkout code take off ' + category.name + ' products?',
    };
  if (!(op.rate > 0 && op.rate <= 100)) fail('Choose a discount above 0% and up to 100%.', 400);
  const items = await db
    .collection('items')
    .find({ ...filter, category_id: category._id }, { projection: { itemid: 1, name: 1 } })
    .sort({ _id: 1 })
    .limit(501)
    .toArray();
  if (!items.length || items.length > 500)
    return { changes: [], reason: 'Choose a category with 1 to 500 active outlet products.' };
  const { saturday, start, end } = dates(zone, op.next);
  const code = 'WK' + saturday.format('YYMMDD') + String(category._id).slice(-8).toUpperCase();
  const plan = await require('./ai-assist-coupons').selection(
    db,
    branch,
    scope,
    req,
    op,
    items,
    { zone, start, end, code },
    'A weekend code already exists for this category. Check ' + code + ' in Marketing.'
  );
  return {
    ...plan,
    category: category.name,
    products: items.map((item) => [item.name, String(item.itemid || '')]),
  };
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
      plan.category +
      ' at ' +
      plan.branch +
      '?',
    presentation: {
      version: 1,
      title: 'Weekend promotion',
      paginate: true,
      layout: 'visitHistory',
      stats: [
        ['Discount', op.rate + '%'],
        ['Products', plan.products.length],
      ],
      columns: ['Product', 'SKU'],
      rows: plan.products,
      note:
        rule.start_date +
        ' through ' +
        rule.end_date +
        ' (' +
        plan.zone +
        '). Enter the code at checkout. Unlimited uses on the listed products, even if recategorised. New products are excluded. Other checkout discounts may apply.',
    },
  };
}

module.exports = { dates, parse, follow, review, preview };
