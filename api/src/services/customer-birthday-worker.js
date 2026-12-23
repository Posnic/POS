'use strict';
const crypto = require('node:crypto');
const { runWithTenant } = require('../db/tenant-context');
const { runWithRequestContext } = require('../utils/request-context');
const acl = require('../utils/messaging-access');
const { withBranchScope } = require('./branch-scope');
function localDate(now, timezone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    suffix: `${parts.month}-${parts.day}`,
  };
}
function journalId(license, branch, customer, day) {
  return (
    'birthday:' +
    crypto
      .createHash('sha256')
      .update([license, branch, customer, day].map(String).join(':'))
      .digest('hex')
  );
}
const cursors = new WeakMap();
async function drain(db, { now = new Date(), send, limit = 5 } = {}) {
  let remaining = Math.max(1, Math.min(20, limit));
  const query = { 'birthday.enabled': true, whatsapp_enabled: true };
  if (cursors.get(db)) query._id = { $gt: cursors.get(db) };
  const settings = await db
    .collection('messaging_settings')
    .find(query)
    .sort({ _id: 1 })
    .limit(100)
    .toArray();
  if (!settings.length) {
    cursors.delete(db);
    return;
  }
  for (const setting of settings) {
    if (!remaining) return;
    cursors.set(db, setting._id);
    try {
      const branch = await db.collection('branches').findOne({
        _id: setting.branch_id,
        license: setting.license,
        del_status: { $nin: [1, '1', true] },
      });
      if (!branch?.time_zone || branch.module_messaging_enable === false) continue;
      const date = localDate(now, branch.time_zone);
      if (date.time < setting.birthday.time) continue;
      const actor = await db
        .collection('users')
        .findOne({ _id: setting.birthday.user_id, license: setting.license });
      if (
        !actor ||
        actor.activate === false ||
        actor.disabled ||
        actor.isActive === false ||
        !['manage_automation', 'send_whatsapp', 'send_bulk'].every((a) => acl.allowed(actor, a)) ||
        (!(actor.branch_access || []).some((b) => String(b.branch_id) === String(branch._id)) &&
          String(actor.branch_id) !== String(branch._id))
      )
        continue;
      if (
        !send &&
        setting.whatsapp_mode !== 'cloud' &&
        setting.whatsapp_transport !== 'connector'
      ) {
        const device = setting.whatsapp_device_id || branch.whatsapp_device_id;
        if (
          !device ||
          require('./whatsapp.service').getConnectionStatus(device, branch._id) !== 'connected'
        )
          continue;
      }
      const state = setting.birthday_progress || {};
      if (state.day === date.day && state.done) continue;
      const query = withBranchScope(
        {
          license: setting.license,
          is_deleted: { $ne: true },
          date_of_birth: { $regex: '^\\d{4}-' + date.suffix + '$' },
          'preferences.whatsappNotifications': { $ne: false },
        },
        branch._id
      );
      if (state.day === date.day && state.after) query._id = { $gt: state.after };
      const batch = remaining;
      const customers = await db
        .collection('customers')
        .find(query)
        .sort({ _id: 1 })
        .limit(batch)
        .toArray();
      remaining -= customers.length;
      for (const customer of customers) {
        if (!String(customer.phone || '').trim()) continue;
        const key = journalId(setting.license, branch._id, customer._id, date.day);
        const journal = db.collection('campaign_sends');
        try {
          // Claim BEFORE dispatch. An uncertain/crashed submission is never automatically resent.
          await journal.insertOne({
            _id: key,
            kind: 'birthday',
            license: setting.license,
            branch_id: branch._id,
            customer_id: customer._id,
            customer_name: customer.name || '',
            birthday_day: date.day,
            channel: 'whatsapp',
            status: 'pending',
            created_date: now,
          });
        } catch (error) {
          if (error.code === 11000) continue;
          throw error;
        }
        let result;
        try {
          const message = setting.birthday.message.replace(/\{name\}/g, () => customer.name || '');
          result = await runWithTenant({ db }, () =>
            runWithRequestContext({ license: setting.license, currentBranch: branch._id }, () =>
              send
                ? send(branch._id, customer.phone, message)
                : new (require('./messaging.service'))().sendWhatsapp(
                    branch._id,
                    customer.phone,
                    message,
                    { purpose: 'Birthday greeting', idempotencyKey: key }
                  )
            )
          );
        } catch (_) {
          result = { ok: false, uncertain: true };
        }
        await journal.updateOne(
          { _id: key },
          {
            $set: {
              status: result?.ok
                ? result.queued
                  ? 'queued'
                  : 'accepted'
                : result?.uncertain
                  ? 'needs_review'
                  : 'failed',
              updated_date: new Date(),
            },
          }
        );
      }
      await db.collection('messaging_settings').updateOne(
        { _id: setting._id },
        {
          $set: {
            birthday_progress: {
              day: date.day,
              after: customers.at(-1)?._id || state.after || null,
              done: customers.length < batch,
            },
          },
        }
      );
    } catch (_) {
      /* Isolate an unavailable branch; retry without replaying claimed recipients. */
    }
  }
}
module.exports = { drain, localDate, journalId };
