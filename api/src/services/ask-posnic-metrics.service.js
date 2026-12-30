'use strict';

// Operational counters only: no question, answer, user, document or error text.
// Best effort; billing authority remains the managed-credit ledger.
const crypto = require('crypto');
const BaseModel = require('../models/base.model');
const COLLECTION = 'ask_posnic_metrics';
const DAY = 86400000;
const indexed = new WeakMap();
const { AsyncLocalStorage } = require('node:async_hooks');
const exchange = new AsyncLocalStorage();
const scheduled = new AsyncLocalStorage();

// Keep simultaneous workers separate. A deterministic report has no model
// charge. A provider attempt without a settled price must never look free.
function scheduledRun(license) {
  const start = performance.now();
  const usage = { license: String(license), calls: 0, settled: 0, cost: 0 };
  let handoff;
  return {
    run: (work) => scheduled.run(usage, work),
    delivering() {
      handoff = performance.now();
    },
    snapshot() {
      const end = performance.now();
      const duration = Math.round(end - start);
      const prepare = Math.round((handoff ?? end) - start);
      const event = { duration_ms: duration, prepare_ms: prepare, model_calls: usage.calls };
      if (handoff != null) event.delivery_ms = duration - prepare;
      if (!usage.invalid && usage.settled === usage.calls && Number.isSafeInteger(usage.cost)) {
        event.cost_microminor = usage.cost;
        if (usage.currency) event.currency = usage.currency;
      }
      return event;
    },
  };
}

const domains = new Set([
  'Sales',
  'Inventory',
  'Products',
  'Customers',
  'Finance',
  'Purchasing',
  'Employees',
  'Promotions',
  'Unclassified',
  'OutsideChat',
]);
const FIELDS = {
  request: ['requests', 'answered', 'unanswered', 'rejected', 'failed', 'duration_ms'],
  provider: ['calls', 'succeeded', 'failed', 'duration_ms'],
  quality: ['helpful', 'not_helpful', 'actions_confirmed'],
  cost: ['calls', 'tokens_in', 'tokens_out', 'cost_microminor'],
};

// One bounded histogram per existing daily counter. Old rows without
// buckets are excluded from the sample size, never treated as zero latency.
const LIMITS_MS = [
  10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000,
  7500, 10000, 15000, 20000, 30000, 45000, 60000, 90000, 120000,
];
const buckets = [...LIMITS_MS, 'overflow'];

function latencySummary(rows, kind, domain) {
  if (domain !== undefined && !domains.has(domain)) throw new Error('Invalid latency domain');
  if (!['provider', 'request'].includes(kind)) throw new Error('Invalid latency dimension');
  const counts = buckets.map(() => 0);
  let total = 0;
  for (const row of rows) {
    if (row.kind !== kind) continue;
    // Never substitute a parent distribution for an unsampled domain.
    const source = domain === undefined ? row : row.by_domain?.[domain];
    if (!source) continue;
    const observations = source[kind === 'provider' ? 'calls' : 'requests'];
    if (!Number.isSafeInteger(observations) || observations < 0) continue;
    const samples = buckets.map((limit) => source.latency_ms?.[limit] ?? 0);
    total += observations;
    if (
      !samples.every((n) => Number.isSafeInteger(n) && n >= 0) ||
      samples.reduce((sum, n) => sum + n, 0) > observations
    )
      continue;
    samples.forEach((n, index) => {
      counts[index] += n;
    });
  }
  const sampled = counts.reduce((sum, n) => sum + n, 0);
  const upperMs = [50, 95, 99].map((q) => {
    if (!sampled) return null;
    let remaining = Math.ceil((sampled * q) / 100);
    return buckets[counts.findIndex((n) => (remaining -= n) <= 0)];
  });
  return { total, sampled, upperMs };
}

async function write(db, context, kind, values, dimensions = {}, at = new Date()) {
  const license = String(context?.licenseId || '');
  if (!license || !FIELDS[kind] || !Number.isFinite(at.getTime())) return;
  const counters = {};
  for (const key of FIELDS[kind]) {
    if (Number.isFinite(values[key]) && values[key] >= 0) counters[key] = values[key];
  }
  if (!Object.keys(counters).length) return;
  if (
    counters.duration_ms !== undefined &&
    ((kind === 'request' && counters.requests === 1) ||
      (kind === 'provider' && counters.calls === 1))
  ) {
    const limit = LIMITS_MS.find((ms) => counters.duration_ms <= ms) || 'overflow';
    counters['latency_ms.' + limit] = 1;
  }
  const currency =
    kind === 'cost' && /^[A-Z]{3}$/.test(dimensions.currency || '') ? dimensions.currency : '';
  if (kind === 'cost' && !currency) return;
  // Mirror the parent counters in the same atomic update. Legacy daily rows
  // can have totals larger than their classified subset.
  if (['cost', 'request', 'provider'].includes(kind) && domains.has(dimensions.domain)) {
    // Snapshot the validated increments, including the one duration bucket.
    for (const [key, value] of Object.entries(counters))
      counters['by_domain.' + dimensions.domain + '.' + key] = value;
  }
  const payer = kind === 'cost' ? (dimensions.payer === 'posnic' ? 'posnic' : 'shop') : '';
  if (!indexed.has(db))
    indexed.set(
      db,
      Promise.all([
        db.collection(COLLECTION).createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
        db.collection(COLLECTION).createIndex({ day: 1, kind: 1 }),
      ]).catch((error) => {
        indexed.delete(db);
        throw error;
      })
    );
  await indexed.get(db);
  const day = new Date(Math.floor(at.getTime() / DAY) * DAY);
  const id = crypto
    .createHash('sha256')
    .update(JSON.stringify([license, day.toISOString(), kind, currency, payer]))
    .digest('hex');
  const update = {
    $setOnInsert: {
      license,
      day,
      kind,
      currency,
      payer,
      expires_at: new Date(day.getTime() + 91 * DAY),
    },
    $min: { first_at: at },
    $max: { last_at: at },
    $inc: counters,
  };
  try {
    await db.collection(COLLECTION).updateOne({ _id: id }, update, { upsert: true });
  } catch (error) {
    // Concurrent first observations can race the unique _id insert.
    if (error.code !== 11000) throw error;
    await db.collection(COLLECTION).updateOne({ _id: id }, update);
  }
}

