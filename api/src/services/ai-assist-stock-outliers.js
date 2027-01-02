'use strict';

const moment = require('moment-timezone');
const { ObjectId } = require('mongodb');
const upperFence = require('./ai-assist-outlier-limit');

const reasons = [
  'Inventory count',
  'Physical count',
  'Loss',
  'Stock loss',
  'Damage',
  'Stock found',
  'Stock adjustment',
  'Mobile inventory count',
  'Mobile inventory damage',
  'Mobile inventory loss',
];
const origins = [
  { adjustment_mode: { $in: ['set', 'add', 'subtract'] } },
  { process: new RegExp('^(?:' + reasons.join('|') + ')$', 'i') },
];

function comparisonTopic(text) {
  return (
    /\b(?:recounts?|stocktakes?|inventory|stock|physical counts?)\b/i.test(text) &&
    /\b(?:adjustments?|recounts?|corrections?|counts?|variances?|write[ -]?offs?)\b/i.test(text) &&
    /\b(?:usual|normal|typically|typical|outliers?|baseline|anomalies|larger than|more than normal)\b/i.test(
      text
    ) &&
    !/\b(?:post|record|create|apply|send|approve|delete|edit|employees?|prices?|sales|purchases?|suppliers?)\b/i.test(
      text
    )
  );
}

function parse(text) {
  // A breakdown is different from filtering for a named employee or SKU.
  text = text.replace(
    /\s+by (?:employees?|staff|operators?|reasons?)(?: and (?:employees?|staff|operators?|reasons?))?$/i,
    ''
  );
  if (
    !/\b(?:unusual|large|unexpected|abnormal|suspicious|irregular|outliers?|anomal(?:y|ies|ous)|excessive)\b/i.test(
      text
    ) ||
    !/\b(?:stock|inventory)\b/i.test(text) ||
    !/\b(?:adjustments?|changes?|corrections?|write[ -]?offs?|discrepancies|variances?)\b/i.test(
      text
    ) ||
    /\b(?:add|record|post|make|delete|edit|apply|reverse|approve|monitor|schedule|email|send|daily|weekly|employees?|suppliers?)\b/i.test(
      text
    )
  )
    return;
  const match = /\s+(?:for|of|on)\s+(?:sku\s+)?(.+)$/i.exec(text);
  return { direction: 'outliers', item: match?.[1]?.trim() || '' };
}

function milli(raw) {
  if (
    !['number', 'string'].includes(typeof raw) &&
    !['Decimal128', 'Long'].includes(raw?._bsontype)
  )
    return null;
  if (!/^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(String(raw).trim())) return null;
  const scaled = Number(raw) * 1000;
  const n = Math.round(scaled);
  return Number.isSafeInteger(n) && Math.abs(n - scaled) < 0.000001 ? n : null;
}
function measure(row) {
  const before = milli(row.opening_balance),
    after = milli(row.closing_balance);
  if (before == null || after == null || !Number.isSafeInteger(after - before)) return null;
  const delta = after - before;
  if (row.count != null && milli(row.count) !== delta) return null;
  return { before, after, delta };
}

