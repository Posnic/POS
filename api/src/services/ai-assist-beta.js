'use strict';
const fs = require('node:fs/promises');
const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { currentTenant } = require('../db/tenant-context');
const platform = require('./ask-posnic-platform.service');
const SettingsRepository = require('../repositories/settings.repository');
const settings = new SettingsRepository();
async function featureState(branchId, licenseId) {
  const resolved = await settings.resolveGroup('features', { branchId, licenseId });
  const values = resolved.data?.values || {};
  return {
    values,
    enabled:
      resolved.status && require('../utils/ai-assist-switch')(values.module_ai_assist_enable),
    restaurant: ['true', 'enable', 'enabled', '1', 'on', 'yes'].includes(
      String(values.table_options || '')
        .trim()
        .toLowerCase()
    ),
  };
}
async function enabled(branchId, licenseId) {
  return (await featureState(branchId, licenseId)).enabled;
}

async function website(path, body, token) {
  const base = new URL(process.env.AI_ASSIST_WEBSITE_ORIGIN || 'https://www.posnic.com');
  if (base.protocol !== 'https:' || base.username || base.password)
    throw new Error('Invalid website API origin.');
  const response = await fetch(new URL('/api/' + path, base.origin), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(
      path === 'ai-assist/model-inference'
        ? 38000
        : path.endsWith('dictate')
          ? 24000
          : path === 'ai-assist/knowledge' && body?.exact === true
            ? 1500
            : 6500
    ),
  });
  if (path === 'support') return require('./help-feedback.service').ticketResult(response);
  if (response.status === 204) return {};
  // Access failures can be HTML or empty responses from the upstream
  // service. Preserve the status without ever reading its error text.
  if (path === 'ai-assist/access' && !response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error('Cloud access check failed.'), { statusCode: response.status });
  }
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(
      new Error(
        typeof data.error === 'string' ? data.error.slice(0, 240) : 'Website API unavailable.'
      ),
      { statusCode: response.status }
    );
  return data;
}
async function publishedKnowledge(question, preferences, { fallback = false } = {}) {
  if (preferences.response_language && !['auto', 'en'].includes(preferences.response_language))
    return null;
  if (require('./ask-posnic-retrieval').privateCredentialQuestion(question)) return null;
  try {
    const { hostedReply } = require('./ai-assist-concise-source');
    const { faq, guide, documents } = await website('ai-assist/knowledge', {
      question,
      exact: true,
      ...(fallback ? { fallback: true } : {}),
    });
    if (typeof faq?.answer === 'string' && faq.answer.trim() && typeof faq.title === 'string')
      return {
        ...hostedReply(faq.answer),
        mode: 'exact_faq',
        source: faq.title,
        citations: [{ title: faq.title, revision: faq.revision, central: true }],
      };
    if (
      fallback &&
      typeof guide?.answer === 'string' &&
      guide.answer.trim() &&
      typeof guide.title === 'string'
    )
      return {
        ...hostedReply(guide.answer),
        mode: 'retrieval',
        source: guide.title,
        citations: [{ title: guide.title, revision: guide.revision, central: true }],
      };
    if (fallback && Array.isArray(documents)) {
      const retrieval = require('./ask-posnic-retrieval');
      const matches = retrieval.rank(documents, question);
      if (
        matches.length &&
        (matches[0].exact ||
          matches[0].manual ||
          !require('./assist-directory').needsDirections(question))
      ) {
        const brief = require('./ai-assist-concise-source').conciseSource(question, matches);
        if (!brief) return null;
        const { title, revision } = brief.match;
        return {
          ...hostedReply(brief.match.exact || brief.match.manual ? brief.match.text : brief.answer),
          mode: 'retrieval',
          source: title,
          citations: [{ title, revision, central: true }],
        };
      }
    }
  } catch {
    /* Keep local instructions available if publication lookup is offline. */
  }
  return null;
}
async function identity() {
  const tenant = currentTenant();
  if (process.env.ASK_POSNIC_BILLING_TOKEN) {
    const tenantDb = tenant?.tenantDb || (await BaseModel.getDb()).databaseName;
    return { tenantDb, token: process.env.ASK_POSNIC_BILLING_TOKEN };
  }
  if (!tenant && process.env.AI_ASSIST_DEVICE_CONFIG) {
    try {
      const cfg = JSON.parse(await fs.readFile(process.env.AI_ASSIST_DEVICE_CONFIG, 'utf8'));
      if (/^[a-f0-9]{64}$/i.test(cfg.deviceToken)) return { token: cfg.deviceToken };
    } catch {
      /* Unpaired local installation. */
    }
  }
  return null;
}
// Keep configuration hints request-local. The public access payload and saved
// history must never contain service errors, tokens, tenant names or URLs.
async function access(reportIssue) {
  const id = await identity();
  if (id) {
    try {
      const data = await website('ai-assist/access', { tenantDb: id.tenantDb }, id.token);
      if (!data || typeof data !== 'object') {
        reportIssue?.('unconfirmed');
        return { cloud: false, voice: false, state: 'unknown' };
      }
      if (data?.cloud !== true && !['community', 'expired'].includes(data?.state))
        reportIssue?.('unconfirmed');
      return {
        cloud: data.cloud === true,
        ...(data.cloud === true && Array.isArray(data.assignedModels)
          ? {
              // Only publish picker fields. The same list authorizes reasoning choices.
              assignedModels: data.assignedModels
                .filter(
                  (m) =>
                    typeof m?.id === 'string' &&
                    /^[a-f0-9]{32}$/.test(m.id) &&
                    typeof m.label === 'string' &&
                    m.label.trim() &&
                    ['openai', 'anthropic', 'bedrock'].includes(m.provider)
                )
                .map(({ id, label, provider, efforts }) => {
                  const levels = Array.isArray(efforts)
                    ? [...new Set(efforts.filter((e) => ['low', 'medium', 'high'].includes(e)))]
                    : [];
                  return {
                    id,
                    label: label.trim(),
                    provider,
                    ...(levels.length ? { efforts: levels } : {}),
                  };
                }),
            }
          : {}),
        voice: data.cloud === true && data.voice === true,
        state:
          data.cloud === true
            ? 'active'
            : ['community', 'expired'].includes(data.state)
              ? data.state
              : 'unknown',
      };
    } catch (error) {
      reportIssue?.(
        [401, 403].includes(error?.statusCode)
          ? 'authorization'
          : error?.name === 'TimeoutError'
            ? 'timeout'
            : error?.name === 'SyntaxError'
              ? 'unconfirmed'
              : 'unavailable'
      );
      return { cloud: false, voice: false, state: 'unknown' };
    }
  }
  if (currentTenant()) reportIssue?.('configuration');
  return { cloud: false, voice: false, state: currentTenant() ? 'unknown' : 'community' };
}
async function guard(req, res, next) {
  try {
    const s = platform.scope(req);
    const features = await featureState(s.branch_id, s.license);
    if (!features.enabled)
      return res.status(403).json({ type: 'error', message: 'AI Assist is disabled in Features.' });
    req.assistFeatureValues = features.values;
    const current = await access((issue) => {
      req.assistAccessIssue = issue;
    });
    req.assistAccess = { ...current, restaurant: features.restaurant };
    if (
      !req.assistAccess.cloud &&
      (/^\/(actions|schedules|supplier-messages|recovery|dictate)(\/|$)/.test(req.path) ||
        req.path === '/documents/upload')
    )
      return res
        .status(403)
        .json({ type: 'error', message: 'This feature requires Posnic Cloud.' });
    next();
  } catch (error) {
    next(error);
  }
}
async function supportContext(req, s, preferences) {
  const { transcript, conversation_id } = req.body;
  const db = await BaseModel.getDb();
  // Bound outbound diagnostics to one shop retention window. Audit records
  // stay intact, and a receipt's own expiration can shorten this window.
  const now = new Date();
  const at = {
    $type: 'date',
    $gte: require('./ask-posnic-retention.service').cutoffFor(preferences, now),
    $lte: now,
  };
  const audit = await db
    .collection('ask_posnic_audit')
    .find({ ...s, at }, { projection: { event: 1, at: 1 } })
    .sort({ at: -1 })
    .limit(20)
    .toArray();
  const exchangeId = req.body.exchange_id;
  const receipt =
    typeof exchangeId === 'string' &&
    /^[a-f0-9-]{36}$/i.test(exchangeId) &&
    (await db
      .collection('ai_assist_feedback_receipts')
      .findOne({ ...s, _id: exchangeId, at, expires: { $gt: now } }, { projection: { _id: 1 } }));
  const chat =
    typeof conversation_id === 'string' &&
    /^[a-f0-9]{24}$/i.test(conversation_id) &&
    (await db.collection('ask_posnic_conversations').findOne(
      {
        ...s,
        _id: new ObjectId(conversation_id),
        messages: { $elemMatch: { at } },
      },
      { projection: { _id: 1 } }
    ));
  const edition = req.assistAccess.cloud
    ? 'Cloud'
    : { expired: 'Expired Cloud', community: 'Community' }[req.assistAccess.state] || 'Unknown';
  const logTail = [
    'Shop: ' + s.license,
    'Outlet: ' + s.branch_id,
    'Operator: ' + s.user_id,
    'Edition: ' + edition,
    'Conversation: ' + (chat ? String(chat._id) : 'New chat'),
    'Server: ' + process.platform,
    'Client: ' + String(req.headers['user-agent'] || 'unknown').slice(0, 280),
    'Time: ' + new Date().toISOString(),
    ...audit.reverse().map((entry) => new Date(entry.at).toISOString() + ' ' + entry.event),
  ];
  return {
    ...(receipt ? { assistExchange: receipt._id } : {}),
    logTail,
    attachments: [{ name: 'conversation.txt', data: transcript }],
  };
}

