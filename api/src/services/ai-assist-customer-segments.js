'use strict';

const { policy, toMinor, fromMinor } = require('../utils/currency');
const { reportSaleValue } = require('../helpers/reportable-sales');

// Repeat purchases include same-day bills. Visit history measures different
// shopping days. Keep those concepts separate even when both counts agree.
function matches(question) {
  if (/\b(?:different|separate|multiple) (?:shopping )?days\b/i.test(question)) return false;
  if (!/\b(?:customers?|buyers?|shoppers?|clients?)\b/i.test(question)) return false;
  if (
    /\b(?:create|merge|send|message|delete|discount|remind|email|phone|refund|why|how to|duplicate|registration|orders?)\b/i.test(
      question
    )
  )
    return false;
  return (
    /\b2\+\s+(?:purchases|bills|receipts|transactions)\b/i.test(question) ||
    /\b(?:repeat(?:ing)? (?:purchas(?:e|ing) )?(?:customers?|buyers?|shoppers?|clients?)|(?:customers?|buyers?|shoppers?|clients?) (?:who )?repeated|repeat purchases?|purchased again|bought again|shopped again)\b/i.test(
      question
    ) ||
    (/\b(?:purchases?|purchased|shopping|shopped|bought|buy|receipts?|bills?|transactions?)\b/i.test(
      question
    ) &&
      /\b(?:more than (?:one|once|1)|at least (?:two|twice|2)|(?:two|twice|2) (?:bills? |purchases? |transactions? )?or more)\b/i.test(
        question
      ))
  );
}

function buyer() {
  return {
    $cond: [
      {
        $regexMatch: {
          input: { $convert: { input: '$customer_name', to: 'string', onError: '', onNull: '' } },
          regex: /^\s*(?:walk[-\s]*in|guest)(?:[-\s]+customer)?\s*$/i,
        },
      },
      null,
      { $convert: { input: '$customer_id', to: 'objectId', onError: null, onNull: null } },
    ],
  };
}

const labels = {
  single: 'One-purchase customers',
  repeat: 'Repeat-purchase customers',
  unidentified: 'Unidentified sales',
};

