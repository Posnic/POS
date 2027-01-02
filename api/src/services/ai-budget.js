'use strict';
/*
 * What this shop has spent on AI this month, and whether it may spend more.
 *
 * Sits beside ai.service.js, which enforces it. That file is the one place a
 * model call goes through, so a cap checked there is a cap every feature has
 * without any of them remembering to ask.
 *
 * WHOSE MONEY THIS IS.
 *
 * Own-key usage is paid by the shopkeeper directly. Managed packs use these
 * same price helpers with a separate atomic allowance ledger. A loop that calls a model in a retry
 * bills more in a day than the shop pays for the software in a year, and the
 * invoice arrives on their card with our name on the software that spent it.
 *
 * That makes two things non-negotiable. The cap is checked BEFORE the call,
 * because a cap checked afterwards is a report. And the meter is visible,
 * because somebody spending their own money is entitled to watch it.
 *
 * The figures here are OURS, not the provider's. They are computed from the
 * token counts each call reports, at published list prices, so they will not
 * match the invoice to the paisa - promotional rates, batch discounts and
 * cache reads all move it. They are close enough to answer "is this costing
 * me anything" and to stop a runaway, which is what they are for. The
 * provider's own dashboard is the authority on the bill, and the settings
 * screen should say so.
 *
 * A LIVE VOICE LINE is the one call that reports no token count: the audio
 * goes phone to provider and never passes here. So a second of open line is
 * priced below, and voice-meter.js turns the page's "still talking" ticks
 * into seconds, and the seconds into this meter and this cap. Without that,
 * the monthly limit covered every question typed and not a minute spoken,
 * which is the dearest thing the shop can switch on.
 */

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { parseCurrencyLabel } = require('../utils/currency-label');
const BEDROCK_PRICE = require('../../infra/ask-posnic-bedrock-pricing.json');
const EMBEDDING_PRICE = require('../../infra/ask-posnic-embedding-pricing.json');

/*
 * List prices per million tokens, in US dollars. Native Claude rates checked
 * 2026-12-20 at https://platform.claude.com/docs/en/build-with-claude/prompt-caching
 *
 * Out of date the moment a provider changes them, which is why nothing
 * depends on them being right: they drive a meter and a cap, not a charge.
 * Unknown text models use a fixed estimate, which may understate actual
 * provider charges. The realtime
 * entries are AUDIO token prices; an unlisted realtime model is priced as
 * gpt-realtime, the dearest of them.
 */
