'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const receivings = require('../controllers/receivings.controller');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const platform = require('./ask-posnic-platform.service');
const { periodFrom } = require('./ask-posnic.service');
const { reportWindow } = require('./ai-assist-largest-bill');
const { branchTimezone } = require('../utils/date-preference');
const { purchaseScope, purchaseProductScope } = require('./purchase-visibility');
const demo = require('./demo-data');
const sourceLimit = 1000;

// कल can mean yesterday or tomorrow. Only a completed goods receipt
// disambiguates it here. Keep names, exclusions and other scopes intact.
function hindiReceiptDay(text) {
  const source =
    /^(?:(आज|कल) )?(?:सप्लायर(?:्स|ों)?|आपूर्तिकर्ता(?:ओं)?) से (?:(आज|कल) )?(.+)$/u.exec(text);
  if (!source || Boolean(source[1]) === Boolean(source[2])) return;
  const goods =
    /^(?:कौन(?:[ -]कौन)? (?:सा|सी|से)|क्या) (?:चीज़?ें|सामान|माल|उत्पाद|आइटम|वस्तुएँ) (.+)$/u.exec(
      source[3]
    );
  if (
    !goods ||
    !/^(?:आईं?|आए|आया|मिल[ाीे]|प्राप्त (?:हुआ|हुईं?|हुए))(?: (?:है|हैं|था|थी|थीं|थे))?$/u.test(
      goods[1]
    )
  )
    return;
  return source[1] || source[2];
}

function receivedPeriod(question) {
  const text = require('./ai-assist-request-prefix').conversationalBody(question);
  // A completed delivery requires a historical window, never a forecast.
  const day = hindiReceiptDay(text);
  if (day) return day === 'कल' ? 'yesterday' : 'today';
  const dates = [
    /^¿?qué (?:recibimos|(?:nos )?llegó) (hoy|ayer) de (?:los )?proveedores$/u,
    /^(hoje|ontem) (?:chegou (?:alguma )?mercadoria|chegaram (?:itens|produtos)) dos fornecedores(?:[?.] quais)?$/u,
    /^¿?qué (?:recibimos|(?:nos )?llegó) de (?:los )?proveedores (?:ya )?(hoy|ayer)$/u,
    /^what (?:items |goods |stock |products )?(?:arrived|came in|showed up|was delivered) from (?:our |the )?suppliers (?:earlier )?(today|yesterday)$/,
    /^(?:(?:ah|fala aí|me diga|me diz), )?quais (?:itens|produtos|mercadorias) (?:(?:chegaram|vieram|foram recebid(?:os|as)) dos|foram entregues pelos) fornecedores (hoje|ontem)(?: mesmo)?$/u,
    /^¿?qué (?:productos|artículos) (?:llegaron|vinieron) (hoy|ayer) de (?:los )?proveedores$/u,
    /^(இன்றைக்கு|இன்று|நேற்று) (?:(?:சப்ளையர்ல|சப்ளையர்(?:ஸ்)?கிட்ட|சப்ளையர்ஸிடம) இருந்து|சப்ளையரிடமிருந்து|சப்ளையர்களிடமிருந்து) (?:எந்த|எந்தப்|என்ன|என்னென்ன) (?:ஐட்டம்|ஐட்டங்க(?:ள்)?|பொருட்கள்|சரக்கு) (?:வந்துச்சு|வந்திருக்கு|வந்தன|வந்தது|பெறப்பட்டன|பெறப்பட்டுள்ளன)$/u,
  ];
  for (const pattern of dates) {
    const day = pattern.exec(text)?.[1];
    if (day)
      return ['yesterday', 'ontem', 'ayer', 'நேற்று', 'कल'].includes(day) ? 'yesterday' : 'today';
  }
  const received =
    /^¿?qué (?:artículos|productos) (?:fueron recibidos|recibimos|se recibieron)(?: de (?:los )?proveedores)? (hoy|ayer)$/u.exec(
      text
    );
  if (received) return received[1] === 'ayer' ? 'yesterday' : 'today';
}

function matches(question) {
  if (receivedPeriod(question)) return true;
  if (/\b(?:how (?:to|do|can|should)|returns?|refunds?|cash|payment|money|email)\b/i.test(question))
    return false;
  if (
    /^(?:please )?(?:add|mark|create|save|record|edit|update|delete|cancel|receive)\b/i.test(
      question.trim()
    )
  )
    return false;
  return (
    /\b(?:items?|stock|goods|inventory|products?|deliveries|shipments?)\b/i.test(question) &&
    /\b(?:received|arrive(?:d)?|delivered|came in)\b/i.test(question)
  );
}

function canRead(req) {
  // Respect explicit module denials even when the controller grants an admin default.
  return (
    moduleAccessAllowed(req.user, 'receiving', 'read') &&
    receivings.checkPermission('receiving', 'read', req.user)
  );
}

