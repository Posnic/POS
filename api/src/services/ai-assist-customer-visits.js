'use strict';

const moment = require('moment-timezone');
const { allowed } = require('../utils/mobile-pos-access');
const segments = require('./ai-assist-customer-segments');
const { postedSales } = require('../helpers/reportable-sales');
const { customerFilter } = require('./ai-assist-largest-bill');

function canRead(req) {
  return (
    req.user?.access?.customer?.read !== false &&
    req.user?.access?.sales?.read !== false &&
    allowed(req.user, 'customer', 'read') &&
    allowed(req.user, 'sales', 'read') &&
    req.user.access?.report?.read === true &&
    !req.user.access?.sales?.session_filter
  );
}

const repeatFollow =
  /^(?:who (?:were|are) (?:they|those customers|the repeat buyers)|(?:show|list|name)(?: me)? (?:them|their names|those buyers|these customers))(?: please)?[?.!]*$/i;

// Refine only an existing report. A same-day-only customer has several
// eligible bills but visited on just one outlet-local date in the interval.
const groups = {
  all: 'All repeat buyers',
  separate: 'Bought on separate days',
  same: 'Same day only',
};
function repeatGroup(text) {
  const q = text
    .trim()
    .replace(/[?.!]+$/, '')
    .trim();
  if (/^(?:show |list )?(?:all repeat buyers|all of them|all repeat customers)$/i.test(q))
    return 'all';
  if (
    /^(?:(?:show|list|only|just|me|the|those|ones|who|people|customers|buyers|they|which|of|them|came back|bought|purchased|visited|on|were|shopped) )*(?:separate|different|multiple) (?:shopping )?days(?: only)?$/i.test(
      q
    )
  )
    return 'separate';
  if (
    /^(?:(?:show|list|only|just|me|the|those|ones|who|people|customers|buyers|they|which|of|them|bought|purchased|visited|on|were|shopped) )*same[ -]day(?: buyers)?(?: only)?$/i.test(
      q
    )
  )
    return 'same';
}
function groupOptions(active, repeat, separate) {
  return Object.keys(groups)
    .filter(
      (key) =>
        key !== active &&
        (repeat === undefined ||
          (key === 'all' ? repeat : key === 'separate' ? separate : repeat - separate) > 0)
    )
    .map((key) => groups[key]);
}

function visitIntent(question) {
  if (
    !/\b(?:customers|shoppers|clients|buyers)\b/i.test(question) ||
    /\b(?:send|message|remind|delete|disable|remove|merge|email|create|discount|pay|owe|balance|spend|spent|top|loyalty|why|how to)\b/i.test(
      question
    )
  )
    return;
  if (
    /\b(?:inactive|dormant|lapsed|stopped (?:visiting|buying)|(?:haven['’]?t|have not|did not|didn['’]?t|not) (?:visited|returned|bought|shopped|purchased))\b/i.test(
      question
    )
  )
    return 'lapsed_customers';
  if (
    segments.matches(question) &&
    /\b(?:list|who (?:are|were)|show (?:me )?(?:the )?repeat|names of|identify)\b/i.test(
      question
    ) &&
    !/\b(?:count|number|how many|versus|vs|compare|breakdown|segments?)\b/i.test(question)
  )
    return 'repeat_buyers';
  if (
    /\b(?:frequently returning|frequent|regular|returning|come back often|visit most often|(?:on |across )?(?:different|separate|multiple) (?:shopping )?days)\b/i.test(
      question
    )
  )
    return 'returning_customers';
}

