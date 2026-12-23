'use strict';
const { effectiveType } = require('../utils/access-resolver');

const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const { isIP } = require('node:net');
const BaseModel = require('../models/base.model');
const { scope } = require('./ask-posnic-platform.service');
const { website } = require('./ai-assist-beta');

const workers = new WeakMap();
const indexReady = new WeakMap();

function reportedContext(req) {
  const ua = String(req.headers?.['user-agent'] || '').slice(0, 512);
  const browser = [
    ['Electron', /Electron\//],
    ['Edge', /Edg(?:A|iOS)?\//],
    ['Firefox', /Firefox\/|FxiOS\//],
    ['Chrome', /Chrome\/|CriOS\//],
    ['Safari', /Safari\//],
  ].find(([, pattern]) => pattern.test(ua));
  const os = [
    ['iOS', /iPhone|iPad|iPod/],
    ['Android', /Android/],
    ['Windows', /Windows NT/],
    ['ChromeOS', /CrOS/],
    ['macOS', /Macintosh/],
    ['Linux', /Linux/],
  ].find(([, pattern]) => pattern.test(ua));
  const clean = (value) => (typeof value === 'string' ? value.trim().slice(0, 160) : '');
  const client = req.body.client || {};
  const native = client.surface === 'mobile' && ['ios', 'android'].includes(client.platform);
  const deviceOs = native ? (client.platform === 'ios' ? 'iOS' : 'Android') : os?.[0];
  let clientType = '';
  if (native) clientType = 'Mobile app';
  else if (client.surface === 'mobile' && client.platform === 'web') clientType = 'Mobile web app';
  else if (client.surface === 'desktop' || browser?.[0] === 'Electron') clientType = 'Desktop app';
  else if (client.surface === 'web') clientType = 'Web POS';
  const version =
    native &&
    typeof client.platformVersion === 'string' &&
    /^\d{1,3}(?:\.\d{1,3}){0,3}$/.test(client.platformVersion)
      ? (client.platform === 'android' ? 'Android API level ' : 'iOS ') + client.platformVersion
      : '';
  return {
    operatorName: clean(req.user?.username),
    operatorEmail: clean(req.user?.email),
    operatorRole: clean(effectiveType(req.user)),
    outletName: clean(req.tenantContext?.branchName),
    outletCountry: clean(req.tenantContext?.branchCountry),
    ...(typeof req.assistAccess?.restaurant === 'boolean'
      ? { shopMode: req.assistAccess.restaurant ? 'Restaurant' : 'Retail' }
      : {}),
    clientIp: isIP(req.ip || '') ? req.ip : '',
    peerIp: clean(req.socket?.remoteAddress),
    os: deviceOs || '',
    browser: native ? '' : browser?.[0] || '',
    clientType,
    platformVersion: version,
    locale: clean(req.body.client?.locale),
    timezone: clean(req.body.client?.timezone),
  };
}

// An unanswered request survives a process crash. A normal answer makes the row
// eligible immediately. Local history deletion never touches this delivery queue.
async function enqueueVote(queue, receipts, receipt) {
  await queue.updateOne(
    { _id: 'rating:' + receipt._id },
    {
      $setOnInsert: {
        kind: 'rating',
        version: 1,
        due: new Date(),
        event: {
          id: receipt._id,
          key: receipt.key,
          at: receipt.at,
          ...(receipt.votedAt ? { votedAt: receipt.votedAt } : {}),
          ...receipt.vote,
        },
      },
    },
    { upsert: true }
  );
  await receipts.updateOne(
    { _id: receipt._id, pendingDelivery: true },
    { $unset: { pendingDelivery: '' } }
  );
}

async function drain(db, queue) {
  const receipts = db.collection('ai_assist_feedback_receipts');
  for await (const receipt of receipts.find({ pendingDelivery: true }).batchSize(40))
    await enqueueVote(queue, receipts, receipt);
  for (let i = 0; i < 40; i++) {
    const now = new Date();
    const row = await queue.findOneAndUpdate(
      { due: { $lte: now } },
      { $set: { due: new Date(+now + 60000) } },
      { sort: { due: 1 }, returnDocument: 'after' }
    );
    if (!row) return;
    try {
      await website(
        row.kind === 'rating' ? 'ai-assist/archive/rating' : 'ai-assist/archive',
        row.event
      );
      await queue.deleteOne({ _id: row._id, version: row.version });
    } catch (error) {
      // A rating may arrive before its exchange. Its lease delays only that row.
      if (row.kind === 'rating' && error.statusCode === 409) continue;
      if (!error.statusCode || error.statusCode === 429 || error.statusCode >= 500) return 60000;
    }
  }
}

function wake(db, queue, changed = false) {
  const active = workers.get(db);
  if (active) {
    if (!changed || active.cooldown) return;
    if (!active.timer) {
      active.changed = true;
      return;
    }
    clearTimeout(active.timer);
  }
  const worker = { changed: false, timer: null, cooldown: false };
  workers.set(db, worker);
  async function run() {
    let delay;
    try {
      delay = await drain(db, queue);
      if (delay) worker.cooldown = true;
      else {
        const next = await queue.findOne({}, { sort: { due: 1 }, projection: { due: 1 } });
        if (worker.changed) delay = 50;
        else if (next) delay = Math.max(50, Math.min(60000, next.due - Date.now()));
      }
    } catch {
      worker.cooldown = true;
      delay = 60000;
    }
    if (delay === undefined) {
      workers.delete(db);
      return;
    }
    worker.timer = setTimeout(() => {
      workers.delete(db);
      wake(db, queue);
    }, delay);
    worker.timer.unref();
  }
  void run();
}

async function resume(req, res, next) {
  try {
    const db = await BaseModel.getDb();
    req.assistArchiveDb = db;
    wake(db, db.collection('ai_assist_archive_outbox'));
    next();
  } catch (error) {
    next(error);
  }
}

async function capture(req, res, next) {
  const q = req.body?.question;
  if (typeof q !== 'string' || !q.trim() || q.length > 1000) return next();
  const db = req.assistArchiveDb;
  const queue = db.collection('ai_assist_archive_outbox');
  if (!indexReady.has(db))
    indexReady.set(
      db,
      Promise.all([
        queue.createIndex({ due: 1 }),
        db
          .collection('ai_assist_feedback_receipts')
          .createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
        db
          .collection('ai_assist_feedback_receipts')
          .createIndex(
            { pendingDelivery: 1 },
            { partialFilterExpression: { pendingDelivery: true } }
          ),
      ]).catch((error) => {
        indexReady.delete(db);
        throw error;
      })
    );
  await indexReady.get(db);
  const s = scope(req),
    id = randomUUID(),
    at = new Date();
  const key = randomBytes(32).toString('hex');
  const conversation = /^[a-f\d]{24}$/i.test(req.body.conversation_id || '')
    ? req.body.conversation_id
    : new ObjectId().toString();
  req.body.conversation_id = conversation;
  req.assistExchangeId = id;
  const event = {
    id,
    at: at.toISOString(),
    question: q.trim(),
    answer: '',
    outcome: 'interrupted',
    conversation,
    feedbackHash: createHash('sha256').update(key).digest('hex'),
    shop: s.license,
    operator: s.user_id,
    outlet: s.branch_id,
    cloud: req.assistAccess.cloud,
    subscriptionState: req.assistAccess.state,
    platform: process.platform,
    context: reportedContext(req),
  };
  await queue.insertOne({ _id: id, event, version: 0, due: new Date(+at + 300000) });
  wake(db, queue, true);
  const json = res.json.bind(res);
  res.json = async (payload) => {
    res.json = json;
    const answer = String(payload?.data?.answer || payload?.message || '').slice(0, 20000);
    const outcome =
      res.statusCode === 403
        ? 'access_denied'
        : res.statusCode >= 400
          ? 'error'
          : /could not verify|no matching approved source/i.test(answer)
            ? 'unanswered'
            : 'answered';
    try {
      if (payload?.type === 'success' && payload.data?.answer) {
        const receipts = db.collection('ai_assist_feedback_receipts');
        await receipts.insertOne({
          _id: id,
          ...s,
          key,
          at,
          expires: new Date(+at + 30 * 86400000),
        });
        payload.data.exchange_id = id;
      }
      const offer = payload?.data?.cloud_offer;
      const citations = Array.isArray(payload?.data?.citations)
        ? payload.data.citations
            .slice(0, 3)
            .filter((row) => typeof row?.title === 'string' && row.title.trim())
            .map((row) => ({
              title: row.title.slice(0, 200),
              revision: String(row.revision || '').slice(0, 80),
            }))
        : [];
      const completed = {
        ...event,
        answer,
        outcome,
        intent: String(payload?.data?.intent || ''),
        ...(citations.length ? { citations } : {}),
        ...(payload?.type === 'success' && ['signup', 'renew'].includes(offer)
          ? { cloudOffer: offer }
          : {}),
      };
      await queue.updateOne(
        { _id: id },
        { $set: { event: completed, due: new Date(), version: 1 } },
        { upsert: true }
      );
      wake(db, queue, true);
      return json(payload);
    } catch (error) {
      return next(error);
    }
  };
  next();
}
async function rate(req, res) {
  const { rating, reason = '', note = '' } = req.body || {};
  if (
    !['helpful', 'not_helpful'].includes(rating) ||
    !['', 'incorrect', 'incomplete', 'operation_failed', 'unclear', 'other'].includes(reason) ||
    typeof note !== 'string' ||
    note.length > 500
  )
    return res
      .status(400)
      .json({ type: 'error', message: 'Choose a rating and keep comments under 500 characters.' });
  const db = await BaseModel.getDb(),
    receipts = db.collection('ai_assist_feedback_receipts');
  const filter = { _id: req.params.id, ...scope(req), expires: { $gt: new Date() } };
  const vote = { rating, reason, note: note.trim() };
  await receipts.updateOne(
    { ...filter, vote: { $exists: false } },
    { $set: { vote, votedAt: new Date(), pendingDelivery: true } }
  );
  const receipt = await receipts.findOne(filter);
  if (!receipt)
    return res
      .status(404)
      .json({ type: 'error', message: 'This exchange is unavailable for feedback.' });
  const queue = db.collection('ai_assist_archive_outbox');
  if (receipt.pendingDelivery || !receipt.votedAt) await enqueueVote(queue, receipts, receipt);
  wake(db, queue, true);
  res.json({ type: 'success', data: { rating: receipt.vote.rating } });
}
module.exports = {
  resume,
  capture,
  rate,
  resumeDatabase(db) {
    wake(db, db.collection('ai_assist_archive_outbox'));
  },
};
