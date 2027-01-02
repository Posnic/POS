'use strict';

// Local-only, scoped to a prepared device revision. Do not upload this queue as business data.
module.exports = async function cached(sync, req, bound, key, session, actor) {
  const { deviceId, tenantDb, revision } = bound;
  // A recovered reply from the previous computer can have the same
  // register and revision. Reuse a legacy row only if its full scope matches.
  const legacy = '__counter:' + revision + ':' + key;
  const id = '__counter:' + JSON.stringify([tenantDb, deviceId, revision, key]);
  const scope = {
    type: 'counter-v1',
    tenantDb,
    deviceId,
    revision,
    key,
  };
  const now = Date.now();
  const row = await sync.findOne({ ...scope, _id: { $in: [id, legacy] } });
  scope._id = row?._id ?? id;
  if (!(row?.activeUntil instanceof Date) || row.activeUntil.getTime() < now + 60000) {
    await sync.updateOne(
      scope,
      { $set: { activeUntil: new Date(now + 120000) }, $setOnInsert: { responses: [] } },
      { upsert: true }
    );
  }
  const at = row?.fetchedAt?.getTime();
  if (!at || at > now + 300000 || now - at > 86400000 || !Array.isArray(row.messages)) return null;
  const messages = row.messages.map((m) => ({
    ...m,
    queued: row.responses.some((r) => r.id === m.id),
  }));
  if (req.method === 'POST') {
    const { id, action } = req.body || {};
    const m = messages.find((v) => v.id === id);
    if (
      !m ||
      m.acknowledgedAt ||
      m.queued ||
      req.body.session !== session ||
      !['acknowledge', 'close'].includes(action) ||
      (action === 'close' && m.closedAt)
    )
      return null;
    // Sync may refresh unchanged messages, or publish two updates in one
    // millisecond. Compare the actual message and action at the write.
    const writeTime = Date.now();
    const saved = await sync.updateOne(
      {
        ...scope,
        fetchedAt: {
          $gte: new Date(writeTime - 86400000),
          $lte: new Date(writeTime + 300000),
        },
        messages: {
          $elemMatch: {
            id,
            text: m.text,
            createdAt: m.createdAt,
            acknowledgedAt: null,
            ...(action === 'close' ? { closedAt: null } : {}),
          },
        },
        'responses.id': { $ne: id },
        'responses.99': { $exists: false },
      },
      { $push: { responses: { id, action, session, actor } } }
    );
    return { queued: saved.modifiedCount === 1 };
  }
  if (req.query?.session !== undefined && req.query.session !== session) return null;
  const unanswered = (m) => !m.queued && !m.closedAt && !m.acknowledgedAt;
  if (req.query?.pending === '1')
    return {
      session,
      pending: messages.filter(unanswered).length,
    };
  const before = req.query?.before;
  if (before !== undefined && (typeof before !== 'string' || !/^[a-f0-9]{24}$/.test(before)))
    return null;
  const selected = req.query?.unanswered === '1' ? messages.filter(unanswered) : messages;
  const page = before ? selected.filter((m) => m.id < before) : selected;
  return {
    session,
    asOf: at,
    canFilter: true,
    next: page.length > 20 ? page[19].id : null,
    messages: page.slice(0, 20),
  };
};
