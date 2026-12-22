'use strict';

const moment = require('moment-timezone');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const { customerTotals } = require('./ai-assist-customer-ranking');

function intentFrom(question) {
  if (
    !/\b(?:customers?|shoppers?|buyers?|clients?)\b/i.test(question) ||
    /\b(?:send|contact|email|delete|enrol|assign|apply|campaign|coupon|loyalty|discount)\b/i.test(
      question
    )
  )
    return;
  if (/\b(?:retention|win back|at risk of leaving)\b/i.test(question)) return 'customer_retention';
  if (
    /\b(?:segment|segments|group|grouping|classify)\b/i.test(question) &&
    /\b(?:purchasing behavio[u]?r|buying patterns?|spending|spend changes?|purchase behavio[u]?r)\b/i.test(
      question
    )
  )
    return 'customer_spending_segments';
  if (
    /\b(?:spend|spent|spending|purchases|buying|sales)\b/i.test(question) &&
    /\b(?:less|down|declin\w*|dropp\w*|decreas\w*|fell|fallen|shrunk|reduced)\b/i.test(question)
  )
    return 'customer_decline';
}

// Compare civil times, including daylight saving transitions and unequal month lengths.
function windows(period, zone, at = new Date()) {
  const now = moment.tz(at, zone);
  const unit = period.replace(/^last_/, '');
  const complete = period.startsWith('last_');
  const boundary = unit === 'week' ? now.clone().day(0).startOf('day') : now.clone().startOf(unit);
  const current = complete ? boundary.clone().subtract(1, unit) : boundary;
  const prior = current.clone().subtract(1, unit);
  const end = complete ? boundary : now;
  const priorEnd = complete ? current : now.clone().subtract(1, unit);
  if (!complete && priorEnd.date() !== now.date() && unit !== 'week') {
    // There is no equivalent prior date. Compare the common full days only.
    end.set({ date: priorEnd.date(), hour: 0, minute: 0, second: 0, millisecond: 0 }).add(1, 'day');
    priorEnd.startOf('day').add(1, 'day');
  }
  return [prior, priorEnd, current, end];
}