// Older movement rows can have neither a product record nor a purchase.
// Preserve that ledger history, but never count a known hidden source.
async function sources(db, context) {
  const { branchId, licenseId } = context;
  const scope = { license: licenseId, branch_id: branchId };
  const visible = await purchaseScope(context);
  const excluded = await db.collection('receivings').distinct(
    'receiving_id',
    {
      ...scope,
      $nor: [{ ...visible, training: { $ne: true }, is_training: { $ne: true } }],
    },
    { maxTimeMS: 15000 }
  );
  const blocked = excluded.filter((ref) => typeof ref === 'string' && ref);
  if (visible.receiving_id?.$not) blocked.push(visible.receiving_id.$not);
  const active = {
    ...scope,
    ...(await demo.filterFor('stocklogs', context)),
    deleted: { $ne: true },
    is_deleted: { $ne: true },
    training: { $ne: true },
    is_training: { $ne: true },
  };
  const incoming = {
    ...active,
    action: 'Add',
    process: { $in: ['Add Receiving', 'Receive Purchase'] },
    ...(blocked.length && { reference: { $nin: blocked } }),
  };
  const products = await purchaseProductScope(context);
  // One indexed lookup per product. Some installations saved its ID as text.
  const productCheck = [
    {
      $set: {
        productId: { $convert: { input: '$_id', to: 'objectId', onError: null, onNull: null } },
      },
    },
    {
      $lookup: {
        from: 'items',
        localField: 'productId',
        foreignField: '_id',
        pipeline: [{ $match: { $nor: [products] } }, { $project: { _id: 1 } }],
        as: 'hidden',
      },
    },
  ];
  return { scope, active, incoming, productCheck };
}

async function movements(db, visibility, date, now) {
  const { scope, active, incoming, productCheck } = visibility;
  // Stock can move before the receipt settles on standalone installations.
  // A claim belongs to one attempt, even when the same purchase is retried.
  const pending = await db.collection('receivings').distinct(
    'stock_movement_pending.token',
    {
      ...scope,
      'stock_movement_pending.action': 'receive',
    },
    { maxTimeMS: 15000 }
  );
  const [result] = await db
    .collection('stocklogs')
    .aggregate(
      [
        ...require('./purchase-arrivals').arrivalStages(incoming, active, now, date),
        { $match: { reversed: false } },
        {
          $set: {
            // Never coerce flags or dates to units. Sum in decimal before
            // converting to the same nine-place precision used by stockBalance.
            // Direct double-to-decimal conversion rounds to 15 digits, which
            // can turn an unsafe quantity into an apparently safe integer.
            quantity: {
              $cond: [
                {
                  $in: [
                    { $type: '$item_quantity' },
                    ['int', 'long', 'double', 'decimal', 'string'],
                  ],
                },
                {
                  $convert: {
                    input: { $toString: '$item_quantity' },
                    to: 'decimal',
                    onError: null,
                    onNull: null,
                  },
                },
                null,
              ],
            },
          },
        },
        { $sort: { date: 1, _id: 1 } },
        {
          $group: {
            _id: { $ifNull: [{ $toString: '$view_item_id' }, { name: '$item_name' }] },
            name: { $last: '$item_name' },
            refs: { $push: '$_id' },
            quantity: { $sum: '$quantity' },
            pending: { $max: { $in: ['$delivery_claim', { $literal: pending }] } },
            invalid: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $gte: ['$quantity', { $toDecimal: '0.000000001' }] },
                      { $lte: ['$quantity', Number.MAX_SAFE_INTEGER] },
                    ],
                  },
                  0,
                  1,
                ],
              },
            },
          },
        },
        ...productCheck,
        // An unfinished receipt still belongs to this outlet, even if the
        // product was reassigned mid-delivery. Keep only the warning count.
        { $match: { $or: [{ 'hidden.0': { $exists: false } }, { pending: true }] } },
        {
          $project: {
            name: 1,
            quantity: 1,
            pending: 1,
            invalid: 1,
            refs: { $slice: ['$refs', sourceLimit + 1] },
          },
        },
        // An unreadable movement invalidates that item's entire total.
        // Count problems before limiting the display to the top 50.
        {
          $facet: {
            rows: [
              {
                $match: { pending: false, invalid: 0, quantity: { $lte: Number.MAX_SAFE_INTEGER } },
              },
              { $sort: { quantity: -1, name: 1, _id: 1 } },
              { $limit: 51 },
            ],
            issues: [
              {
                $match: {
                  $or: [
                    { pending: true },
                    { invalid: { $gt: 0 } },
                    { quantity: { $gt: Number.MAX_SAFE_INTEGER } },
                  ],
                },
              },
              { $group: { _id: null, items: { $sum: 1 }, invalid: { $sum: '$invalid' } } },
            ],
          },
        },
      ],
      { maxTimeMS: 15000, allowDiskUse: true }
    )
    .toArray();
  return result;
}

// For large reports store the original time window and a digest rather than
// growing a chat document with every movement in the ledger.
function signature(result) {
  return require('node:crypto').createHash('sha256').update(JSON.stringify(result)).digest('hex');
}

