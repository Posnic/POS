'use strict';

const { postedSales } = require('../helpers/reportable-sales');
const {
  recordedCode,
  receiptAmountExpression,
  invalidReceiptValue,
} = require('./ai-assist-recorded-sales');
const { policy, toMinor, fromMinor } = require('../utils/currency');

function matches(question) {
  return (
    /\b(?:customers?|buyers?|shoppers?|clients?|spenders?)\b/i.test(question) &&
    /\b(?:top|highest[ -]spending|highest lifetime value|lifetime (?:sales|value|spend|spending)|(?:rank|sort)\s+(?:(?:my|the)\s+)?(?:customers|shoppers|buyers|clients)\s+by (?:total )?(?:sales|spend|spending)|spent (?:the )?most|most valuable|biggest spenders?|highest spenders?|spend the most)\b/i.test(
      question
    ) &&
    !/\b(?:add|send|delete|pay|paid|refund|discount|loyalty|most frequent|visits?|orders?|items?|products?|by count|profit)\b/i.test(
      question
    )
  );
}

async function read(req, question, zone, requestedPeriod, priorLimit, breakdown = false) {
  const { customerFilter, reportWindow, reportQuantity } = require('./ai-assist-largest-bill');
  const assistant = require('./ask-posnic.service');
  const { licenseId, branchId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw new Error('Outlet unavailable.');
  const home = policy(branch);
  const top =
    /\btop\s+([+-]?\d+(?:\.\d+)?|[a-z-]+(?: [a-z-]+)?)\s+(?:customers?|shoppers?|clients?|buyers?|spenders?)\b/i.exec(
      question
    );
  const singular =
    /\b(?:top|most valuable|highest[ -]spending|biggest|highest)\s+(?:customer|shopper|client|buyer|spender)\b/i.test(
      question
    ) ||
    /\b(?:which|what) (?:customer|shopper|client|buyer)\b.*\b(?:spent (?:the )?most|highest lifetime value)\b/i.test(
      question
    );
  const limit = top ? reportQuantity(top[1].toLowerCase()) : (priorLimit ?? (singular ? 1 : 10));
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    /\b(?:past|last|previous)\s+\S+\s+(?:months?|years?)\b/i.test(question) ||
    /\b(?:cash|credit|card|upi|except|excluding|only|branches|outlets|across|category|employee|cashier|invoices?|visits?|profit|products?|items?|paid|overdue|balance|over|under|above|below)\b/i.test(
      question
    )
  )
    return {
      answer:
        'Choose a number from 1 to 100. I can rank customers by recorded sales at this outlet across all payment methods.',
      metrics: [],
    };
  const calendar = assistant.periodFrom(question, requestedPeriod);
  const explicit = /\b(?:today|yesterday|week|month|year|weekly|monthly|yearly)\b/i.test(question);
  const range = reportWindow(question, calendar, zone, branch);
  if (
    !breakdown &&
    !requestedPeriod &&
    !explicit &&
    range.period === 'today' &&
    !/\b\d{4}[-/]/.test(question)
  ) {
    range.start_date = null;
    range.label = 'all time';
  }
  const end = new Date(Math.min(+range.end_date, Date.now()));
  const date = { $lte: end, ...(range.start_date ? { $gte: range.start_date } : {}) };
  const filter = await customerFilter(req.tenantContext, { del_status: { $nin: [true, 1, '1'] } });
  const [data] = await req.db
    .collection('sales')
    .aggregate(
      [
        ...customerTotals({ licenseId, branchId, date, home, filter, breakdown }),
        {
          $facet: {
            invalid: [{ $match: { invalid: { $gt: 0 } } }, { $limit: 1 }],
            rows: [
              {
                $setWindowFields: {
                  partitionBy: '$_id.currency',
                  sortBy: { amount: -1 },
                  output: {
                    rank: { $rank: {} },
                    precision: {
                      $max: '$digits',
                      window: { documents: ['unbounded', 'unbounded'] },
                    },
                  },
                },
              },
              ...(breakdown ? [] : [{ $match: { rank: { $lte: limit } } }]),
              { $sort: { '_id.currency': 1, rank: 1, 'account.name': 1, '_id.person': 1 } },
              { $limit: 501 },
            ],
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: 15000 }
    )
    .toArray();
  if (data.invalid.length)
    return {
      answer:
        'Some customer receipts have invalid totals. Check receipt amounts and remaining balances after returns in Sales History.',
      metrics: [],
    };
  if (data.rows.length > 500 && breakdown)
    return {
      answer:
        'More than 500 customer and currency groups. Choose a shorter period to see the full breakdown.',
      metrics: [],
    };
  if (data.rows.length > 500)
    return {
      answer: 'More than 500 results including ties. Try a smaller top list or a shorter period.',
      metrics: [],
    };
  const rows = data.rows.map((r) => {
    const code = r._id.currency;
    const setting = policy({
      currencyCode: code,
      currencyDigits: r.precision ?? (code === home.currencyCode ? home.currencyDigits : undefined),
    });
    const amount = fromMinor(toMinor(String(r.amount), setting), setting).toFixed(
      setting.currencyDigits
    );
    return [r.account.name, ...(breakdown ? [] : [r.rank]), code + ' ' + amount, r.bills];
  });
  if (breakdown) {
    const answer = rows.length
      ? 'Sales by customer for ' +
        range.label +
        ' at this outlet. Each currency is shown separately.'
      : 'No matching customer purchases for ' + range.label + '.';
    return {
      answer,
      summary: answer,
      period: range.period,
      metrics: [],
      customer_ids: data.rows.filter((r) => r._id.person).map((r) => String(r._id.person)),
      scope: {
        branch_id: String(branchId),
        from: range.start_date?.toISOString() || null,
        to: end.toISOString(),
        timezone: zone,
      },
      presentation: {
        version: 1,
        title: 'Sales by customer',
        paginate: true,
        layout: 'visitHistory',
        columns: ['Customer', 'Sales', 'Bills'],
        rows,
        customerIds: data.rows.map((r) => (r._id.person ? String(r._id.person) : null)),
        note: 'Includes visible customers and walk-ins after partial returns. Excludes cancelled bills, full returns and inaccessible accounts.',
      },
    };
  }
  const answer = rows.length
    ? 'Top ' +
      limit +
      ' by recorded sales for ' +
      range.label +
      ', ranked separately in each currency.'
    : 'No matching customer purchases for ' + range.label + '.';
  return {
    answer,
    summary: answer,
    metrics: [],
    customer_ids: data.rows.map((r) => String(r._id.person)),
    scope: {
      branch_id: String(branchId),
      from: range.start_date?.toISOString() || null,
      to: end.toISOString(),
      timezone: zone,
      limit,
    },
    presentation: {
      version: 1,
      title: 'Top customers by recorded sales',
      paginate: true,
      layout: 'visitHistory',
      columns: ['Customer', 'Rank', 'Sales', 'Bills'],
      rows,
      customerIds: data.rows.map((r) => String(r._id.person)),
      note:
        (range.start_date
          ? ''
          : 'Lifetime value is recorded sales at this outlet since the first available bill. ') +
        'Includes ties and remaining sales after partial returns. Excludes walk-ins, cancelled bills and full returns. Historical sales measure past value, not predicted future spending.',
    },
  };
}

// Both rankings and customer comparisons use the same receipt basis and visibility rules.
function customerTotals(
  { licenseId, branchId, date, home, filter, windows, breakdown },
  measures = { bills: { $sum: 1 }, amount: { $sum: '$amount' } }
) {
  return [
    {
      $match: {
        license: licenseId,
        branch_id: branchId,
        date,
        ...postedSales(),
        ...(windows ? { $or: windows } : {}),
      },
    },
    {
      $project: {
        date: 1,
        person: {
          $convert: { input: '$customer_id', to: 'objectId', onError: 'invalid', onNull: null },
        },
        amount: receiptAmountExpression(),
        currencyDigits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
        currency: recordedCode(home.currencyCode || home.currencySymbol || 'Local'),
      },
    },
    { $match: { person: breakdown ? { $ne: 'invalid' } : { $type: 'objectId' } } },
    {
      $group: {
        _id: { person: '$person', currency: '$currency' },
        ...measures,
        digits: { $max: '$currencyDigits' },
        invalid: { $sum: { $cond: [invalidReceiptValue('$amount'), 1, 0] } },
      },
    },
    {
      $lookup: {
        from: 'customers',
        localField: '_id.person',
        foreignField: '_id',
        pipeline: [{ $match: filter }, { $project: { name: 1 } }],
        as: 'account',
      },
    },
    ...(breakdown
      ? [
          { $unwind: { path: '$account', preserveNullAndEmptyArrays: true } },
          { $match: { $or: [{ '_id.person': null }, { 'account.name': { $type: 'string' } }] } },
          {
            $set: {
              walkIn: {
                $or: [
                  { $eq: ['$_id.person', null] },
                  {
                    $regexMatch: {
                      input: { $ifNull: ['$account.name', ''] },
                      regex: /^\s*(?:walk[- ]?in(?:[- ]customer)?|guest)?\s*$/i,
                    },
                  },
                ],
              },
            },
          },
          {
            $group: {
              _id: {
                currency: '$_id.currency',
                person: { $cond: ['$walkIn', null, '$_id.person'] },
              },
              account: { $first: { $cond: ['$walkIn', { name: 'Walk-in sales' }, '$account'] } },
              amount: { $sum: '$amount' },
              bills: { $sum: '$bills' },
              digits: { $max: '$digits' },
              invalid: { $sum: '$invalid' },
            },
          },
        ]
      : [{ $unwind: '$account' }]),
    {
      $match: {
        'account.name': {
          $type: 'string',
          $not: /^\s*(?:walk[- ]?in(?:[- ]customer)?|guest)?\s*$/i,
        },
      },
    },
  ];
}

module.exports = { matches, read, customerTotals };
