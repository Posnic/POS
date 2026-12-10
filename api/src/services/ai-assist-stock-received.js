'use strict';

const BaseModel = require('../models/base.model');
const receivings = require('../controllers/receivings.controller');
const platform = require('./ask-posnic-platform.service');
const { periodFrom } = require('./ask-posnic.service');
const { reportWindow } = require('./ai-assist-largest-bill');
const { branchTimezone } = require('../utils/date-preference');

function matches(question) {
  if (/\b(?:how (?:to|do|can|should)|returns?|refunds?|cash|payment|money|email)\b/i.test(question))
    return false;
  if (
    /^(?:please )?(?:add|mark|create|save|record|edit|update|delete|cancel|receive)\b/i.test(
      question.trim()
    )
  )
    return false;
  return (
    /\b(?:items?|stock|goods|inventory|products?|deliveries|shipments?)\b/i.test(question) &&
    /\b(?:received|arrive(?:d)?|delivered|came in)\b/i.test(question)
  );
}

function canRead(req) {
  return receivings.checkPermission('receiving', 'read', req.user);
}

async function answer(req, question, preferences) {
  if (!canRead(req) || !platform.capabilityAllowed(preferences, 'insights', req.user))
    throw Object.assign(new Error('Receiving read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const db = await BaseModel.getDb();
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const range = reportWindow(question, periodFrom(question), branchTimezone(branch), branch);
  const date = { $lte: range.end_date };
  if (range.start_date) date.$gte = range.start_date;
  const rows = await db
    .collection('stocklogs')
    .aggregate([
      {
        $match: {
          license: licenseId,
          branch_id: branchId,
          date,
          action: 'Add',
          process: { $in: ['Add Receiving', 'Receive Purchase'] },
        },
      },
      {
        $set: {
          quantity: { $convert: { input: '$item_quantity', to: 'double', onError: 0, onNull: 0 } },
        },
      },
      { $match: { quantity: { $gt: 0 } } },
      {
        $group: {
          _id: { $ifNull: ['$view_item_id', '$item_name'] },
          name: { $last: '$item_name' },
          quantity: { $sum: '$quantity' },
        },
      },
      { $sort: { quantity: -1, name: 1, _id: 1 } },
      { $limit: 51 },
    ])
    .toArray();
  const lines = rows
    .slice(0, 50)
    .map(
      (row) =>
        '\u2022 ' + (row.name || 'Unnamed item') + ' \u00d7 ' + Number(row.quantity.toFixed(3))
    );
  let answer = rows.length
    ? 'Stock received for ' + range.label + ' (tracked items):\n' + lines.join('\n')
    : 'No incoming items appear in the stock movement log for ' + range.label + '.';
  if (rows.length > 50) answer += '\nShowing the first 50 items.';
  if (branch.stock_management !== true)
    answer += '\nStock management is currently off. Check Receivings for purchase documents.';
  return {
    intent: 'stock_received',
    mode: 'direct',
    period: range.period,
    scope: { branch_id: String(branchId) },
    answer,
    link: '#/receivings',
  };
}

module.exports = { matches, canRead, answer };
