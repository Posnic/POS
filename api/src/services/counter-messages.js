'use strict';
const { ObjectId } = require('mongodb');
const { localRegister } = require('../utils/register-authority');
const { REGISTER_STATUS } = require('../constants/registers.constants');
const { getRequestDeviceId } = require('../utils/device-id.util');
const valid = (value) => /^[a-f0-9]{24}$/.test(String(value));

// Only the authenticated holder of one local, open register may read or respond.
module.exports = async function counterMessages(model, req) {
  const { validated, branchId, licenseId } = req.tenantContext || {};
  const actor = req.user?._id || req.user?.id;
  const db = process.env.POSNIC_COUNTER_MESSAGES_DB;
  if (
    !validated ||
    ![branchId, licenseId, actor].every(valid) ||
    !/^posnic_t_[a-z0-9_-]+$/.test(db || '')
  )
    return null;
  const sessions = await model.getCollection('cashregister');
  if (!process.env.POSNIC_MANAGED_PROFILE && sessions.dbName !== db) return null;
  const matches = await sessions
    .find(
      {
        ...localRegister,
        branch_id: new ObjectId(String(branchId)),
        license: new ObjectId(String(licenseId)),
        register_status: REGISTER_STATUS.OPENED,
        current_user_id: new ObjectId(String(actor)),
        lock_device_id: getRequestDeviceId(req),
      },
      { projection: { register_id: 1 } }
    )
    .limit(2)
    .toArray();
  if (matches.length !== 1 || !valid(matches[0].register_id)) return null;
  if (
    !(await require('../utils/managed-profile').registeredUser(
      model,
      branchId,
      matches[0].register_id,
      actor,
      licenseId
    ))
  )
    return null;
  const key = String(branchId) + '-' + String(matches[0].register_id);
  if (process.env.POSNIC_MANAGED_PROFILE) {
    const sync = await model.getCollection('_posnic_sync');
    const bound = await require('../utils/managed-profile').assignmentFor({
      collection: () => sync,
    });
    if (
      !bound ||
      bound.tenantDb !== db ||
      !bound.branches.includes(String(branchId)) ||
      !bound.registers?.some(
        (r) => r.branchId === String(branchId) && r.ids.includes(String(matches[0].register_id))
      )
    )
      return null;
    return require('./counter-cache')(sync, req, bound, key, String(matches[0]._id), String(actor));
  }
  const rows = await model.getCollection('counter_messages');
  if (rows.dbName !== db) return null;
  if (req.method === 'POST') {
    const { action, id, session } = req.body || {};
    if (action === 'deliver') {
      const { ids } = req.body;
      if (
        session !== String(matches[0]._id) ||
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 20 ||
        !ids.every((v) => typeof v === 'string' && valid(v))
      )
        return null;
      // Delivery is independent of a staff response. Preserve the first receipt.
      await rows.updateMany(
        {
          _id: { $in: ids.map((v) => new ObjectId(v)) },
          recipients: {
            $elemMatch: {
              key,
              deliveredAt: { $exists: false },
              acknowledgedAt: { $exists: false },
              closedAt: { $exists: false },
            },
          },
        },
        { $set: { 'recipients.$.deliveredAt': new Date() } },
        { maxTimeMS: 2000 }
      );
      return { received: true };
    }
    if (
      typeof id !== 'string' ||
      !valid(id) ||
      session !== String(matches[0]._id) ||
      !['acknowledge', 'close'].includes(action)
    )
      return null;
    const field = action === 'close' ? 'closed' : 'acknowledged';
    const target = { key, acknowledgedAt: { $exists: false } };
    if (field === 'closed') target.closedAt = { $exists: false };
    const result = await rows.updateOne(
      { _id: new ObjectId(id), recipients: { $elemMatch: target } },
      {
        $set: {
          ['recipients.$.' + field + 'At']: new Date(),
          ['recipients.$.' + field + 'By']: String(actor),
          ['recipients.$.' + field + 'Session']: session,
        },
      }
    );
    return { recorded: result.modifiedCount === 1 };
  }
  const session = String(matches[0]._id);
  if (req.query?.session !== undefined && req.query.session !== session) return null;
  const unanswered = {
    recipients: {
      $elemMatch: { key, acknowledgedAt: { $exists: false }, closedAt: { $exists: false } },
    },
  };
  if (req.query?.pending === '1') {
    // Count only this counter's unanswered entries. Never preload message text.
    const pending = await rows.countDocuments(unanswered, { limit: 100, maxTimeMS: 2000 });
    return { session, pending };
  }
  const query = req.query?.unanswered === '1' ? unanswered : { 'recipients.key': key };
  const before = req.query?.before;
  if (before !== undefined) {
    if (typeof before !== 'string' || !valid(before)) return null;
    query._id = { $lt: new ObjectId(before) };
  }
  const page = await rows
    .find(query, { projection: { text: 1, createdAt: 1, 'recipients.$': 1 } })
    .sort({ _id: -1 })
    .limit(21)
    .maxTimeMS(3000)
    .toArray();
  return {
    session,
    canFilter: true,
    next: page.length > 20 ? String(page[19]._id) : null,
    messages: page.slice(0, 20).map((r) => ({
      id: String(r._id),
      text: r.text,
      createdAt: r.createdAt,
      confirmDelivery: !(
        r.recipients[0].deliveredAt ||
        r.recipients[0].acknowledgedAt ||
        r.recipients[0].closedAt
      ),
      acknowledgedAt: r.recipients[0].acknowledgedAt,
      closedAt: r.recipients[0].closedAt,
    })),
  };
};
