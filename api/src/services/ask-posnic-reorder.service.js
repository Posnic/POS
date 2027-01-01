'use strict';

const { orderQuantity, pendingLine } = require('./ai-assist-order-quantities');
const { reportableSales, reportStockUnits } = require('../helpers/reportable-sales');

const { activeCatalog, purchaseCost } = require('./ask-posnic-catalog');
const moment = require('moment-timezone');
const crypto = require('crypto');
const numeric = (field) => ({ $convert: { input: field, to: 'double', onError: null, onNull: 0 } });
const string = (field) => ({ $convert: { input: field, to: 'string', onError: '', onNull: '' } });
const round = (value) => Math.round(value * 1000) / 1000;

function durationDays(amount, unit) {
  const words = {
    a: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
  };
  return (words[amount] ?? Number(amount || 1)) * (unit.startsWith('week') ? 7 : 1);
}

function salesHistory(text) {
  const match =
    /(?:^(?:(?:use|using|based on) )?|,? (?:using|based on|from) )(?:the )?(?:last|past|previous) (?:(\d+|[a-z]+) )?(days?|weeks?)(?: of sales)?$/.exec(
      text
    );
  if (!match || (!match[1] && match[2].endsWith('s'))) return;
  return { rest: text.slice(0, match.index), days: durationDays(match[1], match[2]) };
}

// Only consume complete time refinements. Product and outlet requests need
// their own resolution and must not silently become an outlet-wide forecast.
function coverRefinement(question) {
  let text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(/^(?:and |what about |how about |show me )/, '');
  const change = {};
  const history = salesHistory(text);
  if (history) {
    change.lookback_days = history.days;
    text = history.rest;
  }
  if (text) {
    const future =
      /^(?:(?:within|in|for) (?:the )?(?:next )?|(?:the )?next )(?:(\d+|[a-z]+) )?(days?|weeks?)$/.exec(
        text
      );
    if (!future || (!future[1] && !/next (day|week)$/.test(text))) return;
    change.coverage_days = durationDays(future[1], future[2]);
  }
  if (Object.keys(change).length && Object.values(change).every((n) => !Number.isNaN(n)))
    return change;
}

function options(input = {}, question = '') {
  input = input || {};
  if (typeof input !== 'object' || Array.isArray(input))
    throw Object.assign(new Error('Planning options must contain lookback and coverage days.'), {
      statusCode: 400,
    });
  const bounded = (value, fallback, min) => {
    if (
      value !== undefined &&
      typeof value !== 'number' &&
      !(typeof value === 'string' && /^\d+$/.test(value.trim()))
    )
      throw Object.assign(new Error('Planning days must be whole numbers.'), { statusCode: 400 });
    const number = value === undefined ? fallback : Number(value);
    if (!Number.isInteger(number) || number < min || number > 90)
      throw Object.assign(new Error(`Planning days must be whole numbers from ${min} to 90.`), {
        statusCode: 400,
      });
    return number;
  };
  const daysFor = (pattern) => {
    const match = question.toLowerCase().match(pattern);
    if (!match) return undefined;
    return durationDays(match[1], match[2]);
  };
  return {
    lookback_days: bounded(
      input.lookback_days ??
        daysFor(/\b(?:last|previous|past)\s+(?:(\d+|one|two|three|four)\s+)?(days?|weeks?)\b/i),
      30,
      7
    ),
    coverage_days: bounded(
      input.coverage_days ?? daysFor(/\bnext\s+(?:(\d+|one|two|three|four)\s+)?(days?|weeks?)\b/i),
      7,
      1
    ),
  };
}

// Resolve the complete question before narrowing a stock projection. The
// planning API also uses coverage_days for supplier orders, so that number
// alone must never silently filter the ordinary days-of-stock report.
function coverWindow(question) {
  const text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const history = salesHistory(text);
  const normalized = (history ? history.rest : text).replace(/ next (day|week)$/, ' next 1 $1');
  const match =
    /^(?:(?:please|can you|could you) )?(?:(?:what|which|show|list)(?: me)? (?:products|items|goods|stock|skus)(?: that)?(?: will| could| might| may| are likely to)? (?:run out|sell out|go out of stock)|what (?:will|might|could) (?:run out|sell out)|(?:show|list)(?: me)? (?:products|items|skus) with (?:at most|up to)) (?:within |in )?(?:the )?(?:next )?(\d+|[a-z]+) (days?|weeks?)(?: of (?:stock|inventory)(?: left)?)?$/.exec(
      normalized
    );
  if (!match) return;
  const days = durationDays(match[1], match[2]);
  if (Number.isNaN(days) || (history && Number.isNaN(history.days))) return;
  return history ? { days, lookback_days: history.days } : { days };
}

