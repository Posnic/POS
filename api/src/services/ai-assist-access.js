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

module.exports = { get, set, guard, requireMode, session };
