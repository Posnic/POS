'use strict';

const { createHash } = require('crypto');
const Base = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const modes = ['read', 'ask', 'auto'];

function loginCredential(req) {
  // A browser can retain its session cookie through sign-out and sign-in.
  // Bind outstanding reviews to the verified login that populated it.
  const login = require('../middleware/auth').operatorLogin(req);
  if (login?.restoredSessionID) return ['browser', login.restoredSessionID, login.digest];
  if (login?.sessionID) return login.sessionID;
  const bearer = req.headers.authorization;
  return (bearer?.startsWith('Bearer ') && bearer) || req.cookies?.jwt || req.sessionID;
}

function session(req, credential = loginCredential(req)) {
  if (!credential)
    throw Object.assign(new Error('Sign in again to choose access.'), { statusCode: 403 });
  return createHash('sha256')
    .update(JSON.stringify([platform.scope(req), credential]))
    .digest('hex');
}

// Both transports may carry the same operator JWT. An access restriction
// follows that login, even when a desktop view switches from bearer to cookie.
function modeKeys(req) {
  const login = require('../middleware/auth').operatorLogin(req);
  const bearer = req.headers.authorization;
  const token = bearer?.startsWith('Bearer ') ? bearer.split(' ')[1] : req.cookies?.jwt;
  if (login?.sessionID) return { current: session(req, login.sessionID), legacy: [] };
  if (!login && !token) return { current: session(req), legacy: [] };
  const digest = login?.digest || createHash('sha256').update(token).digest('hex');
  // After JWT expiry the POS session may still be valid. Require a fresh
  // choice scoped to this browser and login, independent of TTL cleanup.
  if (Number.isFinite(login?.expires) && login.expires * 1000 <= Date.now()) {
    if (!login.restoredSessionID)
      throw Object.assign(new Error('Sign in again to choose access.'), { statusCode: 403 });
    return {
      current: 'restored:' + session(req, [login.restoredSessionID, digest]),
      legacy: [],
      defaultMode: 'read',
      expires: req.session?.cookie?.expires && +new Date(req.session.cookie.expires) / 1000,
    };
  }
  const current = 'login:' + session(req, digest);
  const legacy = [];
  if (token && (!login || login.verifiedToken)) {
    const cookieKey = session(req, token);
    legacy.push('jwt:' + cookieKey, cookieKey, session(req, 'Bearer ' + token));
  }
  const sessionKey = req.sessionID && session(req, req.sessionID);
  if (sessionKey) legacy.push(sessionKey);
  return {
    current,
    legacy,
    sessionKey,
    expires: login ? login.expires : require('jsonwebtoken').decode(token)?.exp,
  };
}

async function get(req) {
  if (!req.assistAccess.cloud) return 'read';
  const db = await Base.getDb();
  const rows = db.collection('assist_access');
  const keys = modeKeys(req);
  const row = await rows.findOne({ _id: keys.current });
  function effective(record) {
    // MongoDB TTL cleanup is asynchronous. A stored expiry must be a valid,
    // future BSON date, including when migrating an older preference.
    if (
      Object.hasOwn(record, 'expires') &&
      (!(record.expires instanceof Date) || !(record.expires.getTime() > Date.now()))
    )
      return 'read';
    const value = record.mode;
    return value === 'full' ? 'ask' : modes.includes(value) ? value : 'read';
  }
  if (row) return effective(row);
  if (keys.defaultMode) return keys.defaultMode;
  const prior = keys.legacy.length ? await rows.find({ _id: { $in: keys.legacy } }).toArray() : [];
  // A former browser-only preference can restrict this login, but it
  // cannot silently grant auto approval to a newly issued credential.
  const restricted = prior.some((record) => effective(record) === 'read');
  if (restricted) {
    const value = { mode: 'read' };
    if (Number.isFinite(keys.expires)) value.expires = new Date(keys.expires * 1000);
    await rows.updateOne({ _id: keys.current }, { $setOnInsert: value }, { upsert: true });
    return 'read';
  }
  const previous = prior.filter((record) => record._id !== keys.sessionKey);
  return previous.length && previous.every((record) => effective(record) === 'auto')
    ? 'auto'
    : 'ask';
}

