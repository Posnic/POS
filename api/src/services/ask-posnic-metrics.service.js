'use strict';

// Operational counters only: no question, answer, user, document or error text.
// Best effort; billing authority remains the managed-credit ledger.
const crypto = require('crypto');
const BaseModel = require('../models/base.model');
const COLLECTION = 'ask_posnic_metrics';
const DAY = 86400000;
const indexed = new WeakMap();
const FIELDS = {
  request: ['requests', 'answered', 'unanswered', 'rejected', 'failed', 'duration_ms'],
  provider: ['calls', 'succeeded', 'failed', 'duration_ms'],
  quality: ['helpful', 'not_helpful', 'actions_confirmed'],
  cost: ['calls', 'tokens_in', 'tokens_out', 'cost_microminor'],
};

// One bounded histogram per existing daily counter. Old rows without
// buckets are excluded from the sample size, never treated as zero latency.
const LIMITS_MS = [10,25,50,75,100,150,200,250,300,400,500,750,1000,1500,2000,
  2500,3000,4000,5000,7500,10000,15000,20000,30000,45000,60000,90000,120000];
const buckets = [...LIMITS_MS, 'overflow'];

function latencySummary(rows, kind) {
  if (!['provider','request'].includes(kind)) throw new Error('Invalid latency dimension');
  const counts = buckets.map(() => 0);
  let total = 0;
  for (const row of rows) {
    if (row.kind !== kind) continue;
    const observations = row[kind === 'provider' ? 'calls' : 'requests'];
    if (!Number.isSafeInteger(observations) || observations < 0) continue;
    const samples = buckets.map(limit => row.latency_ms?.[limit] ?? 0);
    total += observations;
    if (!samples.every(n => Number.isSafeInteger(n) && n >= 0) ||
        samples.reduce((sum,n) => sum+n,0) > observations) continue;
    samples.forEach((n,index) => { counts[index] += n; });
  }
  const sampled = counts.reduce((sum,n) => sum+n,0);
  const upperMs = [50,95,99].map(q => {
    if (!sampled) return null;
    let remaining = Math.ceil(sampled*q/100);
    return buckets[counts.findIndex(n => (remaining -= n) <= 0)];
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
  if (counters.duration_ms !== undefined &&
      ((kind === 'request' && counters.requests === 1) ||
       (kind === 'provider' && counters.calls === 1))) {
    const limit = LIMITS_MS.find(ms => counters.duration_ms <= ms) || 'overflow';
    counters['latency_ms.' + limit] = 1;
  }
  const currency =
    kind === 'cost' && /^[A-Z]{3}$/.test(dimensions.currency || '') ? dimensions.currency : '';
  if (kind === 'cost' && !currency) return;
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
    await write(await BaseModel.getDb(), context, kind, values, dimensions);
  } catch {
    console.warn('[ask-posnic] operational counters unavailable');
  }
}

function observe(req, res, next) {
  const start = performance.now();
  const context = {
    licenseId: req.tenantContext?.licenseId || req.user?.license || req.user?.license_id,
  };
  const json = res.json;
  let sent = false;
  res.json = function (body) {
    if (!sent) {
      sent = true;
      const outcome =
        res.statusCode >= 500
          ? 'failed'
          : res.statusCode >= 400
            ? 'rejected'
            : body?.type !== 'success'
              ? 'failed'
              : body?.data?.verified === false
                ? 'unanswered'
                : 'answered';
      void record(context, 'request', {
        requests: 1,
        [outcome]: 1,
        duration_ms: Math.max(0, Math.round(performance.now() - start)),
      });
    }
    return json.call(this, body);
  };
  next();
}

async function providerCall(feature, context, run) {
  if (!require('./ai-assist-usage').isAssistFeature(feature)) return run();
  const start = performance.now();
  let succeeded = false;
  try {
    const result = await run();
    succeeded = Boolean(result) && result.status !== false &&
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

module.exports = { COLLECTION, FIELDS, write, record, observe, providerCall, latencySummary };
