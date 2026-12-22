'use strict';

const { ObjectId } = require('mongodb');
const { AUDIT_EVENTS: E } = require('../constants/audit.constants');

const rules = new Map([
  [E.PRICE_OVERRIDE, ['Price overrides', 3]],
  [E.SALE_VOID, ['Voids', 3]],
  [E.SALE_REFUND, ['Refunds', 3]],
  [E.ACCESS_DENIED, ['Denied actions', 3]],
  [E.ROLE_CHANGE, ['Role changes', 1]],
  [E.PERMISSION_CHANGE, ['Permission changes', 1]],
]);
const summary =
  'Review three or more price overrides, voids, refunds or denied actions of the same type per employee per day, plus every role or permission change. Sent only to your account email.';

function matches(text) {
  return (
    /\b(?:staff|employees?|cashiers?|operators?|team)\b/i.test(text) &&
    /\b(?:unusual|suspicious|irregular|abnormal|atypical|anomal(?:y|ies|ous))\b/i.test(text) &&
    /\b(?:activit(?:y|ies)|behaviou?r|actions?|events?|patterns?|anomalies)\b/i.test(text)
  );
}

async function read(req, scope, period) {
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const date = { $lte: new Date(Math.min(Date.now(), +new Date(scope.to))) };
  if (scope.from) date.$gte = new Date(scope.from);
  const data = await req.db
    .collection('audit_log')
    .aggregate(
      [
        { $match: { license, branch_id, at: date, event: { $in: [...rules.keys()] } } },
        {
          $group: {
            _id: {
              day: { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: scope.timezone } },
              who: {
                $convert: { input: '$actor_user_id', to: 'objectId', onError: null, onNull: null },
              },
              event: '$event',
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { '_id.day': -1, count: -1, '_id.who': 1, '_id.event': 1 } },
        { $limit: 5001 },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  if (data.length > 5000)
    throw new Error('Choose a shorter period for this staff activity review.');
  const ids = [...new Set(data.filter((r) => r._id.who).map((r) => String(r._id.who)))];
  const users = await req.db
    .collection('users')
    .find(
      {
        license,
        'branch_access.branch_id': { $in: [branch_id, String(branch_id)] },
        _id: { $in: ids.map((id) => new ObjectId(id)) },
      },
      { projection: { username: 1 } }
    )
    .toArray();
  const names = new Map(users.map((u) => [String(u._id), u.username || 'Unnamed']));
  const flagged = new Set(),
    rows = [];
  let skipped = 0;
  for (const {
    _id: { day, who, event },
    count,
  } of data) {
    const id = String(who);
    if (!names.has(id)) {
      skipped += count;
      continue;
    }
    const [label, threshold] = rules.get(event);
    if (count >= threshold) {
      flagged.add(id);
      rows.push([day, names.get(id), label, String(count), String(threshold)]);
    }
  }
  const answer =
    (rows.length
      ? rows.length +
        (rows.length === 1 ? ' flag' : ' flags') +
        ' for ' +
        flagged.size +
        (flagged.size === 1 ? ' employee' : ' employees')
      : 'No employee activity met the review thresholds') +
    ' at ' +
    scope.outlet +
    ' for ' +
    String(period).replace(/_/g, ' ') +
    '.' +
    (skipped
      ? ' Excluded ' +
        skipped +
        (skipped === 1 ? ' event' : ' events') +
        ' without a current outlet assignment.'
      : '');
  const note =
    'Counts use ' +
    scope.timezone +
    '. Check the audit log before drawing conclusions. Flags alone do not establish misconduct.';
  return {
    scope,
    answer,
    employee_ids: [...flagged],
    metrics: [],
    presentation: {
      version: 1,
      title: 'Employee activity review',
      layout: 'visitHistory',
      paginate: true,
      columns: ['Local day', 'Employee', 'Event', 'Count', 'Threshold'],
      rows,
      note,
    },
  };
}
module.exports = { matches, read, summary };