// Check displayed movements in one batch for the history page. Old snapshots
// without source IDs cannot establish access to the goods they name.
async function savedAccess(req, preferences, chats) {
  if (
    !req.assistAccess.cloud ||
    !canRead(req) ||
    !platform.capabilityAllowed(preferences, 'insights', req.user)
  )
    return () => false;
  const ids = new Set(),
    reports = new Map(),
    windows = new Map();
  for (const chat of chats)
    for (const { role, payload } of chat.messages || []) {
      if (
        role !== 'assistant' ||
        payload?.intent !== 'stock_received' ||
        payload.scope?.branch_id !== String(req.tenantContext.branchId)
      )
        continue;
      const refs = payload.arrival_sources;
      if (
        refs?.signature &&
        Number.isSafeInteger(refs.end) &&
        (refs.start === null || Number.isSafeInteger(refs.start))
      ) {
        const key = JSON.stringify([refs.start, refs.end]);
        if (!windows.has(key)) windows.set(key, []);
        windows.get(key).push(payload);
        continue;
      }
      if (
        !Array.isArray(refs) ||
        refs.length > sourceLimit ||
        refs.length < (payload.presentation?.rows?.length || 0) ||
        refs.some((id) => typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))
      )
        continue;
      reports.set(payload, refs);
      for (const id of refs) ids.add(id);
    }
  const allowed = new Set();
  if (!ids.size && !windows.size) return (payload) => reports.has(payload);
  const visibility = await sources(req.db, req.tenantContext);
  for (const snapshots of windows.values()) {
    const { start, end } = snapshots[0].arrival_sources;
    const date = { $lte: new Date(end), ...(start !== null && { $gte: new Date(start) }) };
    const current = signature(await movements(req.db, visibility, date, new Date()));
    for (const payload of snapshots)
      if (current === payload.arrival_sources.signature) reports.set(payload, []);
  }
  if (ids.size) {
    const { incoming, productCheck } = visibility;
    const cursor = req.db
      .collection('stocklogs')
      .aggregate(
        [
          { $match: { ...incoming, _id: { $in: Array.from(ids, (id) => new ObjectId(id)) } } },
          { $group: { _id: { $toString: '$view_item_id' }, refs: { $push: '$_id' } } },
          ...productCheck,
          { $match: { 'hidden.0': { $exists: false } } },
        ],
        { maxTimeMS: 15000 }
      );
    for await (const row of cursor) for (const id of row.refs) allowed.add(String(id));
  }
  return (payload) => reports.has(payload) && reports.get(payload).every((id) => allowed.has(id));
}

async function answer(req, question, preferences) {
  if (!canRead(req) || !platform.capabilityAllowed(preferences, 'insights', req.user))
    throw Object.assign(new Error('Receiving read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const db = await BaseModel.getDb();
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  const range = reportWindow(
    question,
    receivedPeriod(question) || periodFrom(question),
    timezone,
    branch
  );
  const { copy, day } = require('./ai-assist-delivery-language').deliveryLabels(
    req.body?.question || question,
    preferences.response_language,
    req.body?.client,
    range,
    timezone
  );
  const now = new Date();
  const date = { $lte: new Date(Math.min(+now, +range.end_date)) };
  if (range.start_date) date.$gte = range.start_date;
  const result = await movements(db, await sources(db, req.tenantContext), date, now);
  const {
    rows,
    issues: [issue],
  } = result;
  const refs = rows.slice(0, 50).flatMap((row) => row.refs);
  const tableRows = rows
    .slice(0, 50)
    .map((row) => [row.name || copy.unnamed, Number(Number(row.quantity).toFixed(9))]);
  const warning = issue ? copy.warning(issue) : '';
  const note = [warning, rows.length > 50 ? copy.limit : ''].filter(Boolean).join(' ');
  const coverage = branch.stock_management === true ? '' : '\n' + copy.off;
  const summary =
    (rows.length || issue ? copy.received(day) : copy.empty(day)) +
    (warning ? ' ' + warning : '') +
    coverage;
  const answer = tableRows.length
    ? [summary, ...tableRows.map(([name, quantity]) => '• ' + name + ' × ' + quantity)].join('\n')
    : summary;
  return {
    intent: 'stock_received',
    arrival_sources:
      refs.length <= sourceLimit
        ? refs.map(String)
        : {
            start: date.$gte ? +date.$gte : null,
            end: +date.$lte,
            signature: signature(result),
          },
    mode: 'direct',
    period: range.period,
    scope: { branch_id: String(branchId) },
    answer: rows.length > 50 ? answer + '\n' + copy.limit : answer,
    ...(tableRows.length
      ? {
          summary,
          presentation: {
            version: 1,
            title: copy.title,
            columns: copy.columns,
            rows: tableRows,
            ...(note ? { note } : {}),
          },
        }
      : {}),
    link: '#/receivings',
  };
}

module.exports = { matches, canRead, answer, savedAccess };
