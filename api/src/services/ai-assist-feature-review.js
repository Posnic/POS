'use strict';

const { randomBytes, createHash } = require('node:crypto');
const Base = require('../models/base.model');
const { ensureIndexOnce } = require('../db/ensure-index');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const { activeOperator, allowed } = require('./ai-assist-operator');

async function reviews() {
  const collection = (await Base.getDb()).collection('assist_feature_reviews');
  await ensureIndexOnce(
    collection,
    { expires: 1 },
    { expireAfterSeconds: 0, name: 'assist_feature_expiry' }
  );
  return collection;
}

function binding(req, feature) {
  return { _id: access.session(req) + ':' + feature, ...platform.scope(req), feature };
}
const digest = (value) => createHash('sha256').update(value).digest('hex');
function deny(statusCode = 409) {
  throw Object.assign(new Error('Request a new feature review in the current outlet.'), {
    statusCode,
  });
}

// Keep only the latest proposal for this feature and login. Chat storage is
// optional and never holds the confirmation credential.
async function issue(req, feature, conversation, remember, value = '') {
  const token = randomBytes(32).toString('hex');
  await (
    await reviews()
  ).updateOne(
    binding(req, feature),
    {
      $set: {
        digest: digest(token + value),
        conversation,
        remember,
        expires: new Date(Date.now() + 5 * 60 * 1000),
      },
    },
    { upsert: true }
  );
  return token;
}

function approval(req, feature) {
  const { review_outlet, review_token, conversation_id = '' } = req.body || {};
  const key = binding(req, feature);
  if (
    review_outlet !== key.branch_id ||
    typeof conversation_id !== 'string' ||
    typeof review_token !== 'string' ||
    !/^[a-f0-9]{64}$/.test(review_token)
  )
    deny(400);
  return { key, review_token, conversation_id };
}

function settingValue(route, payload) {
  const field = {
    'receipt-footer': 'footer',
    'receipt-auto-print': 'enabled',
    'response-language': 'language',
  }[route];
  return JSON.stringify([route, payload[field]]);
}

function issueSetting(req, review, conversation, prefs) {
  return issue(
    req,
    review.route,
    conversation || '',
    prefs.store_conversations !== false,
    settingValue(review.route, review.payload)
  );
}

async function consumeSetting(req, route, preferences) {
  const proof = approval(req, route);
  const remember = preferences.store_conversations !== false;
  const last = remember
    ? await platform.previousAnswer(req, proof.conversation_id, { requireLastMessage: true })
    : null;
  // History resolution can take time. Refresh grants before consuming the approval.
  const [prefs, user, enabled] = await Promise.all([
    platform.getPreferences(req),
    require('../middleware/auth').revalidateOperator(req),
    require('./ai-assist-beta').enabled(proof.key.branch_id, proof.key.license),
  ]);
  if (!enabled || !activeOperator(user)) deny(403);
  await require('./ai-assist-settings').authorize(req, route, prefs, user);
  if (
    remember !== (prefs.store_conversations !== false) ||
    (remember && last?.setting_route !== route)
  )
    deny();
  await claim(proof, remember, settingValue(route, req.body));
}

async function consumeRestaurant(req) {
  const { key, review_token, conversation_id } = approval(req, 'restaurant');
  const previous = await platform.previousAnswer(req, conversation_id, {
    requireLastMessage: true,
  });
  const [prefs, user, state] = await Promise.all([
    platform.getPreferences(req),
    require('../middleware/auth').revalidateOperator(req),
    require('./ai-assist-beta').featureState(key.branch_id, key.license),
  ]);
  if (!state.enabled) deny(403);
  if (state.restaurant) deny();
  if (
    !activeOperator(user) ||
    !allowed(user, 'setting', 'write') ||
    !allowed(user, 'branch', 'write') ||
    !platform.capabilityAllowed(prefs, 'actions', user)
  )
    deny(403);
  await access.requireMode(req, 'settings');
  const remember = prefs.store_conversations !== false;
  if (remember && previous?.restaurant_enable !== key.branch_id) deny();
  await claim({ key, review_token, conversation_id }, remember);
}

async function claim({ key, review_token, conversation_id }, remember, value = '') {
  // Atomic claim before the settings write. A failed write requires a fresh
  // review too. The TTL index is cleanup only, never the expiry check.
  const claim = await (
    await reviews()
  ).deleteOne({
    ...key,
    digest: digest(review_token + value),
    conversation: conversation_id,
    remember,
    expires: { $gt: new Date() },
  });
  if (claim.deletedCount !== 1) deny();
}

module.exports = { issue, consumeRestaurant, issueSetting, consumeSetting };
