'use strict';
const crypto = require('node:crypto');
const { activeOperator, allowed } = require('./ai-assist-operator');
const { isShopAdmin } = require('../utils/access-resolver');
const { currentSecret } = require('../db/tenant-context');
const Base = require('../models/base.model');
const { scope } = require('./ask-posnic-platform.service');

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}
function owner(req) {
  return (
    req.assistAccess?.cloud &&
    activeOperator(req.user) &&
    allowed(req.user, 'branch', 'write') &&
    isShopAdmin(req.user)
  );
}
function endpoints() {
  return (process.env.AI_ASSIST_COMPATIBLE_ENDPOINTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => {
      try {
        const u = new URL(s);
        return (
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          u.href === s
        );
      } catch {
        return false;
      }
    });
}
async function collection() {
  return (await Base.getDb()).collection('assist_shop_models');
}
async function list(req) {
  if (!req.assistAccess?.cloud) return [];
  const { license } = scope(req);
  const rows = await (
    await collection()
  )
    .find({ license }, { projection: { provider: 1, model: 1 } })
    .sort({ model: 1 })
    .toArray();
  return rows.map((row) => ({ id: 'shop-' + row._id, label: row.model, provider: row.provider }));
}
function encryptionKey(id) {
  const secret =
    process.env.AI_ASSIST_MODEL_KEY || currentSecret('JWT_SECRET', process.env.JWT_SECRET);
  if (!secret) fail(503, 'Shop model encryption is not configured.');
  return crypto
    .createHmac('sha256', secret)
    .update('assist-shop-model:' + id)
    .digest();
}
async function preferences(req) {
  if (!req.assistAccess?.cloud) return {};
  const db = await Base.getDb();
  return (
    (await db.collection('assist_shop_model_preferences').findOne({ _id: scope(req).license })) ||
    {}
  );
}
async function change(req, res) {
  if (!owner(req)) fail(403, 'A Cloud shop administrator is required.');
  const id = req.params.id;
  if (!/^[a-f0-9]{32}$/.test(id)) fail(400, 'Choose a shop model.');
  const license = scope(req).license;
  if (!(await (await collection()).findOne({ _id: id, license }, { projection: { _id: 1 } })))
    fail(404, 'Model unavailable.');
  const action = req.body?.action;
  if (!['hide', 'show', 'default', 'included'].includes(action))
    fail(400, 'Choose a supported model setting.');
  const db = await Base.getDb(),
    settings = db.collection('assist_shop_model_preferences');
  const visible = 'visible.' + id;
  // Hiding the current default returns new chats to the included model.
  const fields =
    action === 'included'
      ? { defaultModel: 'standard' }
      : {
          [visible]: action !== 'hide',
          ...(action === 'default'
            ? { defaultModel: 'shop-' + id }
            : action === 'hide'
              ? {
                  defaultModel: {
                    $cond: [
                      { $eq: ['$defaultModel', 'shop-' + id] },
                      'standard',
                      { $ifNull: ['$defaultModel', 'standard'] },
                    ],
                  },
                }
              : {}),
        };
  await settings.updateOne({ _id: license }, [{ $set: fields }], { upsert: true });
  res.json({ type: 'success', data: {} });
}
async function selected(req, id) {
  if (!req.assistAccess?.cloud) fail(403, 'Shop models require Cloud.');
  return selectedForLicense(scope(req).license, id);
}
async function selectedForLicense(license, id) {
  if (!license) fail(403, 'A shop license is required.');
  const db = await Base.getDb();
  const prefs = await db.collection('assist_shop_model_preferences').findOne({ _id: license });
  if (prefs?.visible?.[id] === false) fail(403, 'This model is hidden for this shop.');
  const row = await db.collection('assist_shop_models').findOne({ _id: id, license });
  if (!row) fail(403, 'This model is unavailable for this shop.');
  if (row.provider === 'compatible' && !endpoints().includes(row.endpoint))
    fail(403, 'This provider endpoint is no longer enabled.');
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    encryptionKey(id),
    Buffer.from(row.iv, 'base64')
  );
  decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
  const key = Buffer.concat([
    decipher.update(Buffer.from(row.secret, 'base64')),
    decipher.final(),
  ]).toString();
  return {
    key,
    provider: row.provider,
    model: row.model,
    endpoint: row.endpoint,
    maxTokens: row.maxTokens,
    timeout: row.timeout,
  };
}
// Provider I/O may outlive the original permission check. Refresh the
// authenticated principal and shop access before using the result.
async function recheckConnection(req) {
  const beta = require('./ai-assist-beta');
  const { branch_id, license } = scope(req);
  const [access, enabled] = await Promise.all([beta.access(), beta.enabled(branch_id, license)]);
  if (!access.cloud || !enabled) fail(403, 'AI Assist access changed. Check shop settings.');
  const user = await require('../middleware/auth').revalidateOperator(req);
  if (!owner({ user, assistAccess: access })) fail(403, 'A Cloud shop administrator is required.');
  await require('./ai-assist-access').requireMode(req, 'settings');
}

