'use strict';
const { createHash } = require('node:crypto');
const { authorizedScope } = require('./scope');
const { fail } = require('../../utils/branch-access');
const { calendarPeriod } = require('./period');
const { prepare } = require('./records');

async function report(req) {
  const { branch, branchId, license, scope, branchIds } = await authorizedScope(
    req,
    req.query.outlets === 'registration'
  );
  const { from, through } = req.query;
  for (const key of ['branch', 'branch_id', 'branchId', 'branch[]']) {
    if (req.query[key] != null && req.query[key] !== String(branchId))
      fail('Select the active branch.', 403);
  }
  if (!branch.time_zone) fail('Check branch timezone.');
  if (![from, through].every((v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)))
    fail('Choose a valid date range.');
  let period;
  try {
    period = calendarPeriod({ from, through, timezone: branch.time_zone });
  } catch {
    fail('Check the dates and branch timezone.');
  }
  if (period.endExclusive - period.start > 367 * 86400000) fail('Choose up to one year.');

  const range = { $gte: period.start, $lt: period.endExclusive };
  const records = {},
    sources = {};
  const cutoff = new Date();
  await Promise.all(
    Object.entries({ sales: 'sales', purchases: 'receivings', expenses: 'expenses' }).map(
      async ([key, collection]) => {
        const query = {
          license,
          branch_id: { $in: branchIds },
          $or: [{ date: range }, { date: { $not: { $type: 'date' } } }],
        };
        if (key !== 'expenses')
          query.$or.push(
            { 'items_return.returnArray.returnDate': range },
            {
              items_return: {
                $elemMatch: { 'returnArray.returnDate': { $not: { $type: 'date' } } },
              },
            },
            { 'tax_adjustments.date': range },
            { tax_adjustments: { $elemMatch: { date: { $not: { $type: 'date' } } } } }
          );
        try {
          records[key] = await req.db.collection(collection).find(query).sort({ _id: 1 }).toArray();
          // Successful local reads cannot prove every offline device has synced.
          sources[key] = { status: 'syncUnverified', watermark: cutoff.toISOString() };
          if (key !== 'expenses')
            sources[key === 'sales' ? 'salesAdjustments' : 'purchaseAdjustments'] = sources[key];
        } catch {
          records[key] = null;
        }
      }
    )
  );
  const result = prepare({ scope, period, records, sources });
  result.review = 'draft';
  result.softwareVersion = require('../../../package.json').version;
  result.sourceWarning =
    'Local reads only. Offline device sync, external adjustments and third-party records are unverified.';
  result.cutoff = cutoff.toISOString();
  result.fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        scope,
        period,
        result.schemaVersion,
        result.softwareVersion,
        result.registers,
        result.movements,
        result.exceptions,
        result.excluded,
      ])
    )
    .digest('hex');
  return result;
}
module.exports = { report };