function visitWindow(question, now, inactive) {
  question = require('./ask-posnic.service').normalizeCalendarPhrases(question);
  question = question.replace(
    /\b(?:on |across )?(?:different|separate|multiple) (?:shopping )?days\b/gi,
    ''
  );
  const calendar = question.match(/\b(this|current|last|previous)\s+(week|month|year)\b/i);
  if (calendar && !inactive) {
    const rest = question.replace(calendar[0], '');
    if (
      /\d|\b(?:days?|weeks?|months?|years?|today|yesterday|between|since|except|excluding|only|across|branches?|branch|outlets?|category|cash|card|upi|products?|bills?|times|least|before|after|compare|versus|vs|from|until|during the last)\b/i.test(
        rest
      )
    )
      return null;
    const unit = calendar[2].toLowerCase();
    const boundary =
      unit === 'week' ? now.clone().day(0).startOf('day') : now.clone().startOf(unit);
    if (/^(?:last|previous)$/i.test(calendar[1])) {
      return { from: boundary.clone().subtract(1, unit), to: boundary.clone().subtract(1, 'ms') };
    }
    return { from: boundary, to: now };
  }
  // A numeric lookback may be hyphenated, but never turn a range or a
  // fractional quantity into a shorter window.
  question = question.replace(/\b(\d+)[-‑](days?|weeks?|months?|years?)\b/gi, '$1 $2');
  const spans = [
    ...question.matchAll(
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a)\s+(days?|weeks?|months?|years?)\b/gi
    ),
  ];
  const words = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
  const amount = spans.length
    ? Number(spans[0][1]) || words.indexOf(spans[0][1].toLowerCase().replace(/^a$/, 'one'))
    : 3;
  const unit = spans[0]?.[2].toLowerCase().replace(/s$/, '') || 'month';
  const start = now.clone().startOf('day').subtract(amount, unit);
  const other = spans.reduce((s, m) => s.replace(m[0], ''), question);
  if (
    spans.length > 1 ||
    (!spans.length &&
      /\b(?:days|weeks|months|years|yesterday|recently|quarter|quarters)\b/i.test(other)) ||
    amount < 1 ||
    !start.isValid() ||
    start.isBefore(now.clone().subtract(5, 'years').startOf('day')) ||
    /\d|\b(?:day|week|month|year|today|yesterday|between|since|except|excluding|only|across|branch|outlets|category|cash|card|upi|product|bills?|times|least)\b/i.test(
      other
    )
  )
    return null;
  return { from: start, to: now, duration: amount + ' ' + unit + (amount === 1 ? '' : 's') };
}