async function read(model, sales, match) {
  const branches = await model.getCollection('branches');
  const home = policy(
    (await branches.findOne(
      { _id: model.branchId, license: model.licenseId },
      {
        projection: {
          currency: 1,
          currencyCode: 1,
          currencyDigits: 1,
          currency_code: 1,
          currency_digits: 1,
        },
      }
    )) || {}
  );
  const fallback = home.currencyCode || home.currencySymbol || 'Local';
  const day = (date) => ({
    $dateToString: { format: '%Y-%m-%d', date, timezone: model.timeZone || 'UTC' },
  });
  const [data] = await sales
    .aggregate(
      [
        { $match: match },
        {
          $project: {
            person: buyer(),
            code: {
              $ifNull: [
                { $cond: [{ $eq: ['$currencyCode', ''] }, null, '$currencyCode'] },
                '$currency_code',
                { $literal: fallback },
              ],
            },
            digits: { $ifNull: ['$currencyDigits', '$currency_digits', null] },
            date: 1,
            amount: {
              $convert: {
                input: reportSaleValue(null),
                to: 'decimal',
                onError: null,
                onNull: null,
              },
            },
          },
        },
        // Compact each shopper's history before classifying them. Currency
        // changes must not turn one repeat buyer into two one-time buyers.
        {
          $group: {
            _id: { person: '$person', code: '$code', digits: '$digits' },
            bills: { $sum: 1 },
            first: { $min: '$date' },
            last: { $max: '$date' },
            amount: { $sum: '$amount' },
            missing: { $sum: { $cond: [{ $eq: ['$amount', null] }, 1, 0] } },
          },
        },
        {
          $group: {
            _id: '$_id.person',
            bills: { $sum: '$bills' },
            first: { $min: '$first' },
            last: { $max: '$last' },
            totals: {
              $push: {
                code: '$_id.code',
                digits: '$_id.digits',
                amount: '$amount',
                missing: '$missing',
              },
            },
          },
        },
        {
          $set: {
            segment: {
              $switch: {
                branches: [
                  { case: { $eq: ['$_id', null] }, then: 'unidentified' },
                  { case: { $gt: ['$bills', 1] }, then: 'repeat' },
                ],
                default: 'single',
              },
            },
          },
        },
        {
          $facet: {
            counts: [
              {
                $group: {
                  _id: '$segment',
                  transactions: { $sum: '$bills' },
                  customers: { $sum: { $cond: [{ $eq: ['$_id', null] }, 0, 1] } },
                  separate: {
                    $sum: {
                      $cond: [
                        {
                          $and: [
                            { $eq: ['$segment', 'repeat'] },
                            { $ne: [day('$first'), day('$last')] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                },
              },
              { $sort: { _id: 1 } },
            ],
            sales: [
              { $unwind: '$totals' },
              {
                $group: {
                  _id: { segment: '$segment', code: '$totals.code', digits: '$totals.digits' },
                  value: { $sum: '$totals.amount' },
                  missing: { $sum: '$totals.missing' },
                },
              },
            ],
          },
        },
      ],
      { maxTimeMS: 15000, allowDiskUse: true }
    )
    .toArray();

  const totals = new Map();
  for (const {
    _id: { segment, code, digits },
    value,
    missing,
  } of data.sales) {
    const unit = policy({
      currency: code,
      currencyDigits: digits ?? (code === fallback ? home.currencyDigits : undefined),
    });
    const key = code + '/' + unit.currencyDigits;
    if (!totals.has(key)) totals.set(key, { code, digits: unit.currencyDigits, bySegment: {} });
    const bucket = totals.get(key).bySegment;
    bucket[segment] =
      missing || bucket[segment] === null
        ? null
        : (bucket[segment] || 0) + toMinor(String(value), unit);
  }
  const currencies = [...totals.values()].sort(
    (a, b) => a.code.localeCompare(b.code) || a.digits - b.digits
  );
  const amounts = {};
  const rows = data.counts.map(({ _id: segment, customers, transactions }) => {
    const values = currencies
      .filter((c) => segment in c.bySegment)
      .map((c) => {
        const minor = c.bySegment[segment];
        const value =
          minor === null ? null : fromMinor(minor, { currency: c.code, currencyDigits: c.digits });
        return { code: c.code, value, digits: c.digits };
      });
    amounts[segment] = values;
    return {
      segment,
      customers,
      transactions,
      amount: values.length === 1 ? values[0].value : null,
    };
  });
  return { rows, amounts, separate: data.counts.find((c) => c._id === 'repeat')?.separate || 0 };
}

function answer(data, period) {
  const repeat = data.rows.find((row) => row.segment === 'repeat')?.customers || 0;
  const sales = (row) =>
    data.amounts[row.segment]
      .map(
        ({ code, value, digits }) =>
          code + ' ' + (value === null ? 'unavailable' : value.toFixed(digits))
      )
      .join(' · ');
  const when = /^(week|month|year)$/.test(period) ? 'this ' + period : period;
  return {
    answer: data.rows.length
      ? 'Repeat customers for ' +
        when +
        ' · ' +
        repeat +
        '. ' +
        data.separate +
        ' bought on separate days. The count includes customers with two or more bills on the same day.'
      : 'No customer purchases were recorded for ' + when + '.',
    metrics: data.rows.map((row) => ({
      label: labels[row.segment],
      value:
        (row.segment === 'unidentified' ? '' : row.customers + ' customers · ') +
        row.transactions +
        ' transactions · ' +
        sales(row),
    })),
    presentation: {
      version: 1,
      title: 'Customer purchase frequency',
      layout: 'customerSegments',
      columns: ['Segment', 'Customers', 'Transactions', 'Sales'],
      rows: data.rows.map((row) => [
        labels[row.segment],
        row.segment === 'unidentified' ? '—' : row.customers,
        row.transactions,
        sales(row),
      ]),
      stats: [
        ['Repeat buyers', repeat],
        ['On separate days', data.separate],
      ],
      note: 'Two or more bills count as repeat purchases. Guest and walk-in bills contribute to sales and transactions only.',
      ...(!data.rows.some((row) => row.segment === 'unidentified') ? { chartColumn: 1 } : {}),
    },
    source: 'Sales grouped by customer purchase frequency',
    link: '#/sales',
  };
}

// The denominator counts buyers across the whole range, including repeat
// purchases. Never average segment means or count guests as a single buyer.
function average(data, period) {
  const identified = data.rows.filter(row => row.segment !== 'unidentified');
  const customers = identified.reduce((count, row) => count + row.customers, 0);
  const bills = identified.reduce((count, row) => count + row.transactions, 0);
  const guests = data.rows.find(row => row.segment === 'unidentified')?.transactions || 0;
  const result = {
    source: 'Sales per identified customer', metrics: [], link: '#/sales',
    presentation: {
      version:1, title:'Customer spending',
      columns:['Identified customers','Bills','Average spend'],
      rows:[[customers,bills,'Unavailable']],
      stats:[['Unidentified bills excluded',guests]],
    },
  };
  const excluded = guests ? ' Excluded ' + guests + ' unidentified ' + (guests === 1 ? 'bill.' : 'bills.') : '';
  if (!customers) return {...result,
    answer: 'No sales linked to identified customers for ' + period + '.' + excluded,
  };
  const amounts = identified.flatMap(row => data.amounts[row.segment]);
  const {code, digits} = amounts[0];
  if (amounts.some(a => a.code !== code || a.digits !== digits || a.value === null))
    return {...result,answer:'I can’t calculate average customer spend for ' + period +
      ' because the recorded amounts are incomplete or use different currencies or precision.'};
  const unit = {currency:code,currencyDigits:digits};
  const total = amounts.reduce((sum, a) => sum + BigInt(toMinor(a.value,unit)), 0n);
  // The combined total can exceed Number's safe range even when each
  // segment fits. Divide once per denominator and format in minor units.
  const money = minor => {
    const raw = String(minor < 0n ? -minor : minor).padStart(digits + 1, '0');
    return code + ' ' + (minor < 0n ? '-' : '') +
      (digits ? raw.slice(0,-digits) + '.' + raw.slice(-digits) : raw);
  };
  const mean = denominator => {
    const count = BigInt(denominator);
    const absolute = total < 0n ? -total : total;
    const rounded = (absolute + count / 2n) / count;
    return money(total < 0n ? -rounded : rounded);
  };
  const value = mean(customers);
  return {
    ...result,
    answer: 'Average spend per identified customer for ' + period + ' was ' + value + '.' + excluded,
    metrics: [{label:'Average per customer',value}],
    presentation: {
      version:1, title:'Customer spending',
      columns:['Identified customers','Bills','Recorded sales'],
      rows:[[customers,bills,money(total)]],
      stats:[['Average per customer',value],['Average per identified bill',mean(bills)],
        ['Unidentified bills excluded',guests]],
      note:'Each customer counts once, even with multiple purchases.',
    },
  };
}

module.exports = { matches, read, answer, buyer, average };
