'use strict';

const moment = require('moment-timezone');
const { reportStockUnits } = require('../helpers/reportable-sales');
const { activeCatalog } = require('./ask-posnic-catalog');
const { branchScope } = require('../utils/item-barcodes');

const history =
  /\b(?:purchase|buying|order|shopping|product|item)s? (?:history|patterns?|habits?)\b/i;
const advice = /\b(?:recommend(?:ations?)?|suggest(?:ions?)?|offer|sell)\b/i;
const { splitCustomerWindow } = require('./ai-assist-report-window');

function discovery(text) {
  if (
    !/\b(?:customer|shopper|client)\b/i.test(text) ||
    !/\b(?:baskets?|receipts?|bought|purchases?|buys?|goods|products?|items?)\b/i.test(text) ||
    /\b(?:sales totals?|how much|spend|spent|amounts?|send|sell|reserve|record|make|create|discount|price|invoice|refund|cancel|loyalty|overdue|credit|cash|upi|card|supplier|balance)\b/i.test(
      text
    )
  )
    return;
  if (/\b(?:should|could|might|recommend\w*|suggest\w*|offer|next visit|next time)\b/i.test(text))
    return 'recommend';
  if (/\b(?:regularly|usually|often|frequent\w*|habit\w*|keep|commonly|repeat\w*)\b/i.test(text))
    return 'history';
}
function allowed(user) {
  const { allowed } = require('./ai-assist-operator');
  return ['sales', 'customer', 'item'].every((module) => allowed(user, module, 'read'));
}
// Use the same name rules for a complete request and a clarification.
// Combining marks are part of names in scripts such as Tamil and Devanagari.
const accountName = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'&-]{0,99}$/u;
function purchaseReply(input) {
  if (!/^(?:what|which|please|can you|could you|show|list|tell)\b/i.test(input.trim())) return null;
  const { stem } = splitCustomerWindow(
    input
      .trim()
      .replace(/[?.!]+$/, '')
      .trim()
  );
  const text = stem.replace(/^(?:please |can you |could you )/i, '');
  if (
    !/^(?:(?:what|which (?:items|products)|what (?:items|products)) did (?:he|she|they|that customer) (?:buy|get|purchase|order)|(?:show|tell)(?: me)? what (?:he|she|they|that customer) (?:bought|got|purchased|ordered)|(?:show|list)(?: me)? (?:the|those|these) (?:items|products)|what was (?:in|on) (?:that|those|these|the) (?:bills?|invoices?|receipts?))$/i.test(
      text
    )
  )
    return null;
  return { single: /\b(?:that|the) (?:bill|invoice|receipt)$/i.test(text) };
}
function parse(input, previous) {
  const text = input
    .trim()
    .replace(/[?.!]+$/, '')
    .trim();
  if (/^(?:create|edit|remove|send|add|make|sell|delete|email)\b/i.test(text)) return;
  const { stem, window } = splitCustomerWindow(text);
  if (
    previous?.awaiting_product_customer &&
    accountName.test(stem) &&
    /\p{L}/u.test(stem) &&
    !/\b(?:show|cancel|today|sales|last|yesterday|report|list|help|what|where|how|when|why|stop|no|yes|open|history|suggest|recommend)\b/i.test(
      stem
    )
  )
    return {
      name: stem,
      mode: previous.awaiting_product_customer,
      branch: previous.scope?.branch_id,
      window: window || previous.customer_window,
    };
  const prior =
    previous?.intent === 'customer_revenue' && previous.customer_id && previous.scope?.branch_id;
  const reply = prior && purchaseReply(input);
  if (reply && !previous.customer_profile && previous.scope.to) {
    const entries = previous.recent_sales?.entries;
    const selection = !window && entries;
    const profile = {
      mode: 'history',
      branch: prior,
      name: { name: previous.customer_name, id: previous.customer_id },
      window,
      reuseWindow: !window,
      itemsRequested: true,
    };
    if (reply.single && (window || entries?.length !== 1))
      return {
        ...profile,
        clarification: 'Which bill do you mean? Open the matching receipt or give its number.',
      };
    if (!window && previous.scope.tender && !entries)
      return {
        ...profile,
        clarification:
          'Show the matching receipts first so I can check the items for that payment method.',
      };
    if (selection) profile.receiptIds = entries.map((row) => row.id);
    return profile;
  }
  const named = stem.match(
    /^(?:what (?:did|does)|which (?:products|items) (?:did|does)) (?:customer )?(.+?) (?:usually |often |regularly )?(?:buy|purchase|order)$/i
  );
  const possessive = stem.match(
    /^(?:(?:show|analyse|analyze|review|check|summarise|summarize) (?:me )?)?(?:customer )?(.+?)['’]s (?:purchase|buying|shopping|order) (?:history|patterns?|habits?)$/i
  );
  const suggest =
    advice.test(stem) && /\b(?:products?|items?|what|recommendations?|suggestions?)\b/i.test(stem);
  if (!named && !possessive && !history.test(stem) && !suggest) return;
  const target = stem.match(/\b(?:for|to|of)\s+(?:(?:the )?(?:customer|client)\s+)?(.+)$/i);
  const name = named?.[1] || possessive?.[1] || target?.[1];
  if (
    suggest &&
    !named &&
    !possessive &&
    !/\b(?:customers?|clients?|them|her|him)\b/i.test(stem) &&
    !prior
  )
    return;
  if (!name && !prior && !/\b(?:customer|client)\b/i.test(stem)) return;
  if (!name && suggest && !/\b(?:customer|client|their|him|her|them)\b/i.test(stem)) return;
  const mode = suggest ? 'recommend' : 'history';
  if (!name || /^(?:(?:a|this|the) )?(?:customer|client|them|him|her|they|he|she)$/i.test(name)) {
    // An indefinite customer starts a new selection. Pronouns such as
    // "them" still refer to the buyer on the previous report.
    if (prior && !/^a (?:customer|client)$/i.test(name || ''))
      return {
        mode,
        window,
        branch: prior,
        name: { name: previous.customer_name, id: previous.customer_id },
      };
    return { mode, window };
  }
  if (!accountName.test(name)) return;
  return { mode, name, window };
}

async function read({
  model,
  match,
  mode,
  customerName,
  id,
  range,
  start,
  end,
  timezone,
  when,
  itemsRequested,
}) {
  const recommend = mode === 'recommend';
  const sales = await model.getCollection('sales');
  const qty = reportStockUnits();
  const catalog = { license: model.licenseId, ...branchScope(model.branchId), ...activeCatalog() };
  // Group once per receipt before counting purchases. Multiple lines on one
  // ticket are not separate visits. Never join by a mutable product name.
  const results = await sales
    .aggregate(
      [
        {
          $match: {
            ...match,
            training: { $ne: true },
            is_training: { $ne: true },
            deleted: { $ne: true },
            is_deleted: { $ne: true },
          },
        },
        { $unwind: '$items' },
        {
          $set: {
            product: {
              $convert: {
                input: { $ifNull: ['$items.item_id', '$items.item'] },
                to: 'objectId',
                onError: null,
                onNull: null,
              },
            },
            label: { $ifNull: ['$items.item_name', '$items.name'] },
            units: qty,
          },
        },
        { $match: { units: { $gt: 0, $lte: Number.MAX_SAFE_INTEGER } } },
        {
          $group: {
            _id: {
              receipt: '$_id',
              product: '$product',
              fallback: { $cond: [{ $eq: ['$product', null] }, '$label', null] },
            },
            date: { $first: '$date' },
            label: { $first: '$label' },
            units: { $sum: '$units' },
          },
        },
        { $sort: { date: -1, '_id.receipt': -1 } },
        {
          $group: {
            _id: { product: '$_id.product', fallback: '$_id.fallback' },
            bills: { $sum: 1 },
            last: { $first: '$date' },
            label: { $first: '$label' },
            units: { $sum: '$units' },
          },
        },
        ...(recommend
          ? [
              { $match: { '_id.product': { $ne: null }, bills: { $gte: 2 } } },
              {
                $lookup: {
                  from: 'items',
                  localField: '_id.product',
                  foreignField: '_id',
                  pipeline: [
                    // MongoDB can convert booleans and dates to positive
                    // doubles. Only accept actual quantities and legacy numeric text.
                    {
                      $match: {
                        ...catalog,
                        available_quantity: {
                          $type: ['double', 'decimal', 'int', 'long', 'string'],
                        },
                      },
                    },
                    {
                      $project: {
                        name: 1,
                        itemid: 1,
                        stock: {
                          $convert: {
                            input: '$available_quantity',
                            to: 'double',
                            onError: null,
                            onNull: null,
                          },
                        },
                        track_inventory: 1,
                      },
                    },
                    {
                      $match: {
                        track_inventory: { $in: [true, 'true'] },
                        stock: { $gt: 0, $lte: Number.MAX_SAFE_INTEGER },
                      },
                    },
                  ],
                  as: 'current',
                },
              },
              { $unwind: '$current' },
            ]
          : []),
        { $sort: { bills: -1, last: -1, units: -1, _id: 1 } },
        { $limit: 51 },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  const base = {
    customer_profile: mode,
    customer_id: id,
    customer_name: customerName,
    period: range.period,
    metrics: [],
    scope: {
      branch_id: String(model.branchId),
      from: start?.toISOString() || null,
      to: end.toISOString(),
      timezone,
    },
  };
  const context = customerName + ' · ' + when;
  if (!results.length)
    return {
      ...base,
      answer:
        context +
        '. ' +
        (recommend
          ? 'No active in-stock products were bought on at least two separate bills.'
          : 'No purchased items with positive quantities were found.'),
    };
  const rows = results
    .slice(0, 50)
    .map((item) => [
      recommend
        ? [item.current.name, item.current.itemid].filter(Boolean).join(' · ')
        : item.label || 'Unnamed item',
      item.bills,
      Number(item.units.toFixed(6)),
      moment.tz(item.last, timezone).format('YYYY-MM-DD'),
      ...(recommend ? [item.current.stock] : []),
    ]);
  if (itemsRequested && !recommend && results.length <= 3) {
    const summary = rows.map(([name, , units]) => name + ' × ' + units).join(' · ');
    if (summary.length <= 120 && !/[\r\n]/.test(summary))
      return { ...base, answer: context + '.\n' + summary };
  }
  const title = recommend ? 'Repeat purchase suggestions' : 'Purchase history by product';
  return {
    ...base,
    answer:
      itemsRequested && !recommend
        ? context +
          ' · ' +
          (results.length > 50 ? 'Top 50' : results.length) +
          (results.length === 1 ? ' product.' : ' products.')
        : context +
          '. ' +
          (recommend ? 'Consider offering ' : 'Most frequent purchase: ') +
          rows[0][0] +
          ' (' +
          rows[0][1] +
          (rows[0][1] === 1 ? ' bill).' : ' bills).'),
    presentation: {
      version: 1,
      layout: 'visitHistory',
      customerProducts: true,
      paginate: true,
      title,
      ...(recommend
        ? { itemIds: results.slice(0, 50).map((item) => String(item._id.product)) }
        : {}),
      columns: ['Product', 'Bills', 'Units', 'Last bought', ...(recommend ? ['In stock'] : [])],
      rows,
      note:
        (results.length > 50 ? 'Top 50 products. ' : '') +
        (recommend
          ? 'Ranked by repeat purchases, then recency. Only active products with tracked stock on hand are included. No stock has been reserved or message sent.'
          : 'Units use stock conversions. Products without a saved ID are grouped by receipt name. Cancelled bills and full returns are excluded.'),
    },
    suggestions: [recommend ? 'Show their purchase history' : 'Recommend products for them'],
  };
}
// Compare the displayed snapshot with a fresh, permission-scoped report.
// This fingerprint only detects changes. It never grants report access.
function fingerprint(report) {
  const { customer_id, customer_name, customer_profile, scope, period, presentation } = report;
  if (!presentation?.rows?.length) return;
  return require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        customer_id,
        customer_name,
        customer_profile,
        period,
        scope.branch_id,
        scope.timezone,
        scope.from,
        scope.to,
        presentation.columns,
        presentation.rows,
        presentation.itemIds,
      ])
    )
    .digest('hex');
}