async function support(req, res) {
  const s = platform.scope(req);
  const { email, detail, transcript, include_chat = true } = req.body || {};
  if (
    typeof email !== 'string' ||
    email.length > 180 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    typeof detail !== 'string' ||
    !detail.trim() ||
    detail.length > 6500
  )
    return res.status(400).json({
      type: 'error',
      message: 'Enter a reply email and a description (up to 6,500 characters).',
    });
  // Existing clients always include a transcript. An explicit opt-out must
  // contain neither attachment text nor references to archived exchanges.
  if (
    typeof include_chat !== 'boolean' ||
    (!include_chat &&
      ['transcript', 'conversation_id', 'exchange_id'].some((key) => Object.hasOwn(req.body, key)))
  )
    return res
      .status(400)
      .json({ type: 'error', message: 'Check the selected support attachment.' });
  if (
    include_chat &&
    (typeof transcript !== 'string' || !transcript.trim() || transcript.length > 80000)
  )
    return res
      .status(400)
      .json({ type: 'error', message: 'Include the displayed conversation with your request.' });
  const preferences = await platform.getPreferences(req);
  const verify = require('./ai-assist-verified-read').begin(req, preferences);
  const context = include_chat
    ? await supportContext(req, s, preferences)
    : { logTail: [], attachments: [] };
  // Contacting support is also available in read mode and Community.
  await verify();
  const result = await website('support', {
    kind: 'ai-assist',
    email,
    subject: 'AI Assist support',
    name: String(req.user.username || s.user_id),
    detail: detail.trim(),
    ...context,
  }).catch(() => ({
    status: 503,
    message: 'Could not confirm your support request. Check your connection before retrying.',
  }));
  if (result.status !== 200)
    return res.status(result.status).json({ type: 'error', message: result.message });
  return res.json({ type: 'success', data: { reference: result.reference } });
}
async function dictate(req, res) {
  const id = await identity();
  if (!id || !req.assistAccess.voice)
    return res.status(403).json({ type: 'error', message: 'Dictation is unavailable.' });
  const data = await website(
    'ai-assist/dictate',
    {
      tenantDb: id.tenantDb,
      pcm: req.body?.pcm,
      language: (await platform.getPreferences(req)).response_language,
    },
    id.token
  );
  return res.json({ type: 'success', data });
}
async function modelInference({ model, prompt, system, images, effort }) {
  if (images?.length) throw Error('Customer-assigned models currently support text.');
  const id = await identity();
  if (!id) throw Error('An authenticated Cloud shop is required.');
  return website(
    'ai-assist/model-inference',
    { tenantDb: id.tenantDb, profile: model, prompt, system, ...(effort ? { effort } : {}) },
    id.token
  );
}
module.exports = {
  modelInference,
  guard,
  support,
  dictate,
  access,
  website,
  publishedKnowledge,
  featureState,
  enabled,
};