function actorAccess(req) {
  return req.user?.access?.report?.read === true && require('./ai-assist-employees').canRead(req);
}
function actorId(row) {
  const id = String(row.changed_by_userid || '');
  return /^[a-f\d]{24}$/i.test(id) ? id.toLowerCase() : null;
}
async function directory(req, rows) {
  const ids = new Set(rows.map(actorId).filter(Boolean));
  if (!ids.size || !actorAccess(req)) return new Map();
  return employeeNames(req, ids);
}
async function employeeNames(req, ids) {
  const filter = require('./ai-assist-largest-bill').employeeFilter(req.tenantContext);
  const users = await req.db
    .collection('users')
    .find(
      {
        ...filter,
        _id: { $in: [...ids].map((id) => new ObjectId(id)) },
        deleted: { $ne: true },
        is_deleted: { $ne: true },
      },
      { projection: { username: 1 } }
    )
    .toArray();
  return new Map(
    users
      .filter((u) => typeof u.username === 'string' && u.username.trim())
      .map((u) => [String(u._id), u.username.trim()])
  );
}
function employeeRevision(names) {
  const entries = [...names].sort(([a], [b]) => a.localeCompare(b));
  return require('node:crypto').createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
async function visibleActors(req, { employee_ids: ids, employee_revision: revision }) {
  if (ids === undefined && revision === undefined) return true;
  if (
    !actorAccess(req) ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 500 ||
    !ids.every((id) => typeof id === 'string' && /^[a-f\d]{24}$/.test(id)) ||
    new Set(ids).size !== ids.length ||
    typeof revision !== 'string'
  )
    return false;
  const names = await employeeNames(req, ids);
  return names.size === ids.length && employeeRevision(names) === revision;
}
function reason(row) {
  return typeof row.process === 'string'
    ? row.process.trim().replace(/\s+/g, ' ').toLowerCase()
    : '';
}
async function read(req, result, filter, range, timezone, enabled) {
  const db = req.db;
  const wall = {
    ...filter,
    stocklog: { $ne: false },
    is_training: { $ne: true },
    training: { $ne: true },
    deleted: { $ne: true },
    $or: origins,
  };
  const projection = {
    view_item_id: 1,
    item_name: 1,
    process: 1,
    changed_by_userid: 1,
    opening_balance: 1,
    closing_balance: 1,
    count: 1,
    date: 1,
  };
  const logs = db.collection('stocklogs');
  const sorted = (query) =>
    logs.find(query, { projection }).sort({ date: -1, _id: -1 }).maxTimeMS(12000);
  const rows = await sorted(wall).limit(501).toArray();
  const coverage = enabled ? '' : ' Stock tracking or logging is off. Some changes may be missing.';
  const title =
    'Stock adjustment review · ' +
    range.label +
    (result.stock_item ? ' · ' + result.stock_item : '');
  const base = {
    ...result,
    source: 'Stock logs',
    scope: {
      ...result.scope,
      timezone,
      from: range.start_date?.toISOString() || null,
      to: range.end_date.toISOString(),
    },
  };
  if (!rows.length)
    return { ...base, answer: title + '. No recorded adjustments found.' + coverage };
  if (rows.length > 500)
    return {
      ...base,
      answer: 'More than 500 adjustments match. Choose a shorter period or a single SKU.',
    };
  const names = await directory(req, rows);
  const groups = new Map();
  // Index only groups present in the requested period. Never combine unit
  // quantities across products, even for the same employee or reason.
  function buckets(row, create = false) {
    const id = String(row.view_item_id);
    const keys = [id];
    if (reason(row)) keys.push(id + '/reason/' + reason(row));
    if (names.has(actorId(row))) keys.push(id + '/operator/' + actorId(row));
    if (create) for (const key of keys) if (!groups.has(key)) groups.set(key, []);
    return keys.map((key) => groups.get(key)).filter(Boolean);
  }
  const products = new Set();
  for (const row of rows) {
    const id = String(row.view_item_id);
    if (/^[a-f\d]{24}$/i.test(id)) {
      products.add(id);
      buckets(row, true);
    }
  }
  let rejected = 0;
  if (range.start_date && groups.size) {
    const history = {
      ...wall,
      view_item_id: { $in: Array.from(products).flatMap((id) => [id, new ObjectId(id)]) },
      date: {
        $gte: moment.tz(range.start_date, timezone).subtract(90, 'days').toDate(),
        $lt: range.start_date,
      },
    };
    let remaining = groups.size;
    for await (const record of sorted(history)) {
      const open = buckets(record).filter((samples) => samples.length < 30);
      if (!open.length) continue;
      const value = measure(record);
      if (!value) rejected++;
      else
        for (const samples of open) {
          samples.push(Math.abs(value.delta));
          if (samples.length === 30) remaining--;
        }
      if (!remaining) break;
    }
  }
  const items = rows
    .map((row) => {
      const name = String(row.item_name || 'Unnamed item');
      const time = moment.tz(row.date, timezone).format('YYYY-MM-DD HH:mm');
      const value = measure(row);
      const id = String(row.view_item_id);
      const samples = groups.get(id);
      const limit = upperFence(samples || []);
      const reasonLimit = upperFence(groups.get(id + '/reason/' + reason(row)) || []);
      const operatorLimit = upperFence(groups.get(id + '/operator/' + actorId(row)) || []);
      const limits = [limit, reasonLimit, operatorLimit];
      const sparse = limits.every((v) => v == null);
      const flags = [];
      if (value && samples) {
        if (value.before >= 0 && value.after < 0) flags.push('Below zero');
        if (value.before > 0 && value.after === 0) flags.push('Stock depleted');
        if (limit != null && Math.abs(value.delta) > limit) flags.push('Above usual range');
        if (reasonLimit != null && Math.abs(value.delta) > reasonLimit)
          flags.push('Above reason limit');
        if (operatorLimit != null && Math.abs(value.delta) > operatorLimit)
          flags.push('Above operator limit');
      }
      const status =
        !value || !samples
          ? 'Check records'
          : flags.length
            ? flags.join(' · ')
            : sparse
              ? 'Insufficient history'
              : 'Within range';
      return {
        rank: flags.length
          ? 0
          : status === 'Check records'
            ? 1
            : status === 'Insufficient history'
              ? 2
              : 3,
        cells: [
          name,
          time,
          String(row.process),
          value ? value.before / 1000 : '—',
          value ? value.after / 1000 : '—',
          value ? value.delta / 1000 : '—',
          limit == null ? '—' : limit / 1000,
          status,
          reasonLimit == null ? '—' : reasonLimit / 1000,
          ...(names.size
            ? [
                names.get(actorId(row)) || 'Unavailable',
                operatorLimit == null ? '—' : operatorLimit / 1000,
              ]
            : []),
        ],
      };
    })
    .sort((a, b) => a.rank - b.rank);
  const flagged = items.filter((x) => x.rank === 0).length;
  const gaps = items.filter((x) => x.rank === 1).length;
  const sparse = items.filter((x) => x.rank === 2).length;
  const stats = [
    ['Adjustments', items.length],
    ['Flagged', flagged],
    ['Check records', gaps],
    ['Insufficient history', sparse],
  ];
  const summary =
    items.length === 1
      ? flagged
        ? 'One stock adjustment flagged for review.'
        : 'One stock adjustment reviewed.'
      : flagged + ' of ' + items.length + ' stock adjustments flagged for review.';
  return {
    ...base,
    ...(names.size
      ? { employee_ids: [...names.keys()], employee_revision: employeeRevision(names) }
      : {}),
    answer:
      summary +
      (gaps + sparse ? ' ' + (gaps + sparse) + ' could not be classified.' : '') +
      coverage,
    presentation: {
      version: 1,
      title,
      layout: 'visitHistory',
      paginate: true,
      stats,
      columns: [
        'Item',
        'Outlet time',
        'Reason',
        'Before',
        'After',
        'Change',
        'Item limit',
        'Result',
        'Reason limit',
        ...(names.size ? ['Changed by', 'Operator limit'] : []),
      ],
      rows: items.map((x) => x.cells),
      ...(coverage ? { warning: coverage.trim() } : {}),
      note:
        'Flags depletion, crossing below zero or an absolute change above the upper quartile plus 1.5 times the interquartile range. Each limit uses the latest 8-30 valid changes in the previous 90 days for this item, separately across all reasons, the same reason' +
        (names.size ? ' and the same operator' : '') +
        '. A dash means no reliable limit. Flags are prompts for review. ' +
        rejected +
        (rejected === 1
          ? ' historical row failed validation.'
          : ' historical rows failed validation.') +
        ' Older custom reasons without adjustment tags may be missing.',
    },
  };
}
module.exports = { parse, read, comparisonTopic, actorAccess, visibleActors };