const PRICES = {
  'claude-haiku-4-5-20251001': { in: 1, out: 5 },
  'claude-haiku-4-5': { in: 1, out: 5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-sonnet-5': { in: 2, out: 10 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-fable-5-2': { in: 8, out: 40 },
  'claude-mythos-5-2': { in: 8, out: 40 },
  'claude-fable-5-1': { in: 10, out: 50 },
  'claude-mythos-5-1': { in: 10, out: 50 },
  'claude-opus-5': { in: 5, out: 25 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'text-embedding-3-small': { in: 0.02, out: 0 },
  'gpt-4o': { in: 2.5, out: 10 },
  'gpt-realtime': { in: 32, out: 64 },
  'gpt-realtime-mini': { in: 10, out: 20 },
  'gpt-4o-realtime-preview': { in: 40, out: 80 },
  'gpt-4o-mini-realtime-preview': { in: 10, out: 20 },
};
const FALLBACK_PRICE = { in: 5, out: 25 };
const REALTIME_FALLBACK_MODEL = 'gpt-realtime';

function priceFor(model, provider, inputTokens = 0) {
  if (model === 'claude-haiku-5-5' && inputTokens > 100000) return { in: 0.5, out: 2.5 };
  // Native generateContent, standard text/image input, USD per million.
  // https://ai.google.dev/gemini-api/docs/pricing (checked 2026-12-18).
  if (provider === 'google') {
    if (model === 'gemini-3.1-flash-lite') return { in: 0.25, out: 1.5 };
    if (model === 'gemini-2.5-flash-lite') return { in: 0.1, out: 0.4 };
    return FALLBACK_PRICE;
  }
  const name = String(model || '');
  if (
    name === BEDROCK_PRICE.model &&
    (process.env.AWS_REGION || 'ap-south-1') === BEDROCK_PRICE.region
  )
    return { in: BEDROCK_PRICE.in, out: BEDROCK_PRICE.out };
  if (
    name === EMBEDDING_PRICE.model &&
    (process.env.AWS_REGION || 'ap-south-1') === EMBEDDING_PRICE.region
  )
    return { in: EMBEDDING_PRICE.in, out: EMBEDDING_PRICE.out };
  if (Object.hasOwn(PRICES, name)) return PRICES[name];
  if (/realtime/i.test(name)) return PRICES[REALTIME_FALLBACK_MODEL];
  return FALLBACK_PRICE;
}

/*
 * A SECOND OF OPEN LINE, in audio tokens.
 *
 * The phone streams its microphone for the whole call, silence included,
 * which the provider publishes as roughly six hundred input tokens a minute:
 * ten a second. The assistant speaks for under half of a conversation, at
 * about twenty output tokens a second while it talks, so eight a second over
 * the whole line. Rounded up, so a quiet line is over-counted rather than a
 * busy one under-counted: this is a brake, and a brake that grips early is
 * the right way round.
 */
const AUDIO_TOKENS_PER_SECOND = { in: 10, out: 8 };

/*
 * THE SHOP'S OWN CURRENCY.
 *
 * Providers bill in dollars and a shopkeeper reads the till in rupees, or
 * dirhams, or ringgit. The meter and the cap are kept in that currency, in
 * minor units, converted at one rounded rate per currency. Approximate on
 * purpose, and said so on the screen: these are list prices at a rounded
 * rate, driving a meter and a brake, not a charge. Dollars per unit of the
 * shop's currency is the wrong way round to read this table; it is units of
 * the shop's currency per US dollar, September 2026, rounded.
 *
 * A branch stores its currency as the label the signup dropdown showed,
 * "India Rupee / INR or ₹"; utils/currency-label takes the code out of it.
 * A label with no code we know keeps the rupee, which is what every meter
 * before this one assumed, rather than guessing a rate.
 */
const USD_RATES = {
  INR: 88,
  USD: 1,
  EUR: 0.92,
  GBP: 0.78,
  AED: 3.67,
  SAR: 3.75,
  QAR: 3.64,
  OMR: 0.385,
  KWD: 0.31,
  BHD: 0.376,
  JOD: 0.71,
  EGP: 49,
  TRY: 40,
  SGD: 1.34,
  MYR: 4.5,
  IDR: 16000,
  THB: 34,
  VND: 25500,
  PHP: 57,
  LKR: 300,
  NPR: 141,
  BTN: 88,
  BDT: 120,
  PKR: 280,
  MVR: 15.4,
  MMK: 2100,
  JPY: 148,
  CNY: 7.2,
  HKD: 7.8,
  KRW: 1380,
  TWD: 32,
  AUD: 1.5,
  NZD: 1.65,
  CAD: 1.37,
  MXN: 18.5,
  BRL: 5.5,
  ARS: 1300,
  CLP: 950,
  COP: 4100,
  PEN: 3.7,
  ZAR: 18,
  KES: 129,
  NGN: 1550,
  GHS: 15,
  TZS: 2600,
  UGX: 3700,
  ETB: 130,
  MUR: 46,
  MAD: 9.8,
  CHF: 0.86,
  SEK: 10.5,
  NOK: 10.7,
  DKK: 6.9,
  PLN: 3.9,
  CZK: 23,
  HUF: 370,
  RON: 4.6,
  RUB: 85,
  ILS: 3.7,
};
const DEFAULT_CURRENCY = { code: 'INR', symbol: '₹', rate: USD_RATES.INR, known: false };

/* The shop thinks in its own currency and the providers bill in dollars.
   Kept as the one number older callers and tests read; the table above is
   the same thing for every currency a shop can be in. */
const USD_TO_INR = USD_RATES.INR;

/* Named so the sync classification finds them: api/src/sync/collections.json
   says both stay local, and why. */
const usageCollection = 'ai_usage';
const COLLECTION = usageCollection;

/** YYYY-MM in UTC. Month boundaries do not need to be the shop's timezone:
    this is a spending window, not a business day. */
const monthKey = (at = new Date()) =>
  `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;

// https://platform.claude.com/docs/en/build-with-claude/prompt-caching
// Calculate input-price equivalents in fortieths before applying currency.
function pricedInput(model, tokensIn, cacheUsage) {
  if (!cacheUsage) return tokensIn;
  const { read, short, long } = cacheUsage;
  const base = tokensIn - read - short - long;
  const hit = /^claude-(?:fable|mythos)-5-[12](?:-|$)/.test(model)
    ? 1
    : /^claude-(?:opus|sonnet)-5-5(?:-|$)/.test(model)
      ? 2
      : 4;
  const units = base * 40 + read * hit + short * 50 + long * 80;
  if (![read, short, long, base, units].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error('Inconsistent cache usage.');
  return units / 40;
}

/**
 * What one call cost, in minor units of the shop's currency (paise, fils,
 * cents), so nothing is stored as a float.
 *
 * @param {{model: string, tokensIn: number, tokensOut: number, rate?: number}} call
 *   `rate` is units of the shop's currency per US dollar; absent means rupees.
 */
function costMinor({ model, provider, tokensIn, tokensOut, rate, cacheUsage }) {
  const price = priceFor(model, provider, tokensIn);
  tokensIn = pricedInput(model, tokensIn, cacheUsage);
  const usd = ((Number(tokensIn) || 0) * price.in + (Number(tokensOut) || 0) * price.out) / 1e6;
  const perDollar = Number(rate) > 0 ? Number(rate) : USD_TO_INR;
  return Math.round(usd * perDollar * 100);
}

// Prices and exchange rates are decimal configuration values. Applying ceil
// to binary products can charge an extra unit even for an exact integer.
function decimalFraction(value) {
  if (!Number.isFinite(value)) throw new Error('Invalid usage amount.');
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - Number(exponent);
  return [
    BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -scale)),
    10n ** BigInt(Math.max(0, scale)),
  ];
}

// Managed allowances retain sub-cent usage between calls. Rounding each small
// RAG answer to whole cents would make an unlimited number of calls appear free.
function costMicrominor({ model, provider, tokensIn, tokensOut, rate, unitPrice, cacheUsage }) {
  const price = unitPrice || priceFor(model, provider, tokensIn);
  tokensIn = pricedInput(model, tokensIn, cacheUsage);
  if (![price.in, price.out].every((value) => Number.isFinite(value) && value >= 0))
    throw new Error('Invalid model unit price.');
  const perDollar = Number(rate) > 0 ? Number(rate) : USD_TO_INR;
  const [input, inputScale] = decimalFraction(Math.max(0, Number(tokensIn) || 0));
  const [output, outputScale] = decimalFraction(Math.max(0, Number(tokensOut) || 0));
  const [buy, buyScale] = decimalFraction(price.in);
  const [sell, sellScale] = decimalFraction(price.out);
  const [fx, fxScale] = decimalFraction(perDollar);
  const numerator =
    (input * buy * outputScale * sellScale + output * sell * inputScale * buyScale) * fx * 100n;
  const denominator = inputScale * outputScale * buyScale * sellScale * fxScale;
  const units = Number((numerator + denominator - 1n) / denominator);
  if (!Number.isSafeInteger(units)) throw new Error('Usage exceeds accounting precision.');
  return units;
}

/** The audio tokens a stretch of open line is priced as. Rounded up. */
function voiceTokens(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  return {
    tokensIn: Math.ceil(s * AUDIO_TOKENS_PER_SECOND.in),
    tokensOut: Math.ceil(s * AUDIO_TOKENS_PER_SECOND.out),
  };
}

/** What a minute of live voice costs, in minor units, for the screen to say
    beside the switch. A model that cannot hold a line is priced as the one
    that would. */
function voiceMinuteMinor(model, rate) {
  const name = /realtime/i.test(String(model || '')) ? String(model) : REALTIME_FALLBACK_MODEL;
  return costMinor({ model: name, ...voiceTokens(60), rate });
}

/*
 * The shop's currency, from its branch record, remembered for ten minutes so
 * a call metered every half minute does not read the branch every time.
 */
const CURRENCY_TTL_MS = 10 * 60 * 1000;
const currencyCache = new Map();

/**
 * @returns {Promise<{code: string, symbol: string, rate: number, known: boolean}>}
 *   Routine metering retains the legacy rupee fallback. A fresh budget
 *   lookup must report a failed read without caching a guessed rate.
 */
async function currencyOf(context, { fresh = false } = {}) {
  const branchId = String((context && context.branchId) || '');
  const cacheKey = JSON.stringify([
    String(context?.licenseId || BaseModel.license || ''),
    branchId,
  ]);
  const hit = currencyCache.get(cacheKey);
  // Cap decisions and spend screens must see edits from another process.
  if (!fresh && hit && Date.now() - hit.at < CURRENCY_TTL_MS) return hit.value;
  let value = DEFAULT_CURRENCY;
  try {
    if (branchId) {
      const db = await BaseModel.getDb();
      const filter = ObjectId.isValid(branchId)
        ? { _id: new ObjectId(branchId) }
        : { _id: branchId };
      const doc = await db.collection('branches').findOne(filter, {
        projection: { currencyCode: 1, currency_code: 1, currency_text: 1, currency: 1 },
      });
      // Prefer the recorded ISO code. A stale display label must not
      // change the exchange rate or supply another currency's symbol.
      const labels = [doc?.currency_text, doc?.currency].map((label) =>
        parseCurrencyLabel(label || '')
      );
      const code = [
        doc?.currencyCode,
        doc?.currency_code,
        ...labels.map((label) => label.code),
      ].find((candidate) => typeof candidate === 'string' && /^[A-Z]{3}$/.test(candidate));
      if (code && Object.hasOwn(USD_RATES, code)) {
        const label = labels.find((entry) => entry.code === code && entry.symbol !== code);
        value = { code, symbol: label?.symbol || code, rate: USD_RATES[code], known: true };
      }
    }
  } catch (error) {
    if (fresh) throw new Error('Outlet currency unavailable', { cause: error });
    console.error('[ai] could not read the shop currency, counting in rupees:', error.message);
  }
  currencyCache.set(cacheKey, { at: Date.now(), value });
  return value;
}

function scope(context) {
  return {
    license: context?.licenseId || BaseModel.license,
    branch_id: String((context && context.branchId) || ''),
    month: monthKey(),
  };
}

/**
 * What has been spent this month, in minor units, and on what.
 *
 * @returns {Promise<{total: number, byFeature: object, details: object}>}
 *   `byFeature` is the cost per feature; `details` adds the calls and the
 *   seconds of line behind it, for a screen that shows more than a number.
 */
async function spentThisMonth(context, window = scope(context), currency) {
  const db = await BaseModel.getDb();
  const license = String(window.license || '');
  const filter = /^[a-f0-9]{24}$/i.test(license)
    ? { ...window, license: { $in: [license, new ObjectId(license)] } }
    : window;
  const rows = await db.collection(usageCollection).find(filter).toArray();
  const byFeature = {};
  const details = {};
  let total = 0,
    managedCalls = 0,
    legacyCalls = 0;
  for (const row of rows) {
    // Old rows only identify the most recent payer. Deduct exclusively
    // the managed portion recorded atomically alongside the gross counter.
    const gross = Number(row.cost_minor ?? 0) * 1e6 + Number(row.cost_microminor_adjustment ?? 0);
    const sponsored = row.managed_cost_microminor ?? 0;
    const calls = Number(row.calls ?? 0);
    const tracked = row.attributed_calls ?? 0;
    const managed = row.managed_calls ?? 0;
    const seconds = Number(row.seconds ?? 0);
    const managedSeconds = row.managed_seconds ?? 0;
    if (
      ![gross, sponsored, calls, tracked, managed].every(
        (n) => Number.isSafeInteger(n) && n >= 0
      ) ||
      sponsored > gross ||
      managed > tracked ||
      tracked > calls ||
      !Number.isFinite(seconds) ||
      !Number.isFinite(managedSeconds) ||
      managedSeconds < 0 ||
      managedSeconds > seconds
    )
      throw new Error('Invalid AI usage counters');
    managedCalls += managed;
    legacyCalls += calls - tracked;
    if (calls === managed && seconds === managedSeconds && gross === sponsored) continue;
    if (gross !== sponsored && row.currency) {
      currency ||= await currencyOf(context);
      if (row.currency !== currency.code)
        throw new Error('Invalid AI usage currency for this month');
    }
    const minor = (gross - sponsored) / 1e6;
    total += minor;
    byFeature[row.feature] = (byFeature[row.feature] || 0) + minor;
    const d = details[row.feature] || { minor: 0, calls: 0, seconds: 0, model: '' };
    d.minor += minor;
    d.calls += calls - managed;
    d.seconds += seconds - managedSeconds;
    d.model = row.last_model || d.model;
    details[row.feature] = d;
  }
  return { total, byFeature, details, managedCalls, legacyCalls };
}

/**
 * May this shop make another call?
 *
 * Checked before every call. A shop that has not set a cap is not capped:
 * that is its own decision about its own money, and refusing to work until
 * somebody names a number would be us deciding how they spend.
 *
 * @param {number|null} cap  monthly limit in whole currency units, or null
 */
async function withinCap(context, cap, estimate) {
  if (!cap) return { ok: true, spent: null, cap: null };
  const window = scope(context);
  await require('./voice-meter').recoverSilent(context);
  const capMinor = Math.round(Number(cap) * 100);
  const currency = await currencyOf(context, { fresh: true });
  const amount = estimate ? costMicrominor({ ...estimate, rate: currency.rate }) : 0;
  if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(capMinor * 1e6))
    throw new Error('Invalid AI budget');
  const db = await BaseModel.getDb();
  const guards = db.collection('ai_usage_holds');
  const _id = JSON.stringify([String(window.license), window.branch_id, window.month]);
  const token = new ObjectId().toHexString();
  // Read the revision first. A concurrent settlement must post usage before
  // releasing its hold, so we can briefly overcount but never miss both.
  for (let attempt = 0; attempt < 16; attempt++) {
    const guard = await guards.findOne(
      { _id },
      {
        projection: {
          revision: 1,
          currency: 1,
          reserved: 1,
          unconfirmedVoice: 1,
          unconfirmedRequests: 1,
        },
      }
    );
    const { total } = await spentThisMonth(context, window, currency);
    const room = capMinor * 1e6 - commitment(total, guard, currency);
    const result = { ok: room > 0 && room >= amount, spent: total, cap: capMinor };
    if (!result.ok || !estimate) return result;
    try {
      const change = await guards.updateOne(
        { _id, revision: guard?.revision || 0 },
        {
          $inc: { revision: 1, reserved: amount },
          $set: { currency: currency.code, ['holds.' + token]: amount },
        },
        { upsert: !guard }
      );
      if (change.modifiedCount || change.upsertedCount)
        return { ...result, hold: { _id, token, amount, window, currency } };
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  throw new Error('AI budget busy');
}

// A missing hangup is not evidence of either a free interval or a bill.
// Preserve the exposure separately from both ongoing calls and usage.
async function closeUnconfirmedVoice({ _id, token, amount }) {
  const db = await BaseModel.getDb();
  const field = 'holds.' + token;
  await db.collection('ai_usage_holds').updateOne(
    { _id, [field]: amount },
    {
      $inc: { revision: 1, reserved: -amount, unconfirmedVoice: amount },
      $unset: { [field]: '' },
    }
  );
}

// Unconfirmed requests are a subset of reserved so older admission
// readers still count them. Retire the active token exactly once. A late
// cleanup must not release an amount whose provider outcome is unknown.
async function closeUnconfirmedRequest({ _id, token, amount }) {
  const db = await BaseModel.getDb();
  const field = 'holds.' + token;
  await db
    .collection('ai_usage_holds')
    .updateOne(
      { _id, [field]: amount },
      { $inc: { revision: 1, unconfirmedRequests: amount }, $unset: { [field]: '' } }
    );
}

// Share the exact limit calculation between admission and the display.
// Costs are stored in millionths of one minor unit. Never round separate
// components before comparing them with the cap.
function commitment(total, guard, currency) {
  if (
    guard?.currency &&
    guard.currency !== currency.code &&
    (guard.reserved || guard.unconfirmedVoice)
  )
    throw new Error('Invalid AI budget currency for pending usage');
  const reserved = guard?.reserved ?? 0;
  const voice = guard?.unconfirmedVoice ?? 0;
  const used = Math.round(total * 1e6) + reserved + voice;
  const uncertain = guard?.unconfirmedRequests ?? 0;
  if (
    uncertain > reserved ||
    ![reserved, voice, uncertain, used].every((n) => Number.isSafeInteger(n) && n >= 0)
  )
    throw new Error('Invalid AI budget counters');
  return used;
}

async function monthlySnapshot(context) {
  if (!context?.licenseId || !context.branchId) throw new Error('Select a shop and outlet.');
  await require('./voice-meter').recoverSilent(context);
  const window = scope(context);
  const db = await BaseModel.getDb();
  const _id = JSON.stringify([String(window.license), window.branch_id, window.month]);
  const currency = await currencyOf(context, { fresh: true });
  const holds = db.collection('ai_usage_holds');
  // A reservation may settle while usage is loading. Retry a changed
  // revision instead of presenting numbers from different snapshots.
  for (let attempt = 0; attempt < 3; attempt++) {
    const guard = await holds.findOne(
      { _id },
      {
        projection: {
          revision: 1,
          currency: 1,
          reserved: 1,
          unconfirmedVoice: 1,
          unconfirmedRequests: 1,
        },
      }
    );
    const spend = await spentThisMonth(context, window, currency);
    const latest = await holds.findOne({ _id }, { projection: { revision: 1 } });
    if (guard?.revision !== latest?.revision) continue;
    return {
      spend,
      currency,
      month: window.month,
      used: commitment(spend.total, guard, currency) / 1e8,
      requests: (guard?.unconfirmedRequests ?? 0) / 1e8,
      pending: ((guard?.reserved ?? 0) - (guard?.unconfirmedRequests ?? 0)) / 1e8,
      voice: (guard?.unconfirmedVoice ?? 0) / 1e8,
    };
  }
  throw new Error('AI budget busy');
}

async function releaseHold({ _id, token, amount }) {
  const db = await BaseModel.getDb();
  const field = 'holds.' + token;
  await db
    .collection('ai_usage_holds')
    .updateOne(
      { _id, [field]: amount },
      { $inc: { revision: 1, reserved: -amount }, $unset: { [field]: '' } }
    );
}

/**
 * Write down what a call cost.
 *
 * Accumulate calls by feature, month and recorded currency.
 * A busy shop makes thousands of calls a month and nobody will ever read them
 * individually; what gets asked is "what did descriptions cost me in March".
 * The call-level detail that is worth keeping - failures, refusals - is in the
 * log, not here.
 *
 * `calls` is one unless said otherwise: a stretch of voice line is metered
 * as seconds on the call that opened it, not as a call of its own.
 */
async function record(
  { feature, model, provider, tokensIn, tokensOut, payer, seconds, calls, hold, cacheUsage },
  context
) {
  const db = await BaseModel.getDb();
  const currency = hold?.currency || (await currencyOf(context));
  const minor = costMinor({
    model,
    provider,
    tokensIn,
    tokensOut,
    cacheUsage,
    rate: currency.rate,
  });
  const precise = costMicrominor({
    model,
    provider,
    tokensIn,
    tokensOut,
    cacheUsage,
    rate: currency.rate,
  });
  const callCount = calls == null ? 1 : Number(calls) || 0;
  await db.collection(usageCollection).updateOne(
    {
      ...(hold?.window || scope(context)),
      feature: String(feature || 'unknown'),
      currency: { $in: [currency.code, null] },
    },
    {
      $inc: {
        calls: callCount,
        attributed_calls: callCount,
        ...(cacheUsage
          ? {
              cache_read_input_tokens: cacheUsage.read,
              cache_creation_5m_input_tokens: cacheUsage.short,
              cache_creation_1h_input_tokens: cacheUsage.long,
            }
          : {}),
        ...(payer === 'posnic'
          ? {
              managed_calls: callCount,
              managed_seconds: Number(seconds) || 0,
              managed_cost_microminor: precise,
            }
          : {}),
        tokens_in: Number(tokensIn) || 0,
        tokens_out: Number(tokensOut) || 0,
        seconds: Number(seconds) || 0,
        cost_minor: minor,
        // Retain the fraction that legacy per-call rounding discarded. This
        // additive correction preserves old rows and concurrent atomic writes.
        cost_microminor_adjustment: precise - minor * 1e6,
      },
      $set: {
        last_at: new Date(),
        last_model: model,
        payer: payer || 'shop',
        currency: currency.code,
      },
    },
    { upsert: true }
  );
  if (require('./ai-assist-usage').isAssistFeature(feature)) {
    void require('./ask-posnic-metrics.service').record(
      context,
      'cost',
      {
        calls: calls == null ? 1 : Number(calls) || 0,
        tokens_in: Number(tokensIn) || 0,
        tokens_out: Number(tokensOut) || 0,
        cost_microminor: precise,
      },
      { currency: currency.code, payer }
    );
  }
  return minor;
}

module.exports = {
  spentThisMonth,
  withinCap,
  releaseHold,
  closeUnconfirmedVoice,
  closeUnconfirmedRequest,
  monthlySnapshot,
  voiceExposure: async (context) => (await monthlySnapshot(context)).voice,
  record,
  costMinor,
  costMicrominor,
  priceFor,
  voiceTokens,
  voiceMinuteMinor,
  currencyOf,
  monthKey,
  PRICES,
  FALLBACK_PRICE,
  AUDIO_TOKENS_PER_SECOND,
  USD_RATES,
  USD_TO_INR,
  DEFAULT_CURRENCY,
  COLLECTION,
  _currencyCache: currencyCache,
};
