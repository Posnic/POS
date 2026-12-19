'use strict';
const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const acl = require('../utils/messaging-access');
const id = (value) => {
  if (!/^[a-f0-9]{24}$/i.test(String(value))) throw new Error('Select a valid branch');
  return new ObjectId(String(value));
};
function cleanBirthday(value) {
  if (!value || typeof value.enabled !== 'boolean')
    throw new Error('Choose whether birthday messages are enabled');
  const message = String(value.message || '').trim();
  if (message.length > 1000 || (value.enabled && !message))
    throw new Error('Enter a birthday message of up to 1000 characters');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time || ''))
    throw new Error('Choose a valid sending time');
  return { enabled: value.enabled, message, time: value.time };
}
async function handle(req, res) {
  try {
    const db = await BaseModel.getDb();
    const branchId = id(
      req.tenantContext?.branchId || req.user?.branch_id || BaseModel.currentBranch
    );
    const license = id(req.tenantContext?.licenseId || req.user?.license || BaseModel.license);
    const query = { _id: branchId, license };
    const branch = await db.collection('branches').findOne(query);
    if (!branch) return res.status(404).json({ type: 'error', message: 'Branch not found' });
    const settingsQuery = { license, branch_id: branchId };
    if (req.method === 'PUT') {
      const input = req.body || {};
      // Check all grants and validation before writing the schedule.
      if (!acl.allowed(req.user, 'manage_settings'))
        return res.status(403).json({ type: 'error', message: 'Settings permission required' });
      const birthday = cleanBirthday(input.birthday);
      if (
        birthday &&
        (!acl.allowed(req.user, 'manage_automation') ||
          !acl.allowed(req.user, 'send_whatsapp') ||
          !acl.allowed(req.user, 'send_bulk'))
      )
        return res
          .status(403)
          .json({ type: 'error', message: 'Birthday sending permission required' });
      if (birthday?.enabled) {
        if (!branch.time_zone)
          throw new Error('Set the branch time zone before enabling birthday messages');
        new Intl.DateTimeFormat('en', { timeZone: branch.time_zone }).format(new Date());
      }
      if (birthday)
        await db.collection('messaging_settings').updateOne(
          settingsQuery,
          {
            $set: {
              birthday: { ...birthday, user_id: id(req.user._id) },
              updated_date: new Date(),
            },
            $setOnInsert: settingsQuery,
          },
          { upsert: true }
        );
    }
    const data = {
      timezone: branch.time_zone || '',
    };
    if (acl.allowed(req.user, 'manage_automation')) {
      const settings = await db.collection('messaging_settings').findOne(settingsQuery);
      data.birthday = settings?.birthday
        ? { ...settings.birthday }
        : {
            enabled: false,
            time: '09:00',
            message: 'Happy birthday, {name}! Best wishes from our team.',
          };
      delete data.birthday.user_id;
      data.birthday_recent = await db
        .collection('campaign_sends')
        .find({ ...settingsQuery, kind: 'birthday' })
        .project({ customer_name: 1, birthday_day: 1, status: 1 })
        .sort({ created_date: -1 })
        .limit(20)
        .toArray();
    }
    return res.json({ type: 'success', data });
  } catch (error) {
    return res.status(400).json({ type: 'error', message: error.message });
  }
}
module.exports = { cleanBirthday, handle };