async function checkExport(req, res) {
  const { report_branch, customer_id, mode, period, from, to, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  const dashboard = require('../controllers/dashboard.controller');
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !allowed(req.user) ||
    !dashboard.canSeeFinancials(req.user) ||
    !dashboard.checkPermission('report', 'read', req.user) ||
    (mode === 'statement' && !require('./ai-assist-receivables').canRead(req)) ||
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', req.user)
  )
    return res.status(403).json({
      type: 'error',
      message: 'Customer report access is required in the original outlet.',
    });
  const date = (value) =>
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
  if (
    !['recommend', 'history', 'statement'].includes(mode) ||
    typeof customer_id !== 'string' ||
    !/^[a-f0-9]{24}$/.test(customer_id) ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check) ||
    typeof period !== 'string' ||
    !/^[a-z_]{1,40}$/.test(period) ||
    !date(to) ||
    (from !== null && (!date(from) || Date.parse(from) > Date.parse(to)))
  )
    return res
      .status(400)
      .json({ type: 'error', message: 'Run the customer report again before downloading.' });
  const model = await dashboard.ensureContext(req);
  const range = {
    period,
    label: period.replace(/_/g, ' '),
    start_date: from === null ? null : new Date(from),
    end_date: new Date(to),
  };
  const current = await require('./ai-assist-largest-bill').read(
    req,
    model,
    period,
    '',
    'customer_revenue',
    range,
    { id: customer_id },
    null,
    { profile: mode, customerInvoices: true }
  );
  if (fingerprint(current) !== check)
    return res.status(409).json({
      type: 'error',
      message: 'The customer report changed. Run it again before downloading.',
    });
  const { columns, rows } = current.presentation;
  return res.json({
    type: 'success',
    data: { columns, rows, name: current.customer_name, period },
  });
}

module.exports = { parse, purchaseReply, read, allowed, discovery, fingerprint, checkExport };
