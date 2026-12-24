'use strict';
const { ensureIndexOnce } = require('../db/ensure-index');

// The verified result and its completion event share one atomic proposal update.
// Recovery only copies that event. It cannot approve a review or call a POS writer.
async function deliver(db, id, event) {
  const audits = db.collection('ask_posnic_audit');
  // A recovered review can be re-finalized after the audit was already written.
  // Match the original event by scope and payload, preserving its first timestamp.
  const { at, ...identity } = event;
  const exact = { _id: id, ...identity, at: { $type: 'date' } };
  try {
    await audits.updateOne(exact, { $setOnInsert: { at } }, { upsert: true });
  } catch (error) {
    // Two workers may race on the unique ID, or the acknowledgement may be lost.
    // An event belonging to a different operation must never count as a match.
    if (!(await audits.findOne(exact, { projection: { _id: 1 } }))) throw error;
  }
  await db.collection('assist_proposals').updateOne(
    { _id: id, state: 'done', pendingAudit: event },
    // Restore the original TTL only once the exact event is durable.
    // Older rows without reviewExpires keep their existing expiry.
    // A separate revocation may have shortened the deadline in the meantime.
    [
      { $set: { expires: { $min: ['$expires', '$reviewExpires'] } } },
      { $unset: ['pendingAudit', 'auditDue', 'reviewExpires'] },
    ]
  );
}

async function flush(db, id, event) {
  if (!event) return true;
  try {
    await deliver(db, id, event);
    return true;
  } catch {
    console.warn('[AI Assist] Review saved. Completion audit pending.');
    return false;
  }
}

async function sweep(db, context) {
  const rows = db.collection('assist_proposals');
  const time = 'auditDue';
  await ensureIndexOnce(
    rows,
    { [time]: 1 },
    {
      name: 'assist_pending_completion',
      partialFilterExpression: { [time]: { $exists: true } },
    }
  );
  const filter = { state: 'done', [time]: { $lte: new Date() } };
  if (context?.licenseId) filter['pendingAudit.license'] = String(context.licenseId);
  if (context?.branchId) filter['pendingAudit.branch_id'] = String(context.branchId);
  const pending = await rows
    .find(filter, { projection: { pendingAudit: 1, license: 1, branch_id: 1 } })
    .sort({ [time]: 1 })
    .limit(100)
    .toArray();
  let delivered = 0;
  for (const row of pending) {
    const event = row.pendingAudit;
    const valid =
      event?.event === 'assist_action_completed' &&
      event.detail?.proposal === String(row._id) &&
      event.license === String(row.license) &&
      event.branch_id === String(row.branch_id) &&
      event.user_id;
    if (valid && (await flush(db, row._id, event))) {
      delivered++;
    } else {
      // A failed batch must not starve later reviews. Once access expires
      // keep only the audit envelope, never the contact form or session.
      const now = new Date();
      await rows.updateOne(
        { _id: row._id, state: 'done', pendingAudit: event, auditDue: { $exists: true } },
        [
          { $set: { auditDue: new Date(now.getTime() + 60000) } },
          {
            $replaceWith: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $type: '$reviewExpires' }, 'date'] },
                    { $lte: ['$reviewExpires', now] },
                  ],
                },
                {
                  _id: '$_id',
                  state: '$state',
                  license: '$license',
                  branch_id: '$branch_id',
                  pendingAudit: '$pendingAudit',
                  auditDue: '$auditDue',
                  reviewExpires: '$reviewExpires',
                },
                '$$ROOT',
              ],
            },
          },
        ]
      );
    }
  }
  return delivered;
}
module.exports = { flush, sweep };
