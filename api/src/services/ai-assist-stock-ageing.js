'use strict';

const moment = require('moment-timezone');
const { decimal, format } = require('./ai-assist-stock-value');
const { activeCatalog } = require('./ask-posnic-catalog');
const { policy } = require('../utils/currency');
const { branchTimezone } = require('../utils/date-preference');
const { allowed } = require('./ai-assist-operator');
const demoData = require('./demo-data');

const intent = 'stock_ageing';
const defaultBands = [
  '0-30 days',
  '31-60 days',
  '61-90 days',
  '91-180 days',
  '181+ days',
  'Unknown age',
];
// Whole days are measured on the outlet calendar. Keep equality explicit.
const threshold = /\b(older than|more than|over|at least)\s+([1-9]\d{0,3})\s+days?\b(?:\s+old\b)?/i;
function cutoff(question) {
  const match = threshold.exec(question);
  if (!match) return null;
  const days = Number(match[2]);
  const inclusive = /^at least$/i.test(match[1]);
  const label = days + (days === 1 ? ' day' : ' days');
  return {
    through: inclusive ? days - 1 : days,
    bands: [
      (inclusive ? 'Under ' : 'Up to ') + label,
      (inclusive ? 'At least ' : 'Over ') + label,
      'Unknown age',
    ],
  };
}
function change(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/^(?:what about|how about|and|show(?: me)?|instead)\s+/i, '');
  if (/^all age (?:bands|buckets)$/i.test(text)) return { all: true };
  if (threshold.exec(text)?.[0] !== text) return null;
  return cutoff(text);
}
function matches(question) {
  return (
    /\b(?:stock|inventory)\b/i.test(question) &&
    (/\b(?:ageing|aging|age (?:bands?|buckets?|breakdown|profile|distribution)|by age|how old|older than|days? old)\b/i.test(
      question
    ) ||
      (threshold.test(question) && /\b(?:worth|tied up|value|cost)\b/i.test(question))) &&
    !/\b(?:adjust|create|delete|change|discount|move|send|schedule|enable|configure|what is (?:stock|inventory) ag[e]?ing|how to)\b/i.test(
      question
    )
  );
}
const scopeWords = new Set([
  'please',
  'show',
  'me',
  'our',
  'my',
  'the',
  'current',
  'what',
  'is',
  'how',
  'much',
  'money',
  'cash',
  'capital',
  'tied',
  'up',
  'in',
  'at',
  'cost',
  'of',
  'stock',
  'inventory',
  'value',
  'worth',
  'ageing',
  'aging',
  'that',
  'which',
  'has',
  'been',
  'sitting',
  'for',
  'on',
  'hand',
  'today',
  'this',
  'outlet',
  'right',
  'now',
  'fifo',
  'estimate',
]);
function supported(q) {
  if (threshold.test(q)) {
    // A time span alone could be a request for historical values.
    if (!/\b(?:older than|days? old|ageing|aging|sitting)\b/i.test(q)) return false;
    const rest = q
      .replace(threshold, ' ')
      .trim()
      .replace(/[?.!]+$/, '')
      .trim();
    return (
      /\b(?:stock|inventory)\b/i.test(rest) &&
      rest
        .toLowerCase()
        .split(/\s+/)
        .every((word) => scopeWords.has(word))
    );
  }
  if (/\b(?:days? old|older than)\b/i.test(q)) return false;
  return !/\d|\b(?:as of|yesterday|last|previous|month|year|week|since|before|after|between|only|over|under|above|below|older|younger|supplier|brand|category|categories|warehouse|branches|outlets|stores|retail|selling|sku|except|excluding|lifo|compare|expiry|expiring|expired|for (?!this outlet|today|my shop))\b/i.test(
    q
  );
}
function canRead(req, preferences) {
  return (
    !!req.assistAccess?.cloud &&
    allowed(req.user, 'item', 'read') &&
    require('./ai-assist-stock-movements').canRead(req) &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user) &&
    require('./ask-posnic-platform.service').capabilityAllowed(preferences, 'insights', req.user)
  );
}
function quantity(raw) {
  const v = decimal(raw, 3);
  return v && v.units >= 0n ? (v.units * 1000n) / v.divisor : null;
}
// Under FIFO the remaining balance consists of the newest increases. A return,
// transfer or opening balance cannot establish the original acquisition date.
function layers(onHand, logs, now, bands, limit) {
  const units = bands.map(() => 0n);
  let remaining = onHand,
    expected = onHand;
  for (const log of logs) {
    const open = quantity(log.opening_balance),
      close = quantity(log.closing_balance);
    if (
      open === null ||
      close !== expected ||
      !(log.date instanceof Date) ||
      !Number.isFinite(+log.date) ||
      log.date > now.toDate()
    )
      return null;
    // A supplier reversal may remove a specific receipt, not the oldest units.
    // Stop assigning dates beyond it unless all remaining layers are already known.
    if (
      ['Void Purchase', 'Delete Receiving', 'Edit Receiving', 'Return Receiving'].includes(
        log.process
      )
    )
      break;
    expected = open;
    if (close <= open) continue;
    const taken = remaining < close - open ? remaining : close - open;
    if (['Add Receiving', 'Receive Purchase'].includes(log.process) && log.stocklog !== false) {
      if (log.item_quantity != null && quantity(log.item_quantity) !== close - open) return null;
      const age = now
        .clone()
        .startOf('day')
        .diff(moment.tz(log.date, now.tz()).startOf('day'), 'days');
      const index = limit
        ? Number(age > limit.through)
        : age <= 30
          ? 0
          : age <= 60
            ? 1
            : age <= 90
              ? 2
              : age <= 180
                ? 3
                : 4;
      units[index] += taken;
    } else units[bands.length - 1] += taken;
    remaining -= taken;
    if (!remaining) break;
  }
  units[bands.length - 1] += remaining;
  return units;
}
// Round the SKU extension once, then distribute residual minor units by largest remainder.
function allocate(units, cost, digits) {
  const divisor = 1000n * cost.divisor;
  const raw = units.map((n) => n * cost.units * 10n ** BigInt(digits));
  const totals = raw.map((n) => n / divisor);
  const sum = (a) => a.reduce((s, v) => s + v, 0n);
  const extra = (sum(raw) + divisor / 2n) / divisor - sum(totals);
  const order = raw
    .map((v, i) => ({ i, remainder: v % divisor }))
    .sort((a, b) => Number(b.remainder - a.remainder));
  for (let i = 0; i < Number(extra); i++) totals[order[i].i]++;
  return totals;
}
async function answer(req, question, preferences, refinement) {
  if (!canRead(req, preferences))
    throw Object.assign(
      new Error('Stock logs, item read, financial access and insights are required.'),
      { statusCode: 403 }
    );
  if (!refinement && !supported(question))
    return {
      intent: 'clarification',
      answer:
        'I can estimate the age of current stock at catalog cost for this outlet. Show all age bands?',
      suggestions: ['Show inventory ageing'],
    };
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  if (!moment.tz.zone(timezone))
    return { intent, answer: 'Set a valid outlet time zone before estimating stock age.' };
  const now = moment.tz(timezone);
  const base = {
    intent,
    mode: 'direct',
    link: '#/stocklogs',
    scope: {
      branch_id: String(branchId),
      outlet: branch.branch_name,
      timezone,
      asOf: now.toISOString(),
    },
  };
  if (branch.stock_management !== true || branch.stock_management_log === false)
    return {
      ...base,
      answer: 'Stock logging is off. An ageing estimate needs a stock movement history.',
    };
  const { currencyCode: currency, currencyDigits: digits } = policy(branch);
  if (!currency) return { ...base, answer: 'Set the outlet currency before valuing stock by age.' };
  const ids = [branchId, String(branchId)];
  const filter = {
    license: licenseId,
    ...activeCatalog(),
    ...(await demoData.filter({ branchId, licenseId })),
    track_inventory: { $in: [true, 'true'] },
    $or: [
      { 'branch_access.branch_id': { $in: ids } },
      { 'branch_access.0': { $exists: false }, branch_id: { $in: ids } },
    ],
  };
  const projection = {
    available_quantity: 1,
    company_price: 1,
    cost_price: 1,
    purchase_price: 1,
    branch_access: 1,
  };
  const items = await req.db
    .collection('items')
    .find(filter, { projection })
    .limit(5001)
    .maxTimeMS(15000)
    .toArray();
  const limit = () => ({
    ...base,
    answer:
      'This outlet exceeds the ageing review limit of 5,000 products or 50,000 movements. No partial total was calculated.',
  });
  if (items.length > 5000) return limit();
  const ageLimit = refinement?.all ? null : refinement || cutoff(question);
  const bands = ageLimit ? ageLimit.bands : defaultBands;
  const older = ageLimit ? 1 : 4;
  const olderLabel = ageLimit ? bands[older] : 'Over 180 days';
  const values = bands.map(() => 0n),
    counts = bands.map(() => 0);
  let excluded = 0,
    broken = 0,
    included = 0,
    remaining = 50000;
  // Only products with an attributable positive balance and a usable cost
  // need FIFO layers. Keep the catalog cap independent of the movement cap.
  const eligible = [];
  for (const item of items) {
    const q = quantity(item.available_quantity);
    if (q === 0n) continue;
    const cost = decimal(
      [item.company_price, item.cost_price, item.purchase_price].find(
        (v) => v != null && String(v).trim()
      ),
      10
    );
    if (
      q === null ||
      !cost ||
      cost.units < 0n ||
      new Set((item.branch_access || []).map((v) => String(v.branch_id))).size > 1
    ) {
      excluded++;
      continue;
    }
    eligible.push({ _id: item._id, q, cost });
  }
  for (let i = 0; i < eligible.length; i += 200) {
    const batch = eligible.slice(i, i + 200);
    const byId = new Map();
    const cursor = req.db
      .collection('stocklogs')
      .find(
        {
          license: licenseId,
          branch_id: branchId,
          is_deleted: { $ne: true },
          view_item_id: { $in: batch.flatMap((p) => [p._id, String(p._id)]) },
        },
        {
          projection: {
            view_item_id: 1,
            opening_balance: 1,
            closing_balance: 1,
            date: 1,
            process: 1,
            stocklog: 1,
            item_quantity: 1,
          },
        }
      )
      .sort({ date: -1, _id: -1 })
      .limit(remaining + 1)
      .maxTimeMS(15000);
    for await (const log of cursor) {
      if (--remaining < 0) return limit();
      const key = String(log.view_item_id);
      if (!byId.has(key)) byId.set(key, []);
      byId.get(key).push(log);
    }
    for (const { _id, q, cost } of batch) {
      let units = layers(q, byId.get(String(_id)) || [], now, bands, ageLimit);
      if (!units) {
        broken++;
        units = bands.map(() => 0n);
        units[bands.length - 1] = q;
      }
      const shares = allocate(units, cost, digits);
      units.forEach((n, j) => {
        if (n) counts[j]++;
        values[j] += shares[j];
      });
      included++;
    }
  }
  if (!included)
    return {
      ...base,
      answer: excluded
        ? 'No reliable cost total. Check quantities, shared balances and costs for ' +
          excluded +
          ' products.'
        : 'No tracked products have stock on hand.',
    };
  const total = values.reduce((sum, v) => sum + v, 0n);
  const amount = (v) => Number(format(v, digits));
  if (
    total > BigInt(Number.MAX_SAFE_INTEGER) ||
    [...values, total].some((v) => amount(v).toFixed(digits) !== format(v, digits))
  )
    return {
      ...base,
      answer: 'Stock value exceeds the supported display precision. No estimate is shown.',
    };
  const money = (v) => currency + ' ' + format(v, digits);
  const warning = [
    excluded
      ? excluded +
        (excluded === 1 ? ' product excluded' : ' products excluded') +
        ' (shared stock, quantity or cost).'
      : '',
    broken
      ? broken +
        (broken === 1 ? ' product has' : ' products have') +
        ' inconsistent logs. Age unknown.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    ...base,
    answer:
      'Estimated stock age on ' +
      now.format('D MMM YYYY') +
      ' at current cost. ' +
      money(values[older]) +
      ' is ' +
      olderLabel.toLowerCase() +
      ' old. ' +
      money(values.at(-1)) +
      ' has no reliable age.',
    presentation: {
      version: 1,
      title: 'Inventory ageing · FIFO estimate',
      currency,
      currencyDigits: digits,
      currencyColumn: 1,
      columns: ['Age', 'Cost (' + currency + ')', 'Products'],
      rows: bands.map((band, i) => [band, amount(values[i]), counts[i]]),
      chartColumn: total ? 1 : null,
      distribution: true,
      warning,
      stats: [
        ['Included value', money(total)],
        ['Products', included],
        [olderLabel, money(values[older])],
        ['Unknown age', money(values.at(-1))],
      ],
      note: 'Oldest units leave first. Unverified dates stay unknown. Products may span bands.',
    },
  };
}
module.exports = { intent, matches, supported, canRead, answer, change };
