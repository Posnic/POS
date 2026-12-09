'use strict';

const { createHash } = require('crypto');
const Base = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const modes = ['read', 'ask', 'auto'];

function session(req) {
  const credential = req.headers.authorization || req.cookies?.jwt || req.sessionID;
  if (!credential)
    throw Object.assign(new Error('Sign in again to choose access.'), { statusCode: 403 });
  return createHash('sha256')
    .update(JSON.stringify([platform.scope(req), credential]))
    .digest('hex');
}

async function get(req) {
  if (!req.assistAccess.cloud) return 'read';
  const db = await Base.getDb();
  const row = await db.collection('assist_access').findOne({ _id: session(req) });
  if (!row || row.mode === 'full') return 'ask';
  return modes.includes(row.mode) ? row.mode : 'read';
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
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.cookies?.jwt;
  const exp = token && require('jsonwebtoken').decode(token)?.exp;
  const update = Number.isFinite(exp)
    ? { $set: { mode, expires: new Date(exp * 1000) } }
    : { $set: { mode }, $unset: { expires: '' } };
  await rows.updateOne({ _id: session(req) }, update, { upsert: true });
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
}

function guard(needed) {
  return (req, res, next) => requireMode(req, needed).then(() => next(), next);
}

module.exports = { get, set, guard, requireMode, session };