// Do not treat the basis of a shop-wide forecast as a product name.
function outletForecast(question) {
  if (
    /^(?:(?:what are|show(?: me)?|list|give me) )?(?:(?:the|our|my) )?(?:suggested|recommended) (?:reorder|restock|purchase|replenishment) (?:amounts|quantities|units)[?.!]*$/i.test(
      question.trim()
    )
  )
    return true;
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |(?:can|could) you )/, '')
    .replace(/^(?:recommend|suggest|estimate|calculate|work out|tell me) /, '');
  if (
    /^(?:(?:what|which (?:items|products)|what (?:items|products)) (?:should (?:i|we)|do (?:i|we) (?:have|need) to) (?:order|buy|purchase|reorder)(?: for (?:my|our|the|this) (?:shop|store|outlet))?|what needs (?:ordering|buying)|(?:items|products) to (?:order|buy)|how much (?:stock|inventory) (?:should (?:i|we)|do (?:i|we) need to) (?:order|buy|purchase|reorder))(?: today| now| for (?:the )?next week)?$/.test(
      text
    )
  )
    return true;
  const request =
    /^how (?:many(?: units| items)?|much(?: stock| inventory)?) (?:to|should (?:i|we)) (?:buy|order|reorder|restock|purchase) (?:based on|depending on|using|given|according to) (.+)$/.exec(
      text
    );
  return (
    !!request &&
    /^(?:(?:the |our )?(?:forecast|expected|projected|anticipated|predicted) (?:demand|sales)|how much (?:we think |i think )?(?:people|customers|shoppers) will (?:buy|want|need))$/.test(
      request[1]
    )
  );
}

