'use strict';

const platform = require('./ask-posnic-platform.service');
const { moduleAccessAllowed } = require('../utils/access-resolver');

// A setup guide is available only while starting a task. Review and confirmation
// still reject missing prerequisites, including changes after a preview.
function requirePromotionZone(zone) {
  if (typeof zone !== 'string' || !zone || !require('moment-timezone').tz.zone(zone))
    throw Object.assign(new Error('Set the outlet time zone before scheduling a promotion.'), {
      statusCode: 400,
      code: 'PROMOTION_ZONE_REQUIRED',
    });
}

async function guide(req, question, setting) {
  const inventory = setting === 'inventory';
  const moduleName = inventory ? 'setting' : 'branch';
  const canEdit = ['read', 'write'].every((verb) =>
    moduleAccessAllowed(req.user, moduleName, verb)
  );
  const action = inventory
    ? 'open Core Settings → Inventory, turn on Track Inventory and save'
    : 'open Branches / Outlet, edit the current outlet, select its time zone and save';
  const reason = inventory
    ? 'Stock tracking is off. No goods were received.'
    : 'I need the outlet’s local time to schedule this offer. No promotion was created.';
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = {
    intent: 'setup_required',
    setting,
    conversation_id,
    ...(canEdit ? { page: inventory ? 'settings/general' : 'branches' } : {}),
    answer:
      reason +
      ' ' +
      (canEdit ? 'Please ' : 'Ask an administrator to ') +
      action +
      '. Then send your request again.',
  };
  if (conversation_id) await platform.saveMessage(req, conversation_id, 'assistant', data);
  return data;
}

module.exports = { requirePromotionZone, guide };