async function record(context, kind, values, dimensions) {
  if (!context?.licenseId) return;
  try {
    const at = new Date();
    if (kind === 'cost') {
      const job = scheduled.getStore();
      if (job) {
        if (
          job.license !== String(context.licenseId) ||
          !Number.isSafeInteger(values.calls) ||
          values.calls <= 0 ||
          !Number.isSafeInteger(values.cost_microminor) ||
          values.cost_microminor < 0 ||
          !/^[A-Z]{3}$/.test(dimensions?.currency || '') ||
          (job.currency && job.currency !== dimensions.currency)
        ) {
          job.invalid = true;
        } else {
          job.currency = dimensions.currency;
          job.cost += values.cost_microminor;
          job.settled += values.calls;
        }
      }
    }
    if (kind === 'cost' || kind === 'provider') {
      // Budget settlement runs independently. Only its best-effort telemetry
      // waits for the final POS response, including calls that finish late.
      const current = exchange.getStore();
      const domain =
        current && current.license === String(context.licenseId)
          ? await current.domain
          : 'OutsideChat';
      dimensions = { ...dimensions, domain };
    }
    await write(await BaseModel.getDb(), context, kind, values, dimensions, at);
  } catch {
    console.warn('[ask-posnic] operational counters unavailable');
  }
}

// The response has already finished. Let shutdown wait for its counters
// without adding database latency to the conversation.
const pendingRequests = new Set();
async function drainRequests() {
  await Promise.allSettled([...pendingRequests]);
}

function observe(req, res, next) {
  const start = performance.now();
  const context = {
    licenseId: req.tenantContext?.licenseId || req.user?.license || req.user?.license_id,
  };
  let resolve;
  const domain = new Promise((done) => {
    resolve = done;
  });
  const json = res.json;
  let settled = false;
  let outcome = 'failed';
  let category = 'Unclassified';
  // Preparing JSON does not mean the server finished writing it. A slow
  // provider may return after the client has already disconnected.
  function settle(result, group) {
    if (settled) return;
    settled = true;
    res.off?.('close', closed);
    res.off?.('finish', finished);
    resolve(group);
    const write = record(
      context,
      'request',
      {
        requests: 1,
        [result]: 1,
        duration_ms: Math.max(0, Math.round(performance.now() - start)),
      },
      { domain: group }
    );
    pendingRequests.add(write);
    const done = () => pendingRequests.delete(write);
    write.then(done, done);
  }
  function closed() {
    settle('failed', 'Unclassified');
  }
  function finished() {
    if (res.statusCode >= 500) return closed();
    if (res.statusCode >= 400) return settle('rejected', 'Unclassified');
    settle(outcome, category);
  }
  res.once?.('close', closed);
  res.once?.('finish', finished);
  res.json = function (body) {
    if (!settled) {
      outcome =
        body?.type !== 'success'
          ? 'failed'
          : body?.data?.verified === false
            ? 'unanswered'
            : 'answered';
      category = 'Unclassified';
      if (outcome === 'answered' && res.statusCode < 400) {
        try {
          const name = require('./ai-assist-capability-contract').reportDomain(body?.data?.intent);
          if (domains.has(name)) category = name;
        } catch {
          // Catalog availability must not prevent delivering a response.
        }
      }
    }
    return json.call(this, body);
  };
  return exchange.run({ license: String(context.licenseId), domain }, next);
}

async function providerCall(feature, context, run) {
  if (!require('./ai-assist-usage').isAssistFeature(feature)) return run();
  const job = scheduled.getStore();
  if (job) {
    if (job.license === String(context?.licenseId)) job.calls++;
    else job.invalid = true;
  }
  const start = performance.now();
  let succeeded = false;
  try {
    const result = await run();
    succeeded =
      Boolean(result) &&
      result.status !== false &&
      (typeof result.text !== 'string' || result.text.trim().length > 0);
    return result;
  } finally {
    void record(context, 'provider', {
      calls: 1,
      [succeeded ? 'succeeded' : 'failed']: 1,
      duration_ms: Math.max(0, Math.round(performance.now() - start)),
    });
  }
}

module.exports = {
  COLLECTION,
  FIELDS,
  write,
  record,
  observe,
  drainRequests,
  providerCall,
  latencySummary,
  scheduledRun,
};