async function catalog(req, res) {
  if (!owner(req)) fail(403, 'A Cloud shop administrator is required.');
  const { provider, key, endpoint } = req.body || {};
  const headers = {};
  let url;
  if (provider === 'openrouter') {
    url = new URL('https://openrouter.ai/api/v1/models');
  } else {
    if (require('../config/demo-mode').isDemoMode())
      fail(403, 'Connect a provider on your private Cloud shop.');
    if (typeof key !== 'string' || !key || key.length > 1024 || /\s/.test(key))
      fail(400, 'Enter your provider API key to load models.');
    if (provider === 'anthropic') {
      url = new URL('https://api.anthropic.com/v1/models?limit=100');
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      if (provider === 'openai') url = new URL('https://api.openai.com/v1/models');
      else if (
        provider === 'compatible' &&
        endpoints().includes(endpoint) &&
        endpoint.endsWith('/chat/completions')
      )
        url = new URL(endpoint.replace(/chat\/completions$/, 'models'));
      else fail(400, 'Model discovery is unavailable for this endpoint.');
      headers.Authorization = 'Bearer ' + key;
    }
  }
  const models = new Map();
  const signal = AbortSignal.timeout(15000);
  const cursors = new Set();
  for (;;) {
    let response, body;
    try {
      response = await fetch(url, { headers, signal, redirect: 'error' });
      if (response.ok) body = await response.json();
    } catch {
      fail(502, 'Could not reach the provider catalog. Try again.');
    }
    await recheckConnection(req);
    if ([401, 403].includes(response.status))
      fail(400, 'The provider declined the key. Check its model-list permission.');
    if (!Array.isArray(body?.data)) fail(502, 'The provider catalog is unavailable. Try again.');
    for (const row of body.data) {
      if (typeof row?.id !== 'string' || !/^[a-zA-Z0-9][\w./:-]{0,159}$/.test(row.id)) continue;
      if (
        row.architecture?.output_modalities &&
        !row.architecture.output_modalities.includes('text')
      )
        continue;
      if (
        provider === 'openai' &&
        /embed|moderation|whisper|tts|dall-e|realtime|audio|transcrib|image|sora|babbage|davinci/i.test(
          row.id
        )
      )
        continue;
      const label = row.display_name || row.name;
      models.set(row.id, {
        id: row.id,
        label: typeof label === 'string' ? label.slice(0, 200) : row.id,
      });
    }
    if (provider !== 'anthropic' || !body.has_more) break;
    if (!body.last_id || cursors.has(body.last_id) || cursors.size >= 100)
      fail(502, 'Incomplete provider catalog. Try again.');
    cursors.add(body.last_id);
    url.searchParams.set('after_id', body.last_id);
  }
  res.set('Cache-Control', 'no-store').json({
    type: 'success',
    data: [...models.values()].sort((a, b) => a.label.localeCompare(b.label)),
  });
}
async function save(req, res) {
  if (!owner(req)) fail(403, 'A Cloud shop administrator is required.');
  const { provider, model, code, verifier } = req.body || {};
  if (
    !['openrouter', 'openai', 'anthropic', 'compatible'].includes(provider) ||
    typeof model !== 'string' ||
    !/^[a-zA-Z0-9][\w./:-]{0,159}$/.test(model)
  )
    fail(400, 'Choose a provider and enter its model ID.');
  const maxTokens = req.body.maxTokens ?? 1024,
    timeout = req.body.timeout ?? 30,
    endpoint = provider === 'compatible' ? req.body.endpoint : '';
  if (
    !Number.isInteger(maxTokens) ||
    maxTokens < 32 ||
    maxTokens > 4000 ||
    !Number.isInteger(timeout) ||
    timeout < 5 ||
    timeout > 90
  )
    fail(400, 'Choose 32 to 4000 output tokens and a timeout of 5 to 90 seconds.');
  if (provider === 'compatible' && !endpoints().includes(endpoint))
    fail(400, 'Select an endpoint configured by the server administrator.');
  let key = req.body.key;
  if (code !== undefined) {
    if (
      provider !== 'openrouter' ||
      typeof code !== 'string' ||
      !code.length ||
      code.length > 2048 ||
      typeof verifier !== 'string' ||
      !/^[\w~-]{43,128}$/.test(verifier)
    )
      fail(400, 'Invalid sign-in response.');
    const result = await fetch('https://openrouter.ai/api/v1/auth/keys', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      signal: AbortSignal.timeout(15000),
    });
    if (!result.ok) fail(400, 'Provider sign-in expired or was declined. Connect again.');
    key = (await result.json()).key;
    await recheckConnection(req);
  }
  if (typeof key !== 'string' || !key.trim() || key.length > 1024 || /\s/.test(key))
    fail(400, 'Enter a valid provider API key.');
  try {
    const result = await require('./ai.service').PROVIDERS[provider]({
      model,
      key,
      system: '',
      prompt: 'Reply READY.',
      images: [],
      endpoint,
      maxTokens: 32,
      timeout,
    });
    if (!result.text) throw Error();
  } catch {
    fail(422, 'The model test failed. Check the model ID, credential and provider balance.');
  }
  await recheckConnection(req);
  const { license, user_id } = scope(req);
  const id = crypto
    .scryptSync(JSON.stringify([provider, model, endpoint]), license, 16)
    .toString('hex');
  const iv = crypto.randomBytes(12),
    cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(id), iv);
  const secret = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]).toString('base64');
  await (
    await collection()
  ).updateOne(
    { _id: id, license },
    {
      $set: {
        provider,
        model,
        maxTokens,
        timeout,
        endpoint,
        secret,
        iv: iv.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        updatedBy: user_id,
        updatedAt: new Date(),
      },
    },
    { upsert: true }
  );
  res.json({ type: 'success', data: { model } });
}
async function remove(req, res) {
  if (!owner(req)) fail(403, 'A Cloud shop administrator is required.');
  const id = req.params.id;
  if (!/^[a-f0-9]{32}$/.test(id)) fail(400, 'Choose a shop model.');
  const license = scope(req).license;
  const models = await collection();
  const row = await models.findOne({ _id: id, license }, { projection: { updatedAt: 1 } });
  if (!row) fail(404, 'Model unavailable.');

  // Reconnecting the same provider and model reuses its deterministic ID.
  // Clear preferences first so a failed cleanup leaves the credential removable.
  const db = await Base.getDb();
  await db.collection('assist_shop_model_preferences').updateOne({ _id: license }, [
    {
      $set: {
        ['visible.' + id]: '$$REMOVE',
        defaultModel: {
          $cond: [
            { $eq: ['$defaultModel', 'shop-' + id] },
            'standard',
            '$defaultModel',
          ],
        },
      },
    },
  ]);
  const result = await models.deleteOne({ _id: id, license, updatedAt: row.updatedAt });
  if (!result.deletedCount) fail(409, 'The model changed. Refresh and try again.');
  res.json({ type: 'success', data: {} });
}
module.exports = {
  selectedForLicense,
  catalog,
  owner,
  list,
  selected,
  save,
  remove,
  endpoints,
  preferences,
  change,
};