async function set(req, res) {
  const mode = req.body?.mode;
  if (!modes.includes(mode))
    return res.status(400).json({ type: 'error', message: 'Choose a listed access mode.' });
  if (!req.assistAccess.cloud && mode !== 'read')
    return res.status(403).json({ type: 'error', message: 'Write access requires Cloud.' });
  const db = await Base.getDb();
  const rows = db.collection('assist_access');
  await rows.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  // Keep a deliberately narrowed mode for the entire authenticated session.
  const keys = modeKeys(req);
  const exp = keys.expires;
  const update = Number.isFinite(exp)
    ? { $set: { mode, expires: new Date(exp * 1000) } }
    : { $set: { mode }, $unset: { expires: '' } };
  await rows.updateOne({ _id: keys.current }, update, { upsert: true });
  await platform.audit(req, 'assist_access_changed', { mode });
  return res.json({ type: 'success', data: { mode } });
}

async function requireMode(req, needed) {
  const mode = await get(req);
  if (!req.assistAccess.cloud || mode === 'read') {
    throw Object.assign(
      new Error(
        req.assistAccess.cloud
          ? 'Read only is on. Choose Ask before changes to review this action.'
          : 'This action requires Posnic Cloud.'
      ),
      { statusCode: 403 }
    );
  }
  return mode;
}

function guard(needed) {
  return (req, res, next) => requireMode(req, needed).then(() => next(), next);
}

// Only a complete status question can enter this read-only path. Billing
// changes, support requests and queries about named accounts stay separate.
const modeLabels = {
  read: 'Read only',
  ask: 'Ask before changes',
  auto: 'Auto-approve routine changes',
};

// Chat can explain the current login's mode and open the selector. Only the
// operator's explicit selection can change it, even when auto mode is requested.
function approvalTopic(text) {
  const request = text.replace(/,? (?:please|pls|plz)$/, '');
  if (
    /^(?:(?:what is|what's|show|check|tell me) (?:me )?(?:(?:the|my|our) )?(?:current )?(?:assist |ai assist )?(?:access|approval) mode|(?:which|what) (?:approval )?mode am i (?:in|using)|keep (?:my |the )?(?:existing|current) mode)$/.test(
      request
    )
  )
    return 'current';
  if (
    /^(?:what (?:still )?(?:needs|requires) (?:my )?(?:approval|confirmation)|what (?:does|can) auto[ -]?approval (?:do|change))$/.test(
      request
    )
  )
    return 'limits';
  const target = request.replace(
    /^(?:(?:how (?:do i|can i|to)|can you|could you) )?(?:turn on|enable|use|switch to|set (?:my |the )?(?:approval )?mode to|change to) /,
    ''
  );
  if (/^read[ -]?only(?: mode)?$/.test(target)) return 'read';
  if (/^ask (?:me )?before (?:changes|making changes|saving changes)$/.test(target)) return 'ask';
  if (/^auto[ -]?(?:approval|approve(?: routine changes)?)$/.test(target)) return 'auto';
}

async function approvalReply(req, question, topic) {
  const { cloud, state } = req.assistAccess;
  const mode = await get(req);
  const current = modeLabels[mode];
  let answer;
  if (!cloud) {
    const reason =
      state === 'community'
        ? 'Community uses Knowledge only.'
        : state === 'expired'
          ? 'Cloud has expired.'
          : 'Cloud access could not be verified.';
    answer =
      reason + '\nAssist can explain steps here. Changing records requires active Cloud access.';
  } else if (topic === 'limits') {
    answer =
      'Auto-approval only covers supported actions within your POS permissions.\nYou still confirm receipt of cash before completing a cash sale.';
  } else if (topic === 'current' || topic === mode) {
    const detail = {
      read: 'You can check records and reports. Assist cannot save changes.',
      ask: 'Review changes before saving them.',
      auto: 'Only supported changes within your POS permissions can be approved automatically.',
    };
    answer = current + ' is active for this login.\n' + detail[mode];
  } else {
    answer =
      current + ' is still active.\nOpen Approval mode and select ' + modeLabels[topic] + '.';
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = { intent: 'help', answer, conversation_id };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    answer: 'Ask “What is my approval mode?” to check your current login.',
  });
  return cloud ? { ...data, approval_picker: true } : data;
}