async function read(req, intent, question, zone, requested) {
  const assistant = require('./ask-posnic.service');
  const period = assistant.periodFrom(question, requested, 'last_month');
  if (
    !/^(?:last_)?(?:week|month|year)$/.test(period) ||
    /\d|\b(?:lifetime|all time|quarter|months|weeks|years|days|since|between|excluding|except|only|cash|card|credit|upi|outlets|branch|across|employee|item|product|category|yesterday|today|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(
      question
    )
  )
    return {
      answer:
        'Choose this or last week, month or year. I compare outlet sales across all payment methods with the preceding period.',
      metrics: [],
    };
  const [prior, priorEnd, current, end] = windows(period, zone);
  const { licenseId, branchId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw new Error('Outlet unavailable.');
  const home = policy(branch);
  const filter = await require('./ai-assist-largest-bill').customerFilter(req.tenantContext, {});
  const all = intent === 'customer_spending_segments';
  const retention = intent === 'customer_retention';
  const earlier = { $lt: ['$date', current.toDate()] };
  const [data] = await req.db
    .collection('sales')
    .aggregate(
      [
        ...customerTotals(
          {
            licenseId,
            branchId,
            date: { $gte: prior.toDate(), $lt: end.toDate() },
            home,
            filter,
            windows: [{ date: { $lt: priorEnd.toDate() } }, { date: { $gte: current.toDate() } }],
          },
          {
            before: { $sum: { $cond: [earlier, '$amount', 0] } },
            after: { $sum: { $cond: [earlier, 0, '$amount'] } },
            bills: { $sum: { $cond: [earlier, 0, 1] } },
            previousBills: { $sum: { $cond: [earlier, 1, 0] } },
          }
        ),
        { $set: { drop: { $subtract: ['$before', '$after'] } } },
        {
          $facet: {
            invalid: [{ $match: { invalid: { $gt: 0 } } }, { $limit: 1 }],
            rows: [
              ...(all ? [] : [{ $match: { drop: { $gt: 0 } } }]),
              { $sort: { '_id.currency': 1, drop: -1, 'account.name': 1, '_id.person': 1 } },
              { $limit: 501 },
            ],
          },
        },
      ],
      { maxTimeMS: 15000, allowDiskUse: true }
    )
    .toArray();
  if (data.invalid.length)
    return {
      answer: 'Check invalid customer receipt totals in Sales History before comparing spending.',
      metrics: [],
    };
  if (data.rows.length > 500)
    return {
      answer: 'More than 500 matching rows. Choose a shorter period to review customers.',
      metrics: [],
    };
  const ids = [],
    rows = [];
  for (const row of data.rows) {
    const code = row._id.currency;
    const setting = policy({
      currencyCode: code,
      currencyDigits: row.digits ?? (code === home.currencyCode ? home.currencyDigits : undefined),
    });
    const [before, after] = [row.before, row.after].map((n) => toMinor(String(n), setting));
    if (!all && before <= after) continue;
    const display = (n) => fromMinor(n, setting).toFixed(setting.currencyDigits);
    const status = !row.bills
      ? 'No purchases'
      : !row.previousBills
        ? 'Current only'
        : before > after
          ? 'Lower'
          : before < after
            ? 'Higher'
            : 'Stable';
    const advice = !row.bills
      ? 'Review previous purchases'
      : row.bills < row.previousBills
        ? 'Check bill frequency'
        : 'Review basket size';
    rows.push([
      row.account.name,
      code,
      display(before),
      display(after),
      display(after - before),
      status,
      ...(retention ? [advice, row.previousBills + ' → ' + row.bills] : []),
    ]);
    ids.push(String(row._id.person));
  }
  const range = (start, stop) => {
    if (!period.startsWith('last_'))
      return start.format('D MMM YYYY') + ' to ' + stop.format('D MMM HH:mm');
    if (period === 'last_month') return start.format('MMMM YYYY');
    if (period === 'last_year') return start.format('YYYY');
    return (
      start.format('D MMM YYYY') + ' – ' + stop.clone().subtract(1, 'day').format('D MMM YYYY')
    );
  };
  const title = all
    ? 'Customer spending segments'
    : retention
      ? 'Customer retention opportunities'
      : 'Customers spending less';
  const count = new Set(ids).size;
  const answer =
    title +
    ' · ' +
    count +
    (count === 1 ? ' customer' : ' customers') +
    (count < ids.length ? ' across ' + rows.length + ' currency rows' : '') +
    '.';
  return {
    answer,
    summary: answer,
    period,
    customer_ids: ids,
    metrics: [],
    scope: {
      branch_id: String(branchId),
      timezone: zone,
      from: prior.toISOString(),
      prior_end: priorEnd.toISOString(),
      current_start: current.toISOString(),
      to: end.toISOString(),
    },
    presentation: {
      version: 1,
      title,
      layout: 'visitHistory',
      paginate: true,
      customerIds: ids,
      columns: [
        'Customer',
        'Currency',
        'Previous',
        'Current',
        'Change',
        'Pattern',
        ...(retention ? ['Review', 'Bills before → now'] : []),
      ],
      rows,
      stats: [
        ['Previous', range(prior, priorEnd)],
        ['Current', range(current, end)],
      ],
      note:
        (period.startsWith('last_') ? '' : 'End times are exclusive. ') +
        'Sales include remaining amounts after partial returns. Each currency is compared independently.' +
        (retention
          ? ' Review suggestions before contacting customers. No messages sent.'
          : all
            ? ' These groups are for review. Customer records are unchanged.'
            : ''),
    },
  };
}

module.exports = { intentFrom, windows, read };