async function read(req, intent, question, zone, selected) {
  const now = moment.tz(zone);
  const inactive = intent === 'lapsed_customers';
  const repeat = intent === 'repeat_buyers';
  const group = selected?.group || (repeat ? 'all' : 'separate');
  const singleDay = repeat && group === 'same';
  let range;
  if (repeat || (!inactive && selected?.group)) {
    // A drill-down inherits the exact server-saved bounds of the count.
    // A period change requests fresh bounds using the same calendar as sales.
    if (selected?.scope) {
      const { branch_id, from, to, timezone } = selected.scope;
      if (branch_id !== String(req.tenantContext.branchId) || timezone !== zone)
        return {
          answer: 'Run the customer report again in this outlet before opening the list.',
          metrics: [],
        };
      const start = moment.tz(from, zone),
        end = moment.tz(to, zone);
      if (
        from &&
        to &&
        start.isValid() &&
        end.isValid() &&
        !start.isAfter(end) &&
        end.diff(start, 'days') <= 366
      )
        range = { from: start, to: end };
    } else if (
      /^(?:today|yesterday|(?:last_)?(?:week|month|year))$/.test(selected?.period) &&
      !/\b(?:cash|card|upi|since|between|across|before|after|except|excluding|outlets?|branches|last \d+)\b/i.test(
        question
      )
    ) {
      const dates = require('./ask-posnic.service').dateRange(selected.period, zone);
      range = { from: moment.tz(dates.start_date, zone), to: moment.tz(dates.end_date, zone) };
    }
  } else range = visitWindow(question, now, inactive);
  if (!range)
    return {
      answer:
        (inactive
          ? 'Choose a single lookback of up to five years, such as 90 days.'
          : 'Choose this or last week, month or year, or a single lookback such as 90 days.') +
        ' This report covers all payment methods at the current outlet.',
      metrics: [],
    };
  const { from, to } = range;
  const { licenseId, branchId } = req.tenantContext;
  const filter = await customerFilter(req.tenantContext, {});
  const [data] = await req.db
    .collection('sales')
    .aggregate(
      [
        {
          $match: {
            license: licenseId,
            branch_id: branchId,
            ...postedSales(),
            date: { $lte: to.toDate(), ...(inactive ? {} : { $gte: from.toDate() }) },
          },
        },
        {
          $group: {
            _id: {
              person: segments.buyer(),
              day: { $dateToString: { date: '$date', timezone: zone, format: '%Y-%m-%d' } },
            },
            bills: { $sum: 1 },
          },
        },
        { $match: { '_id.person': { $ne: null } } },
        {
          $group: {
            _id: '$_id.person',
            days: { $sum: 1 },
            last: { $max: '$_id.day' },
            bills: { $sum: '$bills' },
          },
        },
        {
          $match: inactive
            ? { last: { $lt: from.format('YYYY-MM-DD') } }
            : repeat
              ? { bills: { $gte: 2 }, ...(singleDay ? { days: 1 } : {}) }
              : { days: { $gte: 2 } },
        },
        {
          $lookup: {
            from: 'customers',
            localField: '_id',
            foreignField: '_id',
            pipeline: [{ $match: filter }, { $project: { name: 1 } }],
            as: 'account',
          },
        },
        { $unwind: '$account' },
        {
          $match: {
            'account.name': {
              $type: 'string',
              $not: /^\s*(?:walk[- ]?in(?:[- ]customer)?|guest)?\s*$/i,
            },
          },
        },
        {
          $facet: {
            count: [{ $group: { _id: null, value: { $sum: 1 }, bills: { $sum: '$bills' } } }],
            rows: [
              { $sort: inactive ? { last: 1, _id: 1 } : { days: -1, last: -1, _id: 1 } },
              { $limit: 500 },
            ],
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: 15000 }
    )
    .toArray();
  const count = data.count[0]?.value || 0;
  const start = from.format('YYYY-MM-DD');
  const title = inactive
    ? 'Inactive customers'
    : singleDay
      ? 'Same-day repeat buyers'
      : repeat
        ? 'Repeat buyers'
        : 'Returning customers';
  const answer =
    count +
    ' ' +
    (count === 1 ? 'customer' : 'customers') +
    (inactive
      ? ' with earlier purchases and none since '
      : singleDay
        ? ' with two or more bills on just one shopping day from '
        : repeat
          ? ' with at least two bills from '
          : ' with purchases on at least two separate days from ') +
    start +
    (inactive ? '' : ' through ' + to.format('YYYY-MM-DD')) +
    '.';
  return {
    answer,
    summary: answer,
    ...(inactive
      ? {
          inactivity_window: range.duration,
          suggestions: ['30 days', '90 days', '3 months', '6 months']
            .filter((span) => span !== range.duration)
            .slice(0, 3)
            .map((span) => 'Show inactive customers for ' + span),
        }
      : {}),
    metrics: [],
    ...(repeat || selected?.group
      ? { period: selected.period, suggestions: groupOptions(group) }
      : {}),
    customer_ids: data.rows.map((r) => String(r._id)),
    scope: {
      ...(repeat || selected?.group ? { repeatGroup: group } : {}),
      branch_id: String(branchId),
      from: from.toISOString(),
      to: to.toISOString(),
      timezone: zone,
    },
    presentation: {
      version: 1,
      title,
      paginate: true,
      layout: 'visitHistory',
      columns: ['Customer', 'Last purchase', 'Shopping days', 'Bills'],
      rows: data.rows.map((r) => [r.account.name, r.last, r.days, r.bills]),
      stats: repeat
        ? [
            ['Repeat buyers', count],
            ['Bills', data.count[0]?.bills || 0],
          ]
        : [
            ['Customers', count],
            [inactive ? 'No purchases since' : 'From', start],
            ...(inactive ? [] : [['Through', to.format('YYYY-MM-DD')]]),
          ],
      note:
        (count > 500 ? 'Showing the first 500. ' : '') +
        (inactive ? 'Days and bills cover all earlier purchases. ' : '') +
        (repeat
          ? (singleDay
              ? 'Customers who also bought on another day are excluded. '
              : 'Two bills on the same day qualify. ') +
            'Only visible customer accounts are listed. '
          : '') +
        'Each outlet calendar day counts once. Walk-ins, cancellations and fully returned bills are excluded.',
    },
  };
}

module.exports = { canRead, visitIntent, read, repeatFollow, repeatGroup, groupOptions };
