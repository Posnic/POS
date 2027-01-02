'use strict';
const moment = require('moment-timezone');
const { createHash } = require('node:crypto');
const { fail } = require('../../utils/branch-access');
const { paper, annual } = require('./returns');
const { importStatement, match, decision } = require('./statement');

async function prepareGst(req, read = require('./report').report) {
  const { month, statement, review, yearly = false } = req.body || {};
  const start = moment.utc(month, 'YYYY-MM', true);
  if (typeof month !== 'string' || !start.isValid() || start.year() < 2017 || start.year() > 9998)
    fail('Choose a reporting month.');
  const fetchMonth = (day) =>
    read({
      db: req.db,
      tenantContext: req.tenantContext,
      user: req.user,
      query: {
        from: day.format('YYYY-MM-01'),
        through: day.clone().endOf('month').format('YYYY-MM-DD'),
        outlets: req.query.outlets,
      },
    });
  const report = await fetchMonth(start);
  let result;
  try {
    result = paper(report);
  } catch {
    fail('Check registration, INR, timezone and document evidence.');
  }
  Object.assign(result, {
    disclaimer: 'Working paper only. No filing, posting or automatic credit.',
    choices: ['eligible', 'blocked', 'deferred', 'reversed'],
    fingerprint: report.fingerprint,
    cutoff: report.cutoff,
    coverage: report.coverage,
    excluded: report.excluded,
    sourceWarning: report.sourceWarning,
    scopeWarning:
      'Only authorised outlets in this selection are included. Check registration coverage before review.',
  });
  if (yearly === true) {
    if (review || statement) fail('Review statements separately for each month.');
    const year = start.year() - (start.month() < 3 ? 1 : 0);
    const summaries = [];
    for (let i = 0; i < 12; i++) {
      const day = moment.utc([year, 3, 1]).add(i, 'month');
      const r = day.isSame(start, 'month') ? report : await fetchMonth(day);
      const { scope, period, status, observedTotals, fingerprint, cutoff } = r;
      summaries.push({ scope, period, status, observedTotals, fingerprint, cutoff });
    }
    try {
      result.annual = { ...annual(summaries, year), months: summaries };
    } catch {
      fail('The reporting scope changed. Refresh the report.', 409);
    }
  }
  if (statement != null) {
    let matched;
    try {
      matched = match(report, importStatement(statement, report));
    } catch {
      fail('Check GSTR-2B format, size, registration and period.');
    }
    const batch = createHash('sha256')
      .update(JSON.stringify([report.scope, report.fingerprint, matched.statementHash]))
      .digest('hex');
    const history = req.db.collection('gst_statement_reviews');
    const filter = { license: report.scope.tenantId, batch };
    if (review) {
      if (review.batch !== batch) fail('Refresh the statement before review.', 409);
      let record;
      try {
        record = decision(matched, review.key, review.choice, review.reason, String(req.user._id));
      } catch {
        fail('Check the review decision, evidence and reason.');
      }
      // Append only. Neither a portal match nor a review posts to the books.
      // A confirmed decision must survive an immediate offline restart.
      await history.insertOne(
        {
          ...filter,
          ...record,
          scope: report.scope,
          period: report.period,
          fingerprint: report.fingerprint,
          at: new Date(),
        },
        { writeConcern: { j: true } }
      );
    }
    const events = await history.find(filter).sort({ at: 1, _id: 1 }).toArray();
    const byKey = new Map(matched.rows.map((row) => [row.key, row]));
    for (const event of events) {
      const row = byKey.get(event.key);
      if (row) row.decision = event.decision;
    }
    result.gstr2b = { ...matched, batch, events };
  } else if (review) fail('Select the original statement.');
  return result;
}
module.exports = { prepareGst };