function statusText(question) {
  return question
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/^please /, '')
    .replace(/[?!.]+$/, '')
    .trim();
}

function statusTopic(text) {
  if (
    /^why (?:can't|cannot) (?:ai )?assist (?:read|check|see) (?:my |our )?(?:stock|inventory)$/.test(
      text
    )
  )
    return 'stock';
  if (/^can (?:ai )?assist (?:read|see) (?:my |our )?live (?:data|records)$/.test(text))
    return 'insights';
  const match =
    /^(?:(?:what(?:'s| is)|check|show(?: me)?|is|why is|do (?:i|we) have) )?(?:(?:my|our|the) )?(?:(?:posnic )?cloud(?: (?:access|subscription|connection))?|(?:ai )?assist access|subscription)(?: (status|active|enabled|connected|unavailable|unverified|expired|not working|not active|not verified))?$/.exec(
      text
    );
  if (match && (match[1] || /^(?:check |show |do (?:i|we) have )/.test(text))) return 'access';
}

const issueGuidance = {
  configuration:
    'This installation has no Cloud connection configured. Check setup with the administrator.',
  authorization:
    'The Cloud service rejected this connection. Ask the administrator to check activation.',
  timeout: 'The Cloud check timed out. Retry in a moment.',
  unavailable: 'The Cloud check failed. Retry later or contact Support if it continues.',
  unconfirmed: 'The service did not confirm a plan. Check the subscription with Support.',
};

async function statusReply(req, question, prefs) {
  if (req.body.cart_review || req.body.checkout_draft) return;
  const text = statusText(question);
  const approval = approvalTopic(text);
  const topic = statusTopic(text);
  if (!topic && !approval) return;
  if (!platform.capabilityAllowed(prefs, 'help', req.user))
    throw Object.assign(new Error('Help access is required.'), { statusCode: 403 });
  if (approval) return approvalReply(req, question, approval);
  const owner = require('../utils/access-resolver').isShopAdmin(req.user);
  const { cloud, state } = req.assistAccess;
  let answer;
  if (cloud) {
    let detail = 'Your role and outlet determine what Assist can read.';
    if (!platform.capabilityAllowed(prefs, 'insights', req.user))
      detail = 'Live insights are disabled for your role or shop.';
    else if (topic === 'stock')
      detail = require('./ai-assist-operator').allowed(req.user, 'item', 'read')
        ? 'Item access is available. Give the product name or SKU and confirm the outlet.'
        : 'Your role needs Item read access to check stock.';
    answer = 'Posnic Cloud is active.\n' + detail;
  } else if (state === 'community') {
    answer =
      'This shop is using Community Edition.\n' +
      (topic === 'stock'
        ? 'Check quantities in Inventory → Items. Live stock queries require Cloud.'
        : 'Assist can explain the steps. Live business queries require Posnic Cloud.');
  } else if (state === 'expired') {
    answer =
      'Posnic Cloud has expired.\nThe shop owner can review the subscription to restore live queries.';
  } else {
    answer =
      'Cloud access could not be verified.\n' +
      (owner
        ? issueGuidance[req.assistAccessIssue] || issueGuidance.unconfirmed
        : 'Ask the shop owner to check Cloud access. Manual help is still available.');
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = { intent: 'help', answer, conversation_id };
  // Avoid replaying configuration details to a demoted user or an outdated
  // diagnosis as the current plan after reconnecting.
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    answer: 'Ask “Check Cloud access” to see the current status.',
  });
  return data;
}

module.exports = { statusReply, get, set, guard, requireMode, session };