// Preserve product text until the operator and outlet have been checked.
function coverProduct(question) {
  const text = String(question || '')
    .trim()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |(?:can|could) you )/i, '');
  const match =
    /^(?:how many days? of (?:stock|inventory)(?: (?:are |is )?(?:left|remaining))?|(?:what(?:'s| is)|show(?: me)?) (?:the )?(?:stock cover|days? of stock)(?: left)?) (?:for|of) (.+)$/i.exec(
      text
    ) ||
    /^how many days? of (.+?) (?:do (?:we|i) have(?: left)?|are left|remain)$/i.exec(text) ||
    /^how long (?:will|can) (.+?) last(?: us)?$/i.exec(text) ||
    /^when will (?:we run out of (.+)|(.+?) run out)$/i.exec(text);
  const name = (match?.[1] || match?.[2])
    ?.replace(/^(?:our |the )?(?:stock|supply) of /i, '')
    .trim();
  if (
    !name ||
    /^(?:(?:our|my|the|this|current|all) )*(?:stock|inventory|supplies|goods|items?|products?|everything|stock levels?)$/i.test(
      name
    )
  )
    return;
  return {
    name,
    relative: /^(?:it|that|this|this item|that item|this product|that product)$/i.test(name),
  };
}

function productRequest(question) {
  if (outletForecast(question)) return;
  if (/^how much (?:money )?do (?:i|we) need to spend to restock[?.!]*$/i.test(question.trim()))
    return;
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |(?:can|could) you )/i, '')
    .replace(
      / (?:for |over |in )?(?:the )?next (?:(?:\d+|one|two|three|four) )?(?:days?|weeks?)$/i,
      ''
    );
  const match =
    /^(.+?) (?:is |is running |running )low[, ]+how (?:many|much)(?: (?:should (?:i|we)|do (?:i|we) need to|to)) (?:order|reorder|restock|buy|purchase)$/i.exec(
      text
    ) ||
    /^how (?:many(?: units)?|much)(?: stock)? (?:should (?:we|i)|do (?:we|i) need to) (?:order|reorder|restock|buy|purchase) (?:of |for )?(.+)$/i.exec(
      text
    ) ||
    /^how (?:many|much) (?:units? of |of )?(.+?) (?:should (?:we|i)|do (?:we|i) need to|to) (?:order|reorder|restock|buy|purchase)$/i.exec(
      text
    ) ||
    /^(?:should (?:we|i) (?:reorder|restock)|(?:what(?:'s| is)|recommend|suggest|show(?: me)?|estimate) (?:the )?(?:reorder|replenishment|purchase|restocking) quantit(?:y|ies) (?:of|for)) (.+)$/i.exec(
      text
    );
  const name = match?.[1].trim();
  if (
    !name ||
    /^(?:(?:all|the|our|my|low[- ]stock|these|those) )*(?:stock|inventory|items?|products?|goods|supplies|skus?|everything|today|now)$/i.test(
      name
    )
  )
    return;
  return {
    name,
    relative: /^(?:it|this|that|this item|that item|this product|that product)$/i.test(name),
  };
}

function productChange(question) {
  const match = /^(?:what about|how about|and) (.{1,100}?)[?.!]*$/i.exec(question.trim());
  if (
    !match ||
    /\b(?:today|yesterday|next|last|past|previous|stock|sales|week|days?|months?|branches?|outlets?|this|that|them|those|suppliers?|customers?|all|others?|instead|prices?|costs?)\b/i.test(
      match[1]
    )
  )
    return;
  return { name: match[1].trim() };
}

// A name-only refinement belongs to the immediately preceding forecast.
function coverSwitch(question) {
  const match = /^(?:what about|how about|and|same for) (.{1,180}?)$/i.exec(
    question
      .trim()
      .replace(/[?.!]+$/, '')
      .replace(/\s+/g, ' ')
  );
  if (!match) return;
  const history = salesHistory(
    match[1].toLowerCase().replace(/ for (?:the )?(?=(?:last|past|previous) )/, ' from the ')
  );
  const subject = (history ? match[1].slice(0, history.rest.length) : match[1]).replace(
    / instead$/i,
    ''
  );
  const all = /^(?:all|all (?:the )?(?:items|products|skus)|everything)$/i.test(subject);
  const item = all ? null : productChange('and ' + subject);
  if (
    !all &&
    (!item ||
      /\b(?:order|reorder|buy|sell|add|delete|change|remove|show|discount|profit|tax|revenue|returns?|payments?|invoices?|expenses?|bills?|units?|quantity|report|now|tomorrow|within)\b/i.test(
        subject
      ))
  )
    return;
  return { item, all, history: history?.days };
}

async function productTarget(model, request, reference, cover = false) {
  const filter =
    typeof reference === 'string' && /^[a-f0-9]{24}$/.test(reference)
      ? { _id: new (require('mongodb').ObjectId)(reference) }
      : null;
  if (!filter && (request.relative || !request.name || request.name.length > 200))
    return { answer: 'Which item should I plan for? Give its name or SKU.' };
  const items = await model.getCollection('items');
  const { branch_id, ...catalog } = model.getContextMatch(activeCatalog());
  const pattern = filter
    ? null
    : new RegExp('^' + request.name.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&') + '$', 'i');
  const matches = await items
    .find(
      {
        ...catalog,
        $and: [
          require('../utils/item-barcodes').branchScope(branch_id),
          filter || {
            $or: ['name', 'itemid', 'sku', 'barcode_id', 'barcodes'].map((key) => ({
              [key]: pattern,
            })),
          },
        ],
      },
      { projection: { name: 1, track_inventory: 1 } }
    )
    .limit(2)
    .toArray();
  if (!matches.length)
    return { answer: 'I couldn’t find that active item in this outlet. Check its name or SKU.' };
  if (matches.length > 1)
    return {
      answer: cover
        ? 'More than one item matches. Which SKU should I check?'
        : 'More than one item matches. Give the exact SKU to check the reorder quantity.',
    };
  const item = matches[0];
  if (String(item.track_inventory) !== 'true')
    return {
      answer:
        item.name +
        (cover
          ? ' · Quantity not tracked. I need a stock count to estimate days left.'
          : ' · Quantity not tracked. I need a stock count to estimate an order.'),
    };
  return { id: String(item._id), name: item.name };
}

const reportFilters = {
  reorder_suggestions: { suggested: { $gt: 0 } },
  stock_cover: {},
  stock_excess: { excess: { $gt: 0 } },
  stock_velocity: { sold: { $gt: 0 } },
  dormant_stock: { stock: { $gt: 0 }, sold: 0 },
  clearance_review: { stock: { $gt: 0 }, excess: { $gte: 1 } },
};
const intents = Object.keys(reportFilters);
async function read(
  model,
  input,
  at = new Date(),
  intent = 'reorder_suggestions',
  { transfer = false, withinHorizon = false, exportRows = false, productId } = {}
) {
  if (!intents.includes(intent)) throw new Error('Unknown demand report.');
  if (!model?.branchId || !model?.licenseId)
    throw new Error('An authenticated shop and outlet are required.');
  if (
    productId !== undefined &&
    (!['stock_cover', 'reorder_suggestions'].includes(intent) ||
      typeof productId !== 'string' ||
      !/^[a-f0-9]{24}$/.test(productId))
  )
    throw Object.assign(new Error('Choose an item again to plan stock.'), { statusCode: 400 });
  const settings = options(input),
    timezone = moment.tz.zone(model.timeZone) ? model.timeZone : 'UTC';
  const end = moment.tz(at, timezone).startOf('day'),
    start = end.clone().subtract(settings.lookback_days, 'days');
  if (!end.isValid()) throw new Error('A valid planning date is required.');
  const sales = await model.getCollection('sales');
  const { branch_id, ...catalog } = model.getContextMatch({
    ...activeCatalog(),
    track_inventory: { $in: [true, 'true'] },
  });
  Object.assign(catalog, require('../utils/item-barcodes').branchScope(branch_id));
  const branch = await (
    await model.getCollection('branches')
  ).findOne(
    { _id: branch_id, license: catalog.license },
    { projection: { notification_range: 1 } }
  );
  const floor = Number(branch?.notification_range ?? 0);
  const threshold = Number.isFinite(floor) && floor >= 0 ? floor : 0;
  const transferScope = transfer
    ? await require('./demo-data').filter({ branchId: model.branchId, licenseId: model.licenseId })
    : {};
  if (transfer) Object.assign(catalog, transferScope);
  const order = {
    reorder_suggestions: { suggested: -1 },
    stock_cover: { days: 1 },
    stock_excess: { excess: -1 },
    stock_velocity: { unit: 1, sold: -1 },
    dormant_stock: { stock: -1 },
    clearance_review: { excess: -1 },
  };
  const limited = intent === 'stock_cover' && withinHorizon;
  // Compare unrounded stock and sales before sorting, counting or limiting.
  // Products with no observed sales have no defensible depletion date.
  const matches = limited
    ? {
        sold: { $gt: 0 },
        $expr: {
          $lte: [
            { $multiply: [{ $toDecimal: '$stock' }, settings.lookback_days] },
            { $multiply: [{ $toDecimal: '$sold' }, settings.coverage_days] },
          ],
        },
      }
    : reportFilters[intent];
  const soldQuantity = reportStockUnits();
  const factor = numeric({ $ifNull: ['$items.unit_conversion.factor', 1] });
  const fullHistory = transfer || ['dormant_stock', 'clearance_review'].includes(intent);
  // One bounded aggregation reads all three independently scoped sources. An
  // unavailable incoming-order source fails the plan instead of assuming zero.
  const [data = {}] = await sales
    .aggregate(
      [
        {
          $match: model.getContextMatch({
            date: { $gte: start.toDate(), $lt: end.toDate() },
            ...reportableSales(),
            ...transferScope,
            training: { $ne: true },
            is_training: { $ne: true },
            deleted: { $ne: true },
            is_deleted: { $ne: true },
          }),
        },
        { $unwind: '$items' },
        {
          $group: {
            _id: string({ $ifNull: ['$items.item_id', '$items.item'] }),
            invalid_sales: {
              $sum: {
                $cond: [
                  {
                    $or: [
                      { $lte: [factor, 0] },
                      { $eq: [{ $ifNull: [soldQuantity, null] }, null] },
                      { $eq: [numeric(soldQuantity), null] },
                      { $lt: [numeric(soldQuantity), 0] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            sold: {
              $sum: {
                $max: [0, numeric(soldQuantity)],
              },
            },
          },
        },
        {
          $unionWith: {
            coll: 'purchase_orders',
            pipeline: [
              {
                $match: model.getContextMatch({
                  ...transferScope,
                  status: { $in: ['ordered', 'partial'] },
                }),
              },
              { $unwind: '$items' },
              { $project: pendingLine() },
            ],
          },
        },
        {
          $unionWith: {
            coll: 'items',
            pipeline: [
              {
                $match: catalog,
              },
              {
                $project: {
                  _id: string('$_id'),
                  catalog: { $literal: 1 },
                  name: '$name',
                  stock: {
                    $convert: {
                      input: '$available_quantity',
                      to: 'double',
                      onError: null,
                      onNull: null,
                    },
                  },
                  reorder_point: numeric({ $ifNull: ['$reorder_point', threshold] }),
                  added: {
                    $convert: { input: '$created_date', to: 'date', onNull: null, onError: null },
                  },
                  expiry: '$items_expiry_date',
                  selling: numeric('$selling_price'),
                  supplier_id: string('$supplier_id'),
                  supplier_name: '$supplier_name',
                  prices: {
                    company_price: '$company_price',
                    cost_price: '$cost_price',
                    purchase_price: '$purchase_price',
                  },
                  unit: '$unit',
                  barcode_id: {
                    $cond: [
                      { $ne: [{ $trim: { input: string('$itemid') } }, ''] },
                      '$itemid',
                      '$sku',
                    ],
                  },
                },
              },
            ],
          },
        },
        {
          $group: {
            _id: '$_id',
            sold: { $sum: '$sold' },
            invalid_sales: { $sum: '$invalid_sales' },
            added: { $max: '$added' },
            expiry: { $max: '$expiry' },
            selling: { $max: '$selling' },
            incoming: { $sum: '$incoming' },
            incoming_invalid: { $sum: '$incoming_invalid' },
            catalog: { $sum: '$catalog' },
            name: { $max: '$name' },
            stock: { $max: '$stock' },
            reorder_point: { $max: '$reorder_point' },
            supplier_id: { $max: '$supplier_id' },
            supplier_name: { $max: '$supplier_name' },
            prices: { $max: '$prices' },
            unit: { $max: '$unit' },
            barcode_id: { $max: '$barcode_id' },
          },
        },
        { $match: { catalog: 1, ...(productId ? { _id: productId } : {}) } },
        { $set: { daily_rate: { $divide: ['$sold', settings.lookback_days] } } },
        {
          $set: {
            target: {
              $max: ['$reorder_point', { $multiply: ['$daily_rate', settings.coverage_days] }],
            },
          },
        },
        {
          $set: {
            days: {
              $cond: [
                { $gt: ['$sold', 0] },
                { $divide: [{ $max: [0, '$stock'] }, '$daily_rate'] },
                1e100,
              ],
            },
            excess: { $round: [{ $subtract: ['$stock', '$target'] }, 9] },
            suggested: {
              $max: [0, { $subtract: [{ $subtract: ['$target', '$stock'] }, '$incoming'] }],
            },
          },
        },
        { $set: { suggested: { $round: ['$suggested', 9] } } },
        {
          $set: {
            valid: {
              $and: [
                { $ne: ['$stock', null] },
                { $gte: ['$reorder_point', 0] },
                { $eq: ['$invalid_sales', 0] },
                { $eq: ['$incoming_invalid', 0] },
                ...(fullHistory
                  ? [{ $ne: ['$added', null] }, { $lte: ['$added', start.toDate()] }]
                  : []),
              ],
            },
          },
        },
        {
          $facet: {
            excluded: [{ $match: { valid: false } }, { $count: 'value' }],
            invalidOrders: [{ $match: { incoming_invalid: { $gt: 0 } } }, { $limit: 1 }],
            rows: [
              { $match: { valid: true, ...matches } },
              ...(intent === 'stock_velocity'
                ? [
                    {
                      $setWindowFields: {
                        partitionBy: { $ifNull: ['$unit', ''] },
                        output: { fastest: { $max: '$sold' }, slowest: { $min: '$sold' } },
                      },
                    },
                  ]
                : []),
              { $sort: { ...order[intent], name: 1, _id: 1 } },
              { $limit: transfer || exportRows ? 5000 : 500 },
            ],
            count: [{ $match: { valid: true, ...matches } }, { $count: 'value' }],
          },
        },
      ],
      { maxTimeMS: 15000, allowDiskUse: true }
    )
    .toArray();
  if (intent === 'reorder_suggestions' && data.invalidOrders?.length)
    throw new Error('Check quantities on open purchase orders before planning a reorder.');
  const rows = (data.rows || []).map((row) => {
    const result = {
      ...(transfer ? { expiry: row.expiry } : {}),
      ...(intent === 'clearance_review'
        ? { expiry: row.expiry, selling: row.selling, reserved: row.target }
        : {}),
      item_id: row._id,
      item_name: row.name || 'Unnamed item',
      sold: round(row.sold),
      days: row.sold > 0 ? round(row.days) : null,
      excess: round(row.excess),
      ...(intent === 'stock_velocity'
        ? {
            pace:
              row.fastest === row.slowest
                ? 'Same pace'
                : row.sold === row.fastest
                  ? 'Fastest'
                  : row.sold === row.slowest
                    ? 'Slowest'
                    : 'Between',
          }
        : {}),
      daily_rate: round(row.daily_rate),
      current_quantity: row.stock,
      incoming: transfer ? row.incoming : round(row.incoming),
      reorder_point: row.reorder_point,
      target: transfer ? Math.max(row.reorder_point, row.sold) : round(row.target),
      qty_ordered: orderQuantity(row.suggested),
      supplier_id: row.supplier_id || '',
      supplier_name: row.supplier_name || '',
      unit_cost: purchaseCost(row.prices || {}),
      unit: typeof row.unit === 'string' ? row.unit : '',
      barcode_id: row.barcode_id == null ? '' : String(row.barcode_id),
    };
    if (
      ![
        result.current_quantity,
        result.qty_ordered,
        result.incoming,
        result.sold,
        result.target,
      ].every(Number.isFinite)
    )
      throw new Error('Check stock and sales quantities before using reorder suggestions.');
    result.planning_fingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify(result))
      .digest('hex');
    return result;
  });
  return {
    rows,
    count: data.count?.[0]?.value || 0,
    excluded: data.excluded?.[0]?.value || 0,
    plan: {
      ...settings,
      ...(productId ? { planning_item: productId } : {}),
      ...(limited ? { within_horizon: true } : {}),
      timezone,
      from: start.toISOString(),
      to: end.clone().subtract(1, 'millisecond').toISOString(),
      as_of: new Date(at).toISOString(),
    },
  };
}

function clearance(result) {
  const { plan, rows, count, excluded } = result;
  const today = moment.tz(plan.as_of, plan.timezone).format('YYYY-MM-DD');
  const offers = [];
  let held = 0;
  for (const item of rows) {
    if (item.expiry) {
      const expiry =
        item.expiry instanceof Date
          ? moment.tz(item.expiry, plan.timezone)
          : moment.tz(String(item.expiry), moment.ISO_8601, true, plan.timezone);
      if (!expiry.isValid() || expiry.format('YYYY-MM-DD') <= today) {
        held++;
        continue;
      }
    }
    const limit = Math.floor(item.current_quantity - item.reserved);
    if (limit < 1 || !Number.isSafeInteger(limit)) {
      held++;
      continue;
    }
    const sku =
      item.barcode_id && item.barcode_id !== item.item_name ? ' · ' + item.barcode_id : '';
    const planText = !(item.unit_cost > 0 && item.selling > item.unit_cost)
      ? 'Feature at regular price. Check cost and margin first.'
      : item.sold === 0
        ? 'Pair with a bestseller as an optional add-on.'
        : limit >= 2
          ? 'Trial a two-unit offer. Check margin before discounting.'
          : 'Feature as a checkout add-on.';
    const unit = item.unit || 'units';
    const displayUnit =
      limit === 1 ? unit.replace(/^(piece|unit|pack|bottle|bag|carton)s$/i, '$1') : unit;
    offers.push([
      item.item_name + sku,
      item.current_quantity,
      item.sold,
      limit + ' ' + displayUnit,
      planText,
    ]);
  }
  const title = 'Clearance recommendations';
  const summary =
    offers.length +
    ' promotion candidate' +
    (offers.length === 1 ? '' : 's') +
    ' after reserving the higher of the reorder level and ' +
    plan.coverage_days +
    ' days of demand. No prices were changed.';
  const note = [
    'Based on ' +
      plan.lookback_days +
      ' complete days. Check lot expiry, availability, tax and margin before launching.',
    excluded ? excluded + ' records lack valid data or a full history.' : '',
    held ? held + ' candidates withheld for expiry or quantity checks.' : '',
    count > rows.length
      ? 'Reviewed the first ' + rows.length + ' of ' + count + ' surplus items.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    answer: summary,
    summary,
    source: 'Outlet inventory and recorded sales',
    metrics: [],
    presentation: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      title,
      recommendationColumn: 4,
      columns: ['Product', 'On hand', 'Sold', 'Offer up to', 'Suggested promotion'],
      rows: offers,
      note,
    },
  };
}

function coverSummary({ rows, count, plan, excluded }, heading) {
  const history = plan.lookback_days + ' complete days';
  if (!count) {
    if (excluded) return 'No matching estimates. Check the excluded stock records.';
    return plan.within_horizon
      ? heading + ' · No matches with recorded sales.'
      : 'No tracked products to estimate.';
  }
  const noSales = rows.every((row) => row.days === null);
  const examples = [];
  for (const row of rows.slice(0, 3)) {
    const duration =
      row.current_quantity <= 0
        ? 'out of stock'
        : noSales
          ? row.current_quantity + ' on hand'
          : row.days === null
            ? 'no sales'
            : row.days < 0.001
              ? 'under 0.001 day'
              : 'about ' + row.days + (row.days === 1 ? ' day' : ' days');
    const sku =
      row.barcode_id && row.barcode_id !== row.item_name ? ' (SKU ' + row.barcode_id + ')' : '';
    const example = row.item_name + sku + ' · ' + duration;
    if (examples.length && [...examples, example].join(' | ').length > 110) break;
    examples.push(example);
  }
  const more = count > examples.length ? ' · +' + (count - examples.length) + ' more' : '';
  const basis = plan.within_horizon
    ? heading
    : noSales
      ? 'No sales in the last ' + history + '. No reliable estimate.'
      : 'Sales history · ' + history + '.';
  return examples.join(' | ') + more + '\n' + basis;
}

function inventorySummary({ rows, count, plan, excluded }, intent, heading, label) {
  const period = plan.lookback_days + ' complete days';
  const quantity = (row, value) => {
    const unit = row.unit.trim();
    return value + ' ' + (!unit || /^qty$/i.test(unit) ? (value === 1 ? 'unit' : 'units') : unit);
  };
  if (!count) {
    const none = {
      stock_excess: 'No products above the ' + plan.coverage_days + '-day target.',
      dormant_stock: 'No stocked products met the no-sales criteria for the last ' + period + '.',
      stock_velocity: 'No recorded product sales to compare over the last ' + period + '.',
    };
    return none[intent] + (excluded ? '\nSome products lacked complete data or history.' : '');
  }
  if (intent === 'stock_velocity') {
    // Use the ranks computed over the full unit group, never the last visible row.
    const fast = rows.find((row) => row.pace === 'Fastest');
    if (fast) {
      const rank = (pace) => {
        const tied = rows.filter((row) => row.unit === fast.unit && row.pace === pace);
        if (!tied.length) return '';
        const names =
          tied.slice(0, 2).map(label).join(', ') +
          (tied.length > 2 ? ' +' + (tied.length - 2) + ' more' : '');
        return (
          pace +
          ' · ' +
          names +
          ' · ' +
          quantity(tied[0], tied[0].sold) +
          (tied.length > 1 ? ' each' : '')
        );
      };
      return (
        [rank('Fastest'), rank('Slowest')].filter(Boolean).join(' | ') +
        '\nSold over ' +
        period +
        '. Compare within each unit.'
      );
    }
    const row = rows[0];
    return (
      label(row) +
      ' · ' +
      quantity(row, row.sold) +
      ' sold over ' +
      period +
      (count === 1
        ? '.\nOnly one product had recorded sales.'
        : '.\nNo distinct fastest or slowest in the displayed groups.')
    );
  }
  const excess = intent === 'stock_excess';
  const examples = [];
  for (const row of rows.slice(0, 3)) {
    const example = label(row) + ' · ' + quantity(row, excess ? row.excess : row.current_quantity);
    if (examples.length && [...examples, example].join(' | ').length > 110) break;
    examples.push(example);
  }
  return (
    (excess ? heading : 'On hand with no sales in the last ' + period) +
    '\n' +
    examples.join(' | ') +
    (count > examples.length ? ' · +' + (count - examples.length) + ' more' : '')
  );
}

function stockAnswer(result, intent) {
  if (intent === 'clearance_review') return clearance(result);
  const { rows, count, plan, excluded } = result;
  const { lookback_days: history, coverage_days: horizon } = plan;
  const views = {
    stock_cover: {
      title: plan.within_horizon
        ? 'Stock risk · ' + horizon + (horizon === 1 ? ' day' : ' days')
        : 'Days of stock remaining',
      columns: ['On hand', 'Sold', 'Per day', 'Days left', 'Incoming'],
      values: (row) => [
        row.current_quantity,
        row.sold,
        row.daily_rate,
        row.days === null ? 'No sales' : row.days,
        row.incoming,
      ],
      note: plan.within_horizon
        ? 'Projected to run out within ' +
          horizon +
          (horizon === 1 ? ' day' : ' days') +
          ' at average daily sales. Includes depleted items with recorded sales. Excludes items without sales. Incoming orders are shown separately and do not extend the estimate.'
        : 'On hand divided by daily sales. Incoming orders are shown separately. No sales means there is no reliable end date.',
    },
    stock_excess: {
      title: 'Stock above the ' + horizon + '-day target',
      columns: ['On hand', 'Target', 'Excess', 'Incoming'],
      values: (row) => [row.current_quantity, row.target, row.excess, row.incoming],
      note: 'Excess is on-hand stock above expected demand or the reorder level, whichever is higher. Incoming units are excluded.',
    },
    stock_velocity: {
      title: 'Fast and slow movers',
      columns: ['Sold', 'Per day', 'On hand', 'Pace'],
      values: (row) => [row.sold, row.daily_rate, row.current_quantity, row.pace],
      note: 'Fastest and slowest are based on units sold per day within each unit of measure. Products with no sales are excluded.',
    },
    dormant_stock: {
      title: 'Potential dead stock',
      columns: ['On hand', 'Sold', 'Incoming'],
      values: (row) => [row.current_quantity, row.sold, row.incoming],
      note: 'Only items stocked now, listed for the full period and without recorded sales. Check availability history before clearance.',
    },
  };
  const view = views[intent];
  const label = (row) =>
    row.item_name +
    (row.barcode_id && row.item_name !== row.barcode_id ? ' · ' + row.barcode_id : '');
  const note =
    view.note +
    (count > rows.length ? ' Showing the first ' + rows.length + ' of ' + count + '.' : '') +
    (excluded
      ? ' Excluded ' +
        excluded +
        (excluded === 1 ? ' record' : ' records') +
        ' with incomplete data' +
        (intent === 'dormant_stock' ? ' or insufficient history' : '') +
        '.'
      : '');
  const heading = plan.within_horizon
    ? 'Stock running out within ' + horizon + (horizon === 1 ? ' day' : ' days')
    : view.title;
  const answer =
    intent === 'stock_cover'
      ? coverSummary(result, heading)
      : inventorySummary(result, intent, heading, label);
  return {
    answer,
    summary: answer,
    metrics: [],
    presentation: {
      version: 1,
      layout: 'stockPlanning',
      title: view.title,
      columns: ['Product', 'Unit', ...view.columns],
      rows: rows.map((row) => [label(row), row.unit || '—', ...view.values(row)]),
      stats: [
        ['Products', count],
        ['Sales history', history + ' days'],
      ],
      paginate: true,
      note,
    },
    source: 'Recorded sales, tracked inventory and open purchase orders',
  };
}

function reorderSummary({ count, rows, plan, excluded }) {
  const period = plan.coverage_days + (plan.coverage_days === 1 ? ' day' : ' days');
  if (!count)
    return excluded
      ? 'No recommendations from the available data.\nCheck the excluded stock quantities.'
      : 'No items were recommended for the next ' + period + '.';
  const quantity = (row) => {
    const unit = row.unit?.trim();
    if (!unit || /^qty$/i.test(unit))
      return row.qty_ordered + (row.qty_ordered === 1 ? ' unit' : ' units');
    return row.qty_ordered + ' ' + unit;
  };
  if (count === 1 && rows.length === 1) {
    const row = rows[0];
    return (
      row.item_name +
      ' · Order ' +
      quantity(row) +
      ' for the next ' +
      period +
      '.\nTarget ' +
      row.target +
      ' · ' +
      row.current_quantity +
      ' on hand · ' +
      row.incoming +
      ' incoming.'
    );
  }
  const preview = [];
  for (const row of rows.slice(0, 3)) {
    const label = row.item_name + ' × ' + quantity(row);
    if (preview.length && [...preview, label].join(' · ').length > 100) break;
    preview.push(label);
  }
  return (
    count +
    ' items need stock for the next ' +
    period +
    '.\n' +
    preview.join(' · ') +
    (count > preview.length ? ' · +' + (count - preview.length) + ' more' : '')
  );
}

function answer(result, intent = 'reorder_suggestions') {
  if (intent !== 'reorder_suggestions') return stockAnswer(result, intent);
  const plan = result.plan,
    visible = result.rows;
  return {
    answer: reorderSummary(result),
    metrics: visible.slice(0, 10).map((row) => ({
      label: [row.item_name, row.barcode_id].filter(Boolean).join(' · '),
      value: `Suggest ${row.qty_ordered} ${row.unit} · ${row.current_quantity} in stock · ${row.incoming} incoming · ${row.daily_rate}/day${row.supplier_name ? '' : ' · supplier needed'}`,
    })),
    presentation: {
      version: 1,
      layout: 'stockPlanning',
      paginate: true,
      note:
        (result.count > visible.length
          ? 'Showing the first ' + visible.length + ' recommendations. '
          : '') +
        (result.excluded
          ? result.excluded + ' records excluded for missing or inconsistent quantities. '
          : '') +
        `Based on ${plan.lookback_days} complete days of synced sales. The target is the higher of forecast demand and the reorder point. ` +
        (result.count ? 'Review supplier lead times before ordering.' : ''),
      title: 'Stock to order for the next ' + plan.coverage_days + ' days',
      columns: ['Item', 'To order', 'On hand', 'Incoming', 'Target', 'Units sold', 'SKU', 'Unit'],
      rows: visible.map((row) => [
        row.item_name,
        row.qty_ordered,
        row.current_quantity,
        row.incoming,
        row.target,
        row.sold,
        row.barcode_id || '—',
        row.unit || '—',
      ]),
    },
    source: 'Recorded sales, tracked inventory and open purchase orders',
    link: '#/purchaseorders',
    ...(result.count === visible.length && result.rows.some((row) => row.supplier_name)
      ? {
          action: {
            type: 'purchase_order',
            source: 'demand',
            label: 'Review suggested purchase orders',
            item_ids: visible.map((row) => row.item_id),
            ...options(plan),
          },
        }
      : {}),
  };
}

async function prepare(model, input, at = new Date()) {
  const productId =
    Array.isArray(input.item_ids) && input.item_ids.length === 1 ? input.item_ids[0] : undefined;
  const result = await read(model, options(input), at, 'reorder_suggestions', { productId });
  return prepareResult(model, input, result);
}

// Use the same operator, date window and complete row set that backed the
// visible report. Re-read only once so validation and grouping see the same stock.
async function fromReport(model, report, operator) {
  const { scope, action } = report;
  if (scope?.branch_id === String(model.branchId) && scope.product_count === 0)
    return { answer: 'That forecast had no items to order. No draft was created.' };
  if (
    scope?.branch_id !== String(model.branchId) ||
    scope.product_count > 500 ||
    !scope.planning_export?.check ||
    action?.type !== 'purchase_order' ||
    action.source !== 'demand' ||
    !Array.isArray(action.item_ids) ||
    action.item_ids.length !== scope.product_count
  )
    return {
      answer: 'Open a complete reorder report with assigned suppliers before preparing orders.',
    };
  const result = await read(model, options(scope), new Date(), 'reorder_suggestions', {
    exportRows: true,
    productId: scope.planning_item,
  });
  const current = result.count <= 500 && planningExport(result, 'reorder_suggestions', operator);
  if (
    !current ||
    current.ticket.check !== scope.planning_export.check ||
    !result.rows.every((row, i) => row.item_id === action.item_ids[i])
  )
    return { answer: 'The recommendations changed. Run the reorder report again before ordering.' };
  const payload = await prepareResult(model, { item_ids: action.item_ids }, result);
  return { payload: { ...payload, from_stock_report: true } };
}

async function prepareResult(model, input, result) {
  if (result.count > result.rows.length)
    throw new Error('This plan exceeds the review limit. Prepare orders in Purchasing.');
  let selected = result.rows;
  if (Object.prototype.hasOwnProperty.call(input, 'budget')) {
    if (input.item_ids !== undefined) throw new Error('Use only the reviewed budget quantities.');
    selected = await require('./ai-assist-purchase-budget').select(model, result, input.budget);
  } else if (Object.prototype.hasOwnProperty.call(input, 'item_ids')) {
    const ids = input.item_ids;
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 500 ||
      !ids.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) ||
      new Set(ids).size !== ids.length
    )
      throw new Error('Select one or more distinct products from the reorder report.');
    const requested = new Set(ids);
    selected = result.rows.filter((row) => requested.has(row.item_id));
    if (selected.length !== ids.length)
      throw new Error(
        'The selected products changed. Refresh the reorder report before preparing orders.'
      );
  }
  const groups = new Map(),
    skipped = [];
  let totalMinor = 0;
  for (const row of selected) {
    if (!row.supplier_name) {
      skipped.push([row.item_name, row.barcode_id].filter(Boolean).join(' · '));
      continue;
    }
    if (!Number.isFinite(row.unit_cost) || row.unit_cost < 0)
      throw new Error(
        `Enter a valid purchase cost for ${row.item_name} before preparing purchase orders.`
      );
    totalMinor += require('../utils/purchase-order-amount').lineCents(
      row.qty_ordered,
      row.unit_cost
    );
    if (!Number.isSafeInteger(totalMinor))
      throw new Error('The planned order value is too large. Check quantities and costs.');
    const key = row.supplier_id || row.supplier_name;
    if (!groups.has(key))
      groups.set(key, {
        supplier_id: row.supplier_id,
        supplier_name: row.supplier_name,
        items: [],
      });
    groups.get(key).items.push(row);
  }
  if (!groups.size)
    throw new Error('No suggested quantities with an assigned supplier are available.');
  return {
    source: 'demand',
    orders: [...groups.values()],
    skipped_without_supplier: skipped,
    plan: result.plan,
    ...(input.budget ? { budget: input.budget } : {}),
    eligible_count: selected.length,
    planned_count: selected.length - skipped.length,
  };
}

async function validate(model, payload) {
  if (!payload.plan?.as_of) throw new Error('Prepare a fresh reorder plan.');
  const result = await read(
    model,
    payload.plan,
    new Date(payload.plan.as_of),
    'reorder_suggestions',
    { productId: payload.plan.planning_item }
  );
  const selected = payload.budget
    ? await require('./ai-assist-purchase-budget').select(model, result, payload.budget)
    : result.rows;
  const byId = new Map(selected.map((row) => [row.item_id, row]));
  for (const order of payload.orders || [])
    for (const row of order.items || []) {
      const current = byId.get(row.item_id);
      if (
        !current ||
        current.planning_fingerprint !== row.planning_fingerprint ||
        current.qty_ordered !== row.qty_ordered ||
        current.unit_cost !== row.unit_cost ||
        current.supplier_id !== order.supplier_id ||
        current.supplier_name !== order.supplier_name
      )
        throw new Error(
          'Demand, inventory or incoming orders changed. Prepare a fresh reorder plan to review.'
        );
    }
}

// Bind the public file to the same complete set of products as the preview.
// The calculation timestamp changes on every read and is not a report filter.
function planningExport(result, intent, operator) {
  const { plan, count, rows } = result;
  if (!count || rows.length !== count || intent === 'clearance_review') return null;
  const table = answer(result, intent).presentation;
  const hash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const digest = hash([table.columns, table.rows]);
  const check = hash([
    operator,
    intent,
    plan.from,
    plan.to,
    plan.timezone,
    plan.lookback_days,
    plan.coverage_days,
    !!plan.within_horizon,
    result.excluded,
    ...(plan.planning_item ? [plan.planning_item] : []),
    // A supplier or cost change matters to the purchase review even when
    // the public quantity table looks identical. Keep costs off the CSV.
    rows.map((row) => (intent === 'reorder_suggestions' ? row.planning_fingerprint : row.item_id)),
    digest,
  ]);
  return {
    ticket: {
      check,
      digest,
      count,
      ...(plan.planning_item ? { planning_item: plan.planning_item } : {}),
    },
    columns: table.columns,
    rows: table.rows,
  };
}

module.exports = {
  outletForecast,
  coverSwitch,
  coverProduct,
  productRequest,
  productChange,
  productTarget,
  intents,
  options,
  read,
  answer,
  prepare,
  fromReport,
  validate,
  coverWindow,
  coverRefinement,
  planningExport,
};
