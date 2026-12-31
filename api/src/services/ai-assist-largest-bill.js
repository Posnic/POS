'use strict';
const { salesRatio } = require('./ai-assist-sales-ratio');
const { ObjectId } = require('mongodb');
const { storedPaymentEntries, reportPaymentEntries } = require('../helpers/reportable-sales');
const { postedSales } = require('../helpers/reportable-sales');
const {
  invoiceAmounts,
  recordedCode,
  salesCurrencyGroup,
  receiptValueStages,
  invalidReceiptValue,
  checkedAmount,
  receiptError,
} = require('./ai-assist-recorded-sales');

const { toMinor, fromMinor } = require('../utils/currency');

// Older partial returns may have only a remaining balance. Never reconstruct
// the original charge or label an unverified difference as returned money.
function returnBreakdown(row, currency, currencyDigits) {
  if (row.sale_process !== 'PartialReturn') return {};
  const policy = { currencyDigits };
  const exact = (value) => {
    if (typeof value !== 'number' && typeof value !== 'string') return null;
    const units = toMinor(value, policy);
    return units > 0 && fromMinor(units, policy) === Number(value) ? units : null;
  };
  try {
    const original = exact(row.sales_total),
      returned = exact(row.items_return_total);
    if (!original || !returned || original - returned !== toMinor(row.amount, policy)) return {};
    const format = (units) =>
      [currency, fromMinor(units, policy).toFixed(currencyDigits)].filter(Boolean).join(' ');
    return { returnBreakdown: { original: format(original), returned: format(returned) } };
  } catch {
    return {};
  }
}

const { currencyCode, currencySymbol, currencyFractionDigits } = require('../utils/currency-label');
const { branchTimezone, mongoDateFormat } = require('../utils/date-preference');
const {
  allTime,
  dateRange,
  periodFrom,
  recentRequest,
  receiptCountRequest,
  rankedBillCount,
} = require('./ask-posnic.service');
const moment = require('moment-timezone');

const { spokenGroup } = require('./ai-assist-spoken-amount');

// Read the values captured on the receipt, including older till field names.
function receiptLines(forExport = false) {
  const fields = {
    name: { $ifNull: ['$$line.item_name', '$$line.name'] },
    qty: { $ifNull: ['$$line.item_quantity', '$$line.qty', '$$line.quantity'] },
    price: { $ifNull: ['$$line.item_price', '$$line.unit_price', '$$line.price'] },
  };
  if (forExport) {
    fields.sku = { $ifNull: ['$$line.item_sku', '$$line.sku', '$$line.item_code'] };
    fields.total = {
      $ifNull: ['$$line.total_amount', '$$line.line_total', '$$line.item_total', '$$line.total'],
    };
  }
  return {
    $map: {
      input: { $cond: [{ $isArray: '$items' }, '$items', []] },
      as: 'line',
      in: fields,
    },
  };
}

function reportQuantity(raw) {
  if (/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  const words = raw.toLowerCase().replace(/-/g, ' ').trim().split(/\s+/);
  return spokenGroup(words, 3);
}

const months =
  'January February March April May June July August September October November December'
    .toLowerCase()
    .split(' ');
const ordinalDays = (
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth ' +
  'twenty-first twenty-second twenty-third twenty-fourth twenty-fifth twenty-sixth twenty-seventh twenty-eighth twenty-ninth thirtieth thirty-first'
).split(' ');
const dayWords = ordinalDays.map((word) => word.replace('-', '[ -]')).join('|');
const monthPattern = '(' + months.join('|') + ')';
const dayPattern = '(\\d{1,2}(?:st|nd|rd|th)?|' + dayWords + ')';
const namedDate = new RegExp(
  '\\b(?:' +
    monthPattern +
    '\\s+(?:the\\s+)?' +
    dayPattern +
    '|(?:the\\s+)?' +
    dayPattern +
    '\\s+(?:of\\s+)?' +
    monthPattern +
    ')(?:,?\\s+(\\d{4}))?\\b',
  'gi'
);

function rollingWindows(question) {
  const normalized = question.replace(/\bpast\s+(day|week)\b/gi, 'past one $1');
  return [
    ...normalized.matchAll(
      /\b(?:last|past|previous)\s+([+-]?\d+(?:\.\d+)?|(?!(?:day|week|month|year)s?\b)[a-z-]+(?:\s+[a-z-]+){0,5}?)\s+(days?|weeks?)\b/gi
    ),
  ];
}

// Only trigger the calendar parser for explicit dates. A bare employee
// or product name such as "May" is not an instruction to change the period.
const numericDate = '\\b(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,4}/\\d{1,2}/\\d{1,4})\\b';
const calendarDate = '(?:' + namedDate.source + '|' + numericDate + ')';
const calendarOnly = new RegExp(
  '^(?:(?:and|what about|how about|show me|show|for|in|during|on)\\s+)*(?:' +
    monthPattern +
    '\\s+\\d{4}|' +
    calendarDate +
    '(?:\\s+(?:to|through|until|[-\u2013])\\s+' +
    calendarDate +
    ')?)[?.!]*$',
  'i'
);
const monthWithYear = new RegExp('\\b' + monthPattern + '\\s+\\d{4}\\b', 'i');
const monthInPeriod = new RegExp('\\b(?:in|during)\\s+' + monthPattern + '\\b', 'i');
function hasExplicitWindow(question) {
  return (
    /\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,4}\/\d{1,2}\/\d{1,4})\b/.test(question) ||
    monthWithYear.test(question) ||
    monthInPeriod.test(question) ||
    new RegExp(namedDate.source, 'i').test(question) ||
    rollingWindows(question).length > 0
  );
}

function reportWindow(question, period, timezone, branch) {
  if (allTime.test(question))
    return { start_date: null, end_date: new Date(), period: 'all_time', label: 'all time' };
  const outletYear = moment.tz(timezone).year();
  question = question.replace(
    namedDate,
    (_match, leadingMonth, trailingDay, leadingDay, trailingMonth, year) => {
      const month = leadingMonth || trailingMonth;
      const day = leadingDay || trailingDay;
      const lowerDay = day.toLowerCase().replace(' ', '-');
      const number = /^\d/.test(day) ? parseInt(day, 10) : ordinalDays.indexOf(lowerDay) + 1;
      const monthNumber = months.indexOf(month.toLowerCase()) + 1;
      return (
        (year || outletYear) +
        '-' +
        String(monthNumber).padStart(2, '0') +
        '-' +
        String(number).padStart(2, '0')
      );
    }
  );
  const dates = [...question.matchAll(/\b(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,4}\/\d{1,2}\/\d{1,4})\b/g)];
  const rolling = rollingWindows(question);
  const namedMonths = [
    ...question.matchAll(new RegExp('\\b' + monthPattern + '(?:\\s+(\\d{4}))?\\b', 'gi')),
  ].filter(
    (match) =>
      match[1].toLowerCase() !== 'may' ||
      match[2] ||
      /\b(?:in|for|during)\s*$/i.test(question.slice(0, match.index)) ||
      /^['’]s\b/.test(question.slice(match.index + match[0].length))
  );
  if (namedMonths.length) {
    if (
      namedMonths.length !== 1 ||
      dates.length ||
      rolling.length ||
      /\b(?:since|between|before|after|through|until|last|next|today|yesterday)\b/i.test(question)
    )
      throw Object.assign(new Error('Use one named month or enter the start and end dates.'), {
        statusCode: 400,
      });
    const [, month, year] = namedMonths[0];
    const start = moment.tz(
      { year: Number(year || outletYear), month: months.indexOf(month.toLowerCase()), day: 1 },
      timezone
    );
    const now = moment.tz(timezone);
    const end = start.isSame(now, 'month') ? now : start.clone().endOf('month');
    return {
      start_date: start.toDate(),
      end_date: end.toDate(),
      period: 'custom',
      label: start.format('MMMM YYYY'),
    };
  }
  if (rolling.length) {
    const units = reportQuantity(rolling[0][1]);
    const count = units * (/^week/i.test(rolling[0][2]) ? 7 : 1);
    if (
      dates.length ||
      rolling.length > 1 ||
      !Number.isSafeInteger(units) ||
      count < 1 ||
      count > 366
    )
      throw Object.assign(
        new Error('Choose one period of 1 to 366 days, or enter an explicit date range.'),
        { statusCode: 400 }
      );
    const now = moment.tz(timezone);
    return {
      start_date: now
        .clone()
        .startOf('day')
        .subtract(count - 1, 'days')
        .toDate(),
      end_date: now.toDate(),
      label: count === 1 ? 'today' : 'the past ' + count + ' calendar days including today',
      period: 'custom',
    };
  }
  if (!dates.length) {
    const dateQuestion = question
      .replace(/\bthrough (?:the |a )?(?:register|till|checkout|terminal)\b/gi, '')
      .replace(/\b(?:rung|rang|ran) through so far[?!.]*\s*$/i, '');
    if (/\b(?:since|between|until|through)\s/i.test(dateQuestion))
      throw Object.assign(
        new Error(
          'Which date should I use? Try “since December 1, 2025” or give a start and end date.'
        ),
        { statusCode: 400 }
      );
    const at = new Date();
    const range = dateRange(period, timezone, at);
    if (period === 'today') range.end_date = at;
    return { ...range, label: period.replace(/_/g, ' '), period };
  }
  const invalid = () =>
    Object.assign(
      new Error('Use one date in YYYY-MM-DD format, or a range such as 2026-03-01 to 2026-03-07.'),
      { statusCode: 400 }
    );
  const prefix = question.slice(0, dates[0].index);
  const suffix = question.slice(dates[0].index + dates[0][0].length).trim();
  const throughNow =
    dates.length === 1 &&
    ((/\bsince\s*$/i.test(prefix) && /^[?.!]*$/.test(suffix)) ||
      (/\bfrom\s*$/i.test(prefix) && /^(?:to|through|until)\s+(?:now|today)[?.!]*$/i.test(suffix)));
  if (
    dates.length > 2 ||
    (dates.length === 1 &&
      !throughNow &&
      /\b(since|before|after|until|between|through|from)\s*$/i.test(prefix))
  )
    throw invalid();
  if (dates.length === 2) {
    const separator = question
      .slice(dates[0].index + dates[0][0].length, dates[1].index)
      .trim()
      .toLowerCase();
    if (
      !['to', 'through', 'until', '-', '–'].includes(separator) &&
      !(separator === 'and' && /\bbetween\s*$/i.test(prefix))
    )
      throw invalid();
  }
  const localFormat = mongoDateFormat(branch, { withTime: false })
    .replace('%Y', 'YYYY')
    .replace('%m', 'MM')
    .replace('%d', 'DD');
  const days = dates.map(([date]) =>
    moment.tz(date, date.includes('/') ? localFormat : 'YYYY-MM-DD', true, timezone)
  );
  if (days.some((day) => !day.isValid()) || days.at(-1).isBefore(days[0])) throw invalid();
  if (throughNow) {
    const start = days[0].clone().startOf('day').toDate();
    const end = new Date();
    if (start > end)
      throw Object.assign(new Error('Choose a start date on or before today at this outlet.'), {
        statusCode: 400,
      });
    return {
      start_date: start,
      end_date: end,
      label: days[0].format('YYYY-MM-DD') + ' through now',
      period: 'custom',
    };
  }
  const label = days.map((day) => day.format('YYYY-MM-DD')).join(' to ');
  return {
    start_date: days[0].clone().startOf('day').toDate(),
    end_date: days.at(-1).clone().endOf('day').toDate(),
    label,
    period: 'custom',
  };
}

const totalWords =
  /\b(?:total (?:(?:cash|upi|(?:(?:debit|credit) )?card) )?(?:sales|revenue|takings)|sales total|how much (?:did we sell|did we make))\b/i;
const maxWords = /\b(?:largest|biggest|max(?:imum)?|highest)\b/i;
const dateWords =
  /\b(?:today|yesterday|weeks?|months?|years?|days?|\d{4}-\d{1,2}-\d{1,2}|\d{1,4}\/\d{1,2}\/\d{1,4}|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

function tenderNames(question) {
  return [
    ...new Set(
      Array.from(
        question.toLowerCase().matchAll(/\b(cash|(?:(?:credit|debit)[ -])?card|upi)\b/g),
        (match) => match[1].replace('-', ' ')
      )
    ),
  ];
}

// Sum only the visible list after rerunning its scoped query and checking the
// identities and amounts against the previous server-side response.
function invoiceListTotal(previous, entries, rows, unpaid) {
  const same =
    previous.length === entries.length &&
    entries.every((entry, i) =>
      ['id', 'currency', 'currencyDigits', 'amount', 'balance'].every(
        (key) => entry[key] === previous[i][key]
      )
    );
  if (!same) return 'The invoice list changed. Check the refreshed list before asking for a total.';
  if (!entries.length) return '';
  const groups = new Map();
  for (const [i, entry] of entries.entries()) {
    const { currency, currencyDigits } = entry;
    const key = JSON.stringify([currency, currencyDigits]);
    const group = groups.get(key) || { currency, currencyDigits, units: 0 };
    group.units += toMinor(unpaid ? rows[i].balance : rows[i].amount, group);
    if (!Number.isSafeInteger(group.units)) throw receiptError();
    groups.set(key, group);
  }
  const values = Array.from(groups.values(), (g) =>
    [g.currency, fromMinor(g.units, g).toFixed(g.currencyDigits)].filter(Boolean).join(' ')
  );
  return (
    (unpaid ? 'Balance due' : 'Total') +
    ' for ' +
    entries.length +
    (entries.length === 1 ? ' listed invoice' : ' listed invoices') +
    ' · ' +
    values.join(' · ')
  );
}
function receiptTender(question) {
  const names = tenderNames(question);
  if (!names.length) return null;
  if (
    names.length > 1 ||
    /\b(?:split|partial|excluding|except|without|non[- ]|not\b|versus|vs\b)/i.test(question)
  )
    throw Object.assign(
      new Error(
        'Choose one payment method for the receipt ranking. Use Payment Report to compare tenders or see split payments.'
      ),
      { statusCode: 400 }
    );
  return names[0];
}

// Credit sales are bills marked Credit. A generic Card tender cannot tell us
// whether a customer used credit or debit. Match only explicit, positive
// credit-card portions and display the full receipt total, including splits.
function creditReceipts(kind) {
  if (kind === 'customer') return [{ $match: { payment_mode: /^credit$/i } }];
  const method = { $convert: { input: '$$this.k', to: 'string', onError: '', onNull: '' } };
  const amount = { $convert: { input: '$$this.v', to: 'decimal', onError: null, onNull: null } };
  const eligible = {
    $and: [
      { $regexMatch: { input: method, regex: /^\s*credit[ -]card\s*$/i } },
      { $gt: [amount, 0] },
    ],
  };
  const portions = { $map: { input: reportPaymentEntries(), in: eligible } };
  return [{ $match: { payment_status: /^paid$/i, $expr: { $anyElementTrue: [portions] } } }];
}

function creditHeading(kind, count, when, more) {
  const caption = kind === 'card' ? 'Bills with credit card payments' : 'Customer credit sales';
  return (
    (count ? caption : 'No ' + caption.toLowerCase()) + ' · ' + when + (more ? ' (latest 50)' : '')
  );
}

function receiptsByTender(tender, collections, net) {
  const entries = storedPaymentEntries();
  const modes = tender === 'card' ? ['card', 'credit card', 'debit card'] : [tender];
  const matchesMode = (value) => ({
    $in: [
      {
        $toLower: {
          $trim: { input: { $convert: { input: value, to: 'string', onError: '', onNull: '' } } },
        },
      },
      modes,
    ],
  });
  const paidReceipt = {
    $match: {
      payment_status: { $in: [null, /^paid$/i] },
      $or: [
        { multi_payment: { $type: 'object' } },
        { multi_payment: null },
        { multi_payment: { $type: 'array' } },
      ],
    },
  };
  if (collections) {
    const portion = { $convert: { input: '$$this.v', to: 'decimal', onError: 0, onNull: 0 } };
    const portionSum = (input) => ({
      $reduce: {
        input,
        initialValue: 0,
        in: {
          $cond: [
            {
              $and: [
                matchesMode('$$this.k'),
                { $gt: [portion, 0] },
                { $lte: [portion, Number.MAX_VALUE] },
              ],
            },
            { $add: ['$$value', portion] },
            '$$value',
          ],
        },
      },
    });
    return [
      paidReceipt,
      { $set: { tenders: entries } },
      {
        $set: {
          originalPortion: {
            $cond: [
              { $eq: [{ $size: '$tenders' }, 0] },
              { $cond: [matchesMode('$payment_mode'), '$amount', 0] },
              portionSum('$tenders'),
            ],
          },
          ...(net && {
            // Retain a paid receipt until its payment methods are known. A
            // missing balance cannot tell us which method needs review.
            needsReview: '$invalidReceipt',
            remainingEntries: {
              $cond: ['$invalidReceipt', [], reportPaymentEntries('$receiptAmount')],
            },
          }),
        },
      },
      {
        $set: {
          amount: net ? portionSum('$remainingEntries') : '$originalPortion',
          uncertain: {
            $and: [
              {
                $cond: [
                  { $eq: [{ $size: '$tenders' }, 0] },
                  matchesMode('$payment_mode'),
                  { $gt: ['$originalPortion', 0] },
                ],
              },
              net
                ? {
                    $or: [
                      '$needsReview',
                      {
                        $and: [
                          { $gt: ['$receiptAmount', 0] },
                          {
                            $in: [
                              { $arrayElemAt: ['$remainingEntries.k', 0] },
                              ['Unallocated after return', 'Unreconciled payment'],
                            ],
                          },
                        ],
                      },
                    ],
                  }
                : '$invalidReceipt',
            ],
          },
        },
      },
      { $match: { $or: [{ amount: { $gt: 0 } }, { uncertain: true }] } },
    ];
  }
  // Keep single-tender filtering in the indexed query. Materializing a
  // tenders field first can fetch thousands of receipts before the limit.
  return [
    paidReceipt,
    {
      $match: {
        $expr: {
          $let: {
            vars: { tenders: entries },
            in: {
              $cond: [
                { $eq: [{ $size: '$$tenders' }, 0] },
                matchesMode('$payment_mode'),
                {
                  $and: [
                    {
                      $anyElementTrue: [
                        {
                          $map: {
                            input: '$$tenders',
                            as: 't',
                            in: {
                              $and: [
                                matchesMode('$$t.k'),
                                {
                                  $gt: [
                                    {
                                      $convert: {
                                        input: '$$t.v',
                                        to: 'double',
                                        onError: null,
                                        onNull: null,
                                      },
                                    },
                                    0,
                                  ],
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                    {
                      $allElementsTrue: [
                        {
                          $map: {
                            input: '$$tenders',
                            as: 't',
                            in: {
                              $or: [
                                matchesMode('$$t.k'),
                                {
                                  $eq: [
                                    {
                                      $convert: {
                                        input: '$$t.v',
                                        to: 'double',
                                        onError: null,
                                        onNull: null,
                                      },
                                    },
                                    0,
                                  ],
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  ];
}

async function customerFilter({ licenseId, branchId }, identity) {
  if (!licenseId || !branchId) throw new Error('Customer reports require an active outlet.');
  const visibleBranch = await require('./data-sharing').scopeBranch('customers', branchId, {
    licenseId,
  });
  return require('./branch-scope').withBranchScope(
    {
      license: licenseId,
      is_deleted: { $ne: true },
      del_status: { $nin: [true, 1, '1'] },
      ...identity,
    },
    visibleBranch
  );
}

function employeeFilter({ licenseId, branchId }) {
  return { license: licenseId, 'branch_access.branch_id': { $in: [branchId, String(branchId)] } };
}

async function visibleSavedPeople(req, conversations) {
  const customers = new Set(),
    employees = new Set();
  const {
    employeeReportIntents,
    receivableIntents,
    customerReportIntents,
  } = require('./ai-assist-report-capabilities');
  const customerReports = new Set([
    'business_health',
    ...receivableIntents,
    ...customerReportIntents,
  ]);
  const quoteCustomers = new Set(),
    quoteNames = new Map();
  const customerAccess = canReadCustomerRevenue(req);
  const employeeAccess =
    require('./ai-assist-employees').canRead(req) && req.user.access?.report?.read === true;
  for (const row of conversations) {
    for (const message of row.messages || []) {
      const report = message.payload;
      if (message.role !== 'assistant') continue;
      if (
        customerAccess &&
        ['quotation_customer_prompt', 'sale_draft_action'].includes(report?.intent) &&
        report.outlet_id === String(req.tenantContext.branchId) &&
        /^[a-f0-9]{24}$/i.test(report.customer_id)
      ) {
        customers.add(report.customer_id);
        quoteCustomers.add(report.customer_id);
      }
      if (report?.scope?.branch_id !== String(req.tenantContext.branchId)) continue;
      if (
        report.intent === 'loyalty_points' &&
        /^[a-f0-9]{24}$/i.test(report.customer_id) &&
        require('./ai-assist-loyalty').canRead(req)
      )
        customers.add(report.customer_id);
      if (
        customerAccess &&
        customerReports.has(report.intent) &&
        Array.isArray(report.customer_ids)
      )
        for (const id of report.customer_ids) if (/^[a-f0-9]{24}$/i.test(id)) customers.add(id);
      if (
        customerAccess &&
        (['customer_revenue', 'credit_sale_items'].includes(report.intent) ||
          report.receipt_summary?.credit ||
          report.intent === 'cash_sale_action') &&
        /^[a-f0-9]{24}$/i.test(report.customer_id)
      )
        customers.add(report.customer_id);
      if (
        employeeAccess &&
        (employeeReportIntents.includes(report.intent) ||
          (report.intent === 'stock_movements' && report.stock_direction === 'outliers')) &&
        Array.isArray(report.employee_ids)
      )
        for (const id of report.employee_ids) if (/^[a-f0-9]{24}$/i.test(id)) employees.add(id);
      if (
        employeeAccess &&
        report.intent === 'employee_sales' &&
        /^[a-f0-9]{24}$/i.test(report.employee_id)
      )
        employees.add(report.employee_id);
    }
  }
  async function visible(collection, ids, filterFor) {
    if (!ids.size) return ids;
    const filter = await filterFor({ _id: { $in: Array.from(ids, (id) => new ObjectId(id)) } });
    const withNames = collection === 'customers' && quoteCustomers.size > 0;
    const rows = await req.db
      .collection(collection)
      .find(filter, { projection: withNames ? { _id: 1, name: 1 } : { _id: 1 } })
      .toArray();
    if (withNames)
      for (const row of rows) {
        const id = String(row._id);
        if (quoteCustomers.has(id)) quoteNames.set(id, row.name);
      }
    return new Set(rows.map((row) => String(row._id)));
  }
  const [customerIds, employeeIds] = await Promise.all([
    visible('customers', customers, (ids) => customerFilter(req.tenantContext, ids)),
    visible('users', employees, (ids) => ({ ...employeeFilter(req.tenantContext), ...ids })),
  ]);
  return { customerIds, employeeIds, quoteNames };
}

// Aggregate financial rights alone do not grant access to individual receipts.
function canReadCustomerRevenue(req) {
  const { moduleAccessAllowed: allowed } = require('../utils/access-resolver');
  return allowed(req.user, 'customer', 'read') && allowed(req.user, 'sales', 'read');
}

function canReadReceipts(req, intent) {
  return (
    !['recent_sales', 'largest_bill', 'top_bills'].includes(intent) ||
    require('./ai-assist-invoice-list').canRead(req)
  );
}

async function read(
  req,
  model,
  period,
  question,
  intent,
  sharedRange,
  customerName,
  employee,
  recent,
  measure,
  responseLanguage
) {
  const { licenseId, branchId } = req.tenantContext;
  if (!licenseId || !branchId)
    throw Object.assign(new Error('Choose an outlet before running the report.'), {
      statusCode: 403,
    });
  if (!canReadReceipts(req, intent))
    throw Object.assign(new Error('Sales read access is required.'), { statusCode: 403 });
  const branches = await model.getCollection('branches');
  const branch = await branches.findOne(
    { _id: branchId, license: licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currencyDigits: 1,
        currency_digits: 1,
        currency_code: 1,
        branch_name: 1,
        time_zone: 1,
        client_dateformat: 1,
      },
    }
  );
  if (!branch)
    throw Object.assign(new Error('This outlet is no longer available.'), { statusCode: 404 });
  const precision = currencyFractionDigits(branch.currency);
  const timezone = branchTimezone(branch);
  if (!moment.tz.zone(timezone))
    throw Object.assign(
      new Error('Check the outlet time zone in Configuration and run the report again.'),
      { statusCode: 400 }
    );
  if (intent === 'largest_bill' && totalWords.test(question)) {
    // A single date applies to both metrics. Each metric retains its own tender.
    for (const join of question.matchAll(/\b(?:and|also|plus|along with)\b/gi)) {
      const left = question.slice(0, join.index),
        right = question.slice(join.index + join[0].length);
      if (join[0].toLowerCase() === 'and' && /\bbetween\b(?:(?!\band\b)[\s\S])*$/i.test(left))
        continue;
      const [totalClause, maxClause] = totalWords.test(left) ? [left, right] : [right, left];
      if (!totalWords.test(totalClause) || !maxWords.test(maxClause) || maxWords.test(totalClause))
        continue;
      const separateDates = dateWords.test(left) && dateWords.test(right);
      const sameTender = receiptTender(totalClause) === receiptTender(maxClause);
      if (!separateDates && sameTender) break;
      const datedClause = dateWords.test(left) ? left : right;
      const common = separateDates ? null : reportWindow(datedClause, period, timezone, branch);
      const totalPeriod = separateDates ? periodFrom(totalClause) : period,
        maxPeriod = separateDates ? periodFrom(maxClause) : period;
      const totalRange = common || reportWindow(totalClause, totalPeriod, timezone, branch);
      const maxRange = common || reportWindow(maxClause, maxPeriod, timezone, branch);
      if (totalRange.label === maxRange.label && sameTender) {
        question = totalClause + ' and largest bill';
        period = totalPeriod;
        break;
      }
      const total = await read(req, model, totalPeriod, totalClause, 'recorded_total', totalRange);
      const maximum = await read(req, model, maxPeriod, maxClause, 'largest_bill', maxRange);
      return {
        ...maximum,
        answer: total.answer + ' ' + maximum.answer,
        metrics: [...total.metrics, ...maximum.metrics],
        total_scope: total.scope,
      };
    }
  }
  const invoiceSelector = recent?.invoiceSelector;
  const collections = intent === 'tender_collections';
  const net =
    collections &&
    /\b(?:net|after (?:refunds?|returns?)|less (?:refunds?|returns?))\b/i.test(question);
  const savedCustomer = typeof customerName === 'object' && customerName;
  if (savedCustomer) customerName = savedCustomer.name;
  let tenderQuestion = employee?.filters ?? savedCustomer?.filters ?? question;
  if (intent === 'customer_revenue' && customerName && !savedCustomer) {
    // A customer can be named Cash or Card. The name is not a payment filter.
    const index = question.toLowerCase().lastIndexOf(customerName.toLowerCase());
    if (index >= 0)
      tenderQuestion = question.slice(0, index) + question.slice(index + customerName.length);
  }
  // Reuse the same complete-sentence scope as the intent resolver. A
  // named example in an all-tender total must not narrow the data or CSV.
  if (
    intent === 'recorded_total' &&
    !employee &&
    !customerName &&
    !invoiceSelector &&
    require('./ai-assist-report-language').combinedSales(question)
  )
    tenderQuestion = '';
  const customerProduct = invoiceSelector?.field === 'product' && recent?.customerInvoices;
  const settlement = customerProduct ? invoiceSelector.settlement : invoiceSelector?.field;
  const savedSelector = invoiceSelector && {
    field: invoiceSelector.field,
    value: invoiceSelector.value,
    ...(customerProduct && settlement ? { settlement } : {}),
  };
  if (recent?.creditKind) tenderQuestion = '';
  const tender = recent?.correctedCustomer
    ? recent.tender
    : customerProduct
      ? receiptTender(invoiceSelector.tender ?? tenderQuestion)
      : invoiceSelector
        ? null
        : receiptTender(
            collections ? question.replace(/\bincluding split payments?\b/gi, '') : tenderQuestion
          );
  // The single-receipt grammar already validated the entire request.
  // “We ran through today” describes checkout, not an open date range.
  const receiptDay =
    intent === 'recent_sales' && recent?.single && /^(today|yesterday)$/.test(recent.period)
      ? recent.period
      : undefined;
  const range =
    sharedRange ||
    reportWindow(
      invoiceSelector?.period || recent?.customerPeriod || receiptDay || question,
      receiptDay || period,
      timezone,
      branch
    );
  let start = range.start_date;
  let sessionStart;
  const end = range.end_date;
  if (req.user.access?.sales?.session_filter === true) {
    const sessions = await model.getCollection('user_sessions');
    const active = await sessions.findOne(
      model.getContextMatch({
        user_id: req.user._id,
        session_id: req.sessionID || { $exists: false },
        is_active: true,
        logout_time: null,
      }),
      { projection: { login_time: 1 }, sort: { login_time: -1 } }
    );
    const login = active?.login_time && new Date(active.login_time);
    if (!login || !Number.isFinite(+login) || login > end)
      throw Object.assign(new Error('Your current session does not include this report period.'), {
        statusCode: 403,
      });
    sessionStart = login;
    if (!start || login > start) start = login;
  }
  const periodLabel =
    range.label +
    (tender && !collections ? ' (' + (tender === 'upi' ? 'UPI' : tender) + '-only receipts)' : '');
  const when =
    start && (!range.start_date || start > range.start_date)
      ? periodLabel +
        ' from your session start at ' +
        moment(start).tz(timezone).format('YYYY-MM-DD HH:mm:ss Z')
      : periodLabel;
  // Count posted bills by sale date. A tender name alone does not prove settlement.
  const paidOnly =
    (recent?.customerInvoices && settlement === 'paid') ||
    (intent === 'recorded_total' &&
      (measure === 'paid_count' ||
        measure === 'paid_amount' ||
        receiptCountRequest(question, true)));
  const match = model.getContextMatch({
    ...(paidOnly && { payment_status: /^paid$/i }),
    date: { ...(start ? { $gte: start } : {}), $lte: end },
    ...postedSales(
      collections && !net ? ['Add', 'Edit', 'PartialReturn', 'FullReturn'] : undefined
    ),
  });
  const earliest = intent === 'recent_sales' && recent?.single && recent.earliest === true;
  const ownFirst = earliest && recent.mine === true;
  if (ownFirst) {
    // Match the actual seller, falling back to the creator only for legacy bills.
    match.$and = [
      ...(match.$and || []),
      {
        $expr: {
          $eq: [
            {
              $convert: {
                input: { $ifNull: ['$user_id', '$created_by'] },
                to: 'string',
                onError: null,
                onNull: null,
              },
            },
            String(req.user._id),
          ],
        },
      },
    ];
  }
  // The server resolves the displayed row. Keep the outlet, session and
  // visibility filters on the final read, including customer ownership.
  if (recent?.displayed) {
    match._id = new ObjectId(recent.displayed.id);
    if (recent.displayed.customer)
      match.customer_id = {
        $in: [recent.displayed.customer, new ObjectId(recent.displayed.customer)],
      };
  }
  const showInvoices =
    (invoiceSelector || recent?.customerInvoices) &&
    req.user.access?.sales?.session_filter !== true &&
    require('./ai-assist-invoice-list').canReadInvoices(req);
  const invoiceFilter = {
    license: licenseId,
    branch_id: branchId,
    deleted: { $ne: true },
    is_deleted: { $ne: true },
    training: { $ne: true },
    is_training: { $ne: true },
  };
  if (invoiceSelector?.field === 'number') {
    const number = Number(invoiceSelector.value);
    const sales_id =
      Number.isSafeInteger(number) && String(number) === invoiceSelector.value
        ? { $in: [invoiceSelector.value, number] }
        : invoiceSelector.value;
    const alternatives = [{ sales_id }];
    if (showInvoices) {
      // Search the invoice number too, but never relax the original sale scope.
      // A receipt with the same number is a separate candidate.
      const invoices = await model.getCollection('invoices');
      const docs = await invoices
        .find(
          {
            ...invoiceFilter,
            invoice_id: { $eq: invoiceSelector.value, $type: 'string', $not: { $type: 'array' } },
          },
          { projection: { sale_id: 1, customer_id: 1, status: 1 } }
        )
        .limit(51)
        .toArray();
      const { isPostedInvoice } = require('./ai-assist-receivables');
      if (docs.length > 50)
        throw Object.assign(new Error('Too many invoices match. Search by customer instead.'), {
          statusCode: 400,
        });
      for (const doc of docs) {
        if (
          !isPostedInvoice(doc) ||
          !ObjectId.isValid(doc._id) ||
          !ObjectId.isValid(doc.sale_id) ||
          (doc.customer_id && !ObjectId.isValid(doc.customer_id))
        )
          continue;
        alternatives.push({
          _id: new ObjectId(String(doc.sale_id)),
          source_invoice_id: { $in: [doc._id, String(doc._id)], $not: { $type: 'array' } },
          ...(doc.customer_id
            ? {
                customer_id: {
                  $in: [String(doc.customer_id), new ObjectId(String(doc.customer_id))],
                  $not: { $type: 'array' },
                },
              }
            : {}),
        });
      }
    }
    if (alternatives.length === 1) match.sales_id = sales_id;
    else match.$and = [...(match.$and || []), { $or: alternatives }];
  } else if (invoiceSelector?.field === 'product') {
    // Use the name recorded at checkout, even if the catalog item was later renamed.
    const literal = invoiceSelector.value.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
    const recordedName = { $regex: literal, $options: 'i' };
    match.items = {
      $elemMatch: { $or: [{ item_name: recordedName }, { item_name: null, name: recordedName }] },
    };
  }
  let employeeName = employee?.name ?? employee;
  let resolvedEmployeeId, resolvedCustomerId;
  if (intent === 'employee_sales') {
    if (!require('./ai-assist-employees').canRead(req) || req.user.access?.report?.read !== true)
      throw Object.assign(new Error('Employee and report read access are required.'), {
        statusCode: 403,
      });
    const users = await model.getCollection('users');
    const scopedUsers = employeeFilter(req.tenantContext);
    const lookup = (predicate) =>
      users
        .find({ ...scopedUsers, ...predicate }, { projection: { username: 1 } })
        .collation({ locale: 'en', strength: 2 })
        .limit(4)
        .toArray();
    let hits = employee?.id
      ? await lookup({ _id: new ObjectId(employee.id) })
      : await lookup({ username: String(employeeName) });
    if (!employee?.id && !hits.length && employeeName && !employeeName.includes('@')) {
      hits = await lookup({
        $expr: {
          $eq: [
            { $arrayElemAt: [{ $split: [{ $ifNull: ['$username', ''] }, '@'] }, 0] },
            { $literal: String(employeeName) },
          ],
        },
      });
    }
    if (
      employee?.selection &&
      (employee.selection !== String(branchId) ||
        hits.length !== 1 ||
        hits[0].username !== employee.name)
    )
      return { answer: 'The employee assignment has changed. Run the staff report again.' };
    if (hits.length > 1) {
      const options = hits.map((row) => ({ name: row.username, id: String(row._id) }));
      const distinct = new Set(options.map((o) => o.name.toLowerCase())).size === options.length;
      if (
        options.length > 3 ||
        !options.every((o) => /^[\p{L}\p{M}\p{N}._+’-]+@[\p{L}\p{M}\p{N}.-]+$/iu.test(o.name))
      )
        return {
          answer:
            'More than one employee matches that name. Ask again with the full username from Employees.',
        };
      if (!distinct)
        return {
          answer:
            'More than one employee uses that username. Check Employees before running the report.',
        };
      return {
        period: range.period,
        employee_name: employeeName,
        employee_options: options,
        scope: {
          ...(tender ? { tender } : {}),
          period_label: range.label,
          branch_id: String(branchId),
          from: start?.toISOString() ?? null,
          to: end.toISOString(),
          timezone,
        },
        answer: 'More than one employee matches that name. Which cashier do you mean?',
        suggestions: options.map((o) => o.name),
      };
    }
    if (!hits.length)
      return {
        period: range.period,
        employee_name: employeeName,
        ...(employee?.id ? { employee_id: employee.id } : {}),
        answer:
          'No employee with the username “' +
          employeeName +
          '” was found in this outlet. Check the username in Employees.',
      };
    employeeName = hits[0].username;
    resolvedEmployeeId = String(hits[0]._id);
  }
  if (intent === 'customer_revenue') {
    if (!canReadCustomerRevenue(req))
      throw Object.assign(new Error('Your role needs customer and sales read access.'), {
        statusCode: 403,
      });
    if (recent?.profile && !require('./ai-assist-customer-purchases').allowed(req.user))
      throw Object.assign(new Error('Product read access is required.'), { statusCode: 403 });
    const customers = await model.getCollection('customers');
    if (savedCustomer && !savedCustomer.id)
      return {
        period: range.period,
        metrics: [],
        answer: 'Which customer should I look up? Enter their current name to refresh this report.',
      };
    const suffixMatch =
      !savedCustomer &&
      recent?.customerInvoices &&
      /^(.+?) (?:with )?phone ending (?:in )?(\d{4})$/i.exec(customerName);
    if (suffixMatch) customerName = suffixMatch[1];
    const phone =
      recent?.correctedPhone || (invoiceSelector?.field === 'phone' && invoiceSelector.value);
    const identity = phone
      ? { phone: { $regex: '^\\+?[ ()-]*' + phone.split('').join('[ ()-]*') + '[ ()-]*$' } }
      : savedCustomer?.id
        ? { _id: ObjectId.isValid(savedCustomer.id) ? new ObjectId(savedCustomer.id) : null }
        : {
            name: customerName,
            ...(suffixMatch ? { phone: { $regex: suffixMatch[2] + '$' } } : {}),
          };
    const hits = await customers
      .find(await customerFilter(req.tenantContext, identity), {
        projection: { _id: 1, name: 1, phone: 1 },
      })
      .collation({ locale: 'en', strength: 2 })
      .limit(recent?.customerInvoices ? 4 : 2)
      .toArray();
    const retry =
      (recent?.customerInvoices || phone) && hits.length !== 1 && !savedCustomer
        ? {
            invoice_retry: {
              ...(!phone && !suffixMatch && !recent?.profile ? { lookupName: customerName } : {}),
              ...(recent?.profile && { profile: recent.profile }),
              ...(recent?.customerLimit && { customerLimit: recent.customerLimit }),
              branch: String(branchId),
              from: start?.toISOString() ?? null,
              to: end.toISOString(),
              label: range.label,
              period: range.period,
              tender,
              ...(customerProduct || ['paid', 'unpaid'].includes(invoiceSelector?.field)
                ? { selector: savedSelector }
                : {}),
            },
          }
        : {};
    if (phone && hits.length !== 1)
      return {
        ...retry,
        period: range.period,
        metrics: [],
        answer: hits.length
          ? 'Several customers share that phone number. Search by customer name to choose the right receipts.'
          : 'No customer matches that phone number in this outlet.',
      };
    const choices = [];
    if (hits.length > 1 && recent?.customerInvoices && !suffixMatch) {
      for (const hit of hits) {
        const suffix = String(hit.phone || '').match(/\d{4}$/)?.[0];
        if (suffix && hits.filter((row) => String(row.phone || '').endsWith(suffix)).length === 1) {
          const label = ' with phone ending in ' + suffix;
          const end = invoiceSelector?.customerEnd;
          const normalized = question.trim().replace(/\s+/g, ' ');
          choices.push(
            recent.correctedCustomer
              ? customerName + label
              : end
                ? normalized.slice(0, end) + label + normalized.slice(end)
                : question.replace(customerName, () => customerName + label)
          );
        }
      }
    }
    if (hits.length !== 1)
      return {
        period: range.period,
        metrics: [],
        ...retry,
        ...(choices.length ? { suggestions: choices, customer_invoice_choices: true } : {}),
        answer: hits.length
          ? 'More than one customer matches ' +
            customerName +
            (choices.length
              ? ' in this outlet. Choose the matching phone ending.'
              : ' in this outlet. Open Customers to distinguish their records.')
          : 'I couldn’t find a customer named ' +
            customerName +
            ' in this outlet. What is the name on their customer record?',
      };
    match.customer_id = { $in: [hits[0]._id, String(hits[0]._id)] };
    customerName = hits[0].name;
    resolvedCustomerId = String(hits[0]._id);
    if (recent?.profile === 'statement')
      return require('./ai-assist-customer-statement').read({
        req,
        model,
        match,
        customerName,
        id: resolvedCustomerId,
        range,
        start,
        end,
        timezone,
        when,
      });
    if (recent?.profile && recent.receiptIds) {
      const ids = recent.receiptIds
        .filter((id) => ObjectId.isValid(id))
        .map((id) => new ObjectId(id));
      match.$and = [...(match.$and || []), { _id: { $in: ids } }];
      const selected = await model.getCollection('sales');
      if (
        !ids.length ||
        ids.length !== recent.receiptIds.length ||
        (await selected.countDocuments(match, { maxTimeMS: 10000 })) !== ids.length
      )
        return {
          period: range.period,
          metrics: [],
          answer: !recent.receiptIds.length
            ? 'There are no receipts in that selection.'
            : 'The selected receipts have changed. Refresh the customer’s bills before checking their items.',
        };
    }
    if (recent?.profile)
      return require('./ai-assist-customer-purchases').read({
        model,
        match,
        mode: recent.profile,
        itemsRequested: recent.itemsRequested,
        customerName,
        id: resolvedCustomerId,
        range,
        start,
        end,
        timezone,
        when,
      });
  }
  const sales = await model.getCollection('sales');
  const unpaid = settlement === 'unpaid';
  // Invoice debt and tender allocations have their own amount definitions.
  const verifyReceipts = !unpaid && !collections && !resolvedEmployeeId;
  const validatedStages = [
    ...receiptValueStages(),
    {
      $set: {
        invalidReceipt: invalidReceiptValue(),
        amount: {
          $convert: { input: '$receiptAmount', to: 'double', onError: null, onNull: null },
        },
        currencyCode: {
          $cond: [
            { $eq: [{ $ifNull: ['$currencyCode', ''] }, ''] },
            '$currency_code',
            '$currencyCode',
          ],
        },
        currencyDigits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
      },
    },
  ];
  function checkRows(rows) {
    if (!verifyReceipts) return;
    for (const row of rows) {
      if (row.invalidReceipt) throw receiptError();
      const digits =
        Number.isInteger(row.currencyDigits) && row.currencyDigits >= 0 && row.currencyDigits <= 4
          ? row.currencyDigits
          : row.currencyCode
            ? currencyFractionDigits(row.currencyCode)
            : precision;
      row.amount = checkedAmount(row.receiptAmount, digits);
      if (row.allocations) {
        // One receipt can contribute to several methods. Validate every
        // portion before sending any export rows to the dashboard.
        row.allocations = row.allocations.map(({ k, v }) => ({
          method: String(k || 'Other').trim() || 'Other',
          amount: checkedAmount(v, digits).toFixed(digits),
        }));
        const minor = (amount) => BigInt(amount.replace('.', ''));
        if (
          row.allocations.reduce((sum, entry) => sum + minor(entry.amount), 0n) !==
          minor(row.amount.toFixed(digits))
        )
          throw receiptError();
      }
      delete row.invalidReceipt;
      delete row.receiptAmount;
    }
  }
  const tenderStages = recent?.creditKind
    ? creditReceipts(recent.creditKind)
    : tender
      ? receiptsByTender(tender, collections, net)
      : [];
  const pipeline = [
    ...(resolvedEmployeeId
      ? [
          ...model.employeeReceiptStages(match.date, resolvedEmployeeId),
          { $match: { seller: resolvedEmployeeId } },
          ...require('./ai-assist-employee-amounts').employeeAmounts(branch),
        ]
      : verifyReceipts || net
        ? [{ $match: match }, ...validatedStages]
        : [{ $match: match }, ...invoiceAmounts({ grossCollections: collections })]),
    ...tenderStages,
  ];
  if (intent === 'recorded_total' && measure === 'units_sold') {
    // Count every posted line before projection or ranking. A missing quantity
    // cannot be treated as zero, even on an otherwise valid receipt.
    const [summary] = await sales
      .aggregate(
        [
          ...pipeline,
          { $set: { items: { $cond: [{ $isArray: '$items' }, '$items', []] } } },
          { $unwind: { path: '$items', preserveNullAndEmptyArrays: true } },
          { $set: { rawUnits: { $ifNull: ['$items.item_quantity', '$items.quantity'] } } },
          {
            $set: {
              units: {
                $convert: { input: '$rawUnits', to: 'decimal', onNull: null, onError: null },
              },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: '$units' },
              invalid: {
                $max: {
                  $or: [
                    '$invalidReceipt',
                    {
                      $not: [
                        {
                          $in: [
                            { $type: '$rawUnits' },
                            ['int', 'long', 'double', 'decimal', 'string'],
                          ],
                        },
                      ],
                    },
                    { $not: [{ $gt: ['$units', 0] }] },
                  ],
                },
              },
            },
          },
        ],
        { maxTimeMS: 10000 }
      )
      .toArray();
    const units = Number(summary?.total ?? 0);
    if (
      summary?.invalid ||
      !Number.isSafeInteger(Math.round(units * 1000)) ||
      Math.round(units * 1000) / 1000 !== units
    )
      return {
        answer: 'I can’t verify the unit count. Check the quantities on the recorded receipts.',
        period: range.period,
      };
    return {
      answer: units + (units === 1 ? ' unit' : ' units') + ' sold ' + when + '.',
      period: range.period,
      metrics: [{ label: 'Units sold', value: String(units) }],
      scope: {
        measure,
        period_label: range.label,
        branch_id: String(branchId),
        from: start?.toISOString() ?? null,
        to: end.toISOString(),
        timezone,
      },
    };
  }
  const outletLabel = currencyCode(branch.currency) || currencySymbol(branch.currency);
  const outletCurrency = outletLabel === '₹' ? 'INR' : outletLabel;
  if (intent === 'export_sales') {
    if (sharedRange.after) match._id = { $gt: new ObjectId(sharedRange.after) };
    const rows = await sales
      .aggregate(
        [
          ...pipeline,
          { $sort: { _id: 1 } },
          { $limit: 101 },
          {
            $project: {
              sales_id: 1,
              invalidReceipt: 1,
              receiptAmount: 1,
              currencyDigits: 1,
              // Use the summary's currency key for CSV reconciliation.
              currencyCode: salesCurrencyGroup('$currencyCode'),
              date: 1,
              amount: 1,
              ...(sharedRange.payment_details
                ? {
                    allocations: {
                      $cond: ['$invalidReceipt', [], reportPaymentEntries('$receiptAmount')],
                    },
                  }
                : { items: receiptLines(true) }),
            },
          },
        ],
        { maxTimeMS: 30000 }
      )
      .toArray();
    checkRows(rows);
    const more = rows.length > 100;
    if (more) rows.pop();
    return {
      rows,
      after: more ? String(rows.at(-1)._id) : null,
      timezone,
      currency: outletCurrency,
    };
  }
  const receiptProjection = {
    $project: {
      sales_id: 1,
      ...(showInvoices ? { source_invoice_id: 1, customer_id: 1 } : {}),
      ...((verifyReceipts || resolvedEmployeeId) && { invalidReceipt: 1, receiptAmount: 1 }),
      ...(collections && { uncertain: 1 }),
      currencyCode: 1,
      currencyDigits: 1,
      date: 1,
      amount: 1,
      customer_name: 1,
      payment_mode: 1,
      payment_status: 1,
      ...(recent?.single
        ? { lines: receiptLines(), sale_process: 1, sales_total: 1, items_return_total: 1 }
        : {}),
      ...(recent?.printed ? { confirmedPrint: 1 } : {}),
    },
  };
  pipeline.push(receiptProjection);
  if (
    intent === 'recent_sales' ||
    (intent === 'customer_revenue' && (recent?.customerInvoices || invoiceSelector))
  ) {
    const list = recent || recentRequest(question) || { periodList: true };
    const customerLimit = list.customerInvoices && list.customerLimit;
    const count = customerLimit || (list.periodList ? 50 : reportQuantity(list.count));
    if (!Number.isInteger(count) || count < 1 || count > 100)
      throw Object.assign(new Error('Choose between 1 and 100 recent sales.'), { statusCode: 400 });
    const direction = earliest ? 1 : -1;
    const sort = { $sort: { date: direction, _id: direction } };
    const limit = { $limit: count + (list.periodList ? 1 : 0) };
    // Match stored payment fields before the cap so nonmatches never
    // consume a slot. Validate only the selected receipts and lookahead.
    const recentPipeline = resolvedEmployeeId
      ? [...pipeline, sort, limit]
      : verifyReceipts
        ? [pipeline[0], sort, ...tenderStages, limit, ...validatedStages, receiptProjection]
        : [pipeline[0], sort, ...pipeline.slice(1), limit];
    let rows;
    if (unpaid) {
      rows = await require('./ai-assist-receivables').outstandingRows(
        sales,
        match,
        { license: licenseId, branch_id: branchId },
        branch,
        count + (list.periodList ? 1 : 0)
      );
    } else if (list.printed) {
      // The queue is branch-scoped. Join only posted sales visible to this
      // license and outlet using the same amount checks as a receipt lookup.
      // Never read amounts, line items or customer data from printer payloads.
      const jobs = await model.getCollection('printjobs');
      // An older sale may be reprinted today. The calendar restricts the
      // confirmation, while session restrictions still apply to both dates.
      const saleScope = {
        ...match,
        license: licenseId,
        branch_id: branchId,
        date: { ...(sessionStart ? { $gte: sessionStart } : {}), $lte: end },
      };
      rows = await jobs
        .aggregate(
          [
            {
              $match: {
                branch_id: branchId,
                kind: 'bill',
                status: 'done',
                sale_id: { $type: 'objectId' },
                printed_at: {
                  $type: 'date',
                  ...(start ? { $gte: start } : {}),
                  $lte: new Date(Math.min(+end, Date.now())),
                },
              },
            },
            { $sort: { printed_at: -1, _id: -1 } },
            { $project: { sale_id: 1, printed_at: 1 } },
            {
              $lookup: {
                from: 'sales',
                localField: 'sale_id',
                foreignField: '_id',
                pipeline: [{ $match: saleScope }],
                as: 'sale',
              },
            },
            { $unwind: '$sale' },
            { $replaceWith: { $mergeObjects: ['$sale', { confirmedPrint: '$printed_at' }] } },
            ...pipeline.slice(1),
            { $limit: 1 },
          ],
          { maxTimeMS: 10000 }
        )
        .toArray();
    } else {
      rows = await sales.aggregate(recentPipeline, { maxTimeMS: 10000 }).toArray();
    }
    const currency = currencyCode(branch.currency) || currencySymbol(branch.currency);
    checkRows(rows);
    const more = rows.length > count;
    if (more) rows.pop();
    const customerList = list.customerInvoices || invoiceSelector?.field === 'phone';
    // A receipt and its invoice can have different numbers. Preserve the receipt
    // for sale actions and show only confirmed, readable invoice references.
    const numbers = new Map();
    if (showInvoices) {
      const linked = rows.filter((row) => /^[a-f0-9]{24}$/i.test(String(row.source_invoice_id)));
      if (linked.length) {
        const invoices = await model.getCollection('invoices');
        const docs = await invoices
          .find(
            {
              ...invoiceFilter,
              _id: { $in: linked.map((row) => new ObjectId(String(row.source_invoice_id))) },
            },
            { projection: { sale_id: 1, customer_id: 1, status: 1, invoice_id: 1 } }
          )
          .toArray();
        const { linkedInvoiceMatches } = require('./ai-assist-receivables');
        for (const row of linked) {
          const doc = docs.find(
            (d) => String(d._id) === String(row.source_invoice_id).toLowerCase()
          );
          if (
            linkedInvoiceMatches(doc, row._id, row.customer_id) &&
            typeof doc.invoice_id === 'string' &&
            /^[\w./-]{1,100}$/.test(doc.invoice_id)
          )
            numbers.set(row, doc.invoice_id);
        }
      }
    }
    const entries = rows.map((row) => {
      const label = row.currencyCode || currency;
      const digits =
        Number.isInteger(row.currencyDigits) && row.currencyDigits >= 0 && row.currencyDigits <= 4
          ? row.currencyDigits
          : row.currencyCode
            ? currencyFractionDigits(row.currencyCode)
            : precision;
      return {
        currency: label,
        currencyDigits: digits,
        id: String(row._id),
        ...(unpaid
          ? { balance: [label, row.balance.toFixed(digits)].filter(Boolean).join(' ') }
          : {}),
        ...(list.single ? { lines: row.lines || [] } : {}),
        ...(list.single && verifyReceipts ? returnBreakdown(row, label, digits) : {}),
        customer: String(row.customer_name || ''),
        payment: [row.payment_mode, row.payment_status]
          .filter((v) => typeof v === 'string' && v)
          .join(' · '),
        receipt: String(row.sales_id || row._id),
        ...(numbers.has(row) ? { invoiceNumber: numbers.get(row) } : {}),
        date: moment(row.date).tz(timezone).format('YYYY-MM-DD HH:mm'),
        amount: [label, row.amount.toFixed(digits)].filter(Boolean).join(' '),
      };
    });

    const total = list.totalOf && invoiceListTotal(list.totalOf, entries, rows, unpaid);
    const printNote =
      list.printed && entries.length
        ? moment(rows[0].confirmedPrint).tz(timezone).format('YYYY-MM-DD HH:mm z') +
          ' · Current sale details' +
          (tender ? ' · ' + when : '')
        : null;
    const defaultHeading = list.printed
      ? entries.length
        ? 'Last confirmed bill in the print queue'
        : 'No completed bill print matches a posted sale at this outlet for ' +
          when +
          '. Direct prints may be missing from the queue. Try a receipt number.'
      : unpaid
        ? (entries.length ? 'Outstanding invoices' : 'No outstanding invoices') +
          (customerList ? ' for ' + customerName : '') +
          (customerProduct ? ' containing ' + invoiceSelector.value : '') +
          ' · ' +
          when +
          (more ? ' (latest 50)' : '')
        : invoiceSelector && !customerList
          ? (entries.length ? 'Invoices' : 'No invoices') +
            (invoiceSelector.field === 'product' ? ' containing ' : ' matching number ') +
            invoiceSelector.value +
            ' · ' +
            when +
            (more ? ' (latest 50)' : '')
          : customerList
            ? (customerLimit || list.customerReceipts
                ? entries.length
                  ? 'Receipts'
                  : 'No receipts'
                : entries.length
                  ? 'Invoices'
                  : 'No invoices') +
              ' for ' +
              customerName +
              (customerProduct ? ' containing ' + invoiceSelector.value : '') +
              (paidOnly ? ' (paid)' : '') +
              ' · ' +
              when +
              (more ? ' (latest ' + count + ')' : '')
            : list.single && rows.length
              ? (recent?.displayed
                  ? 'Receipt ' + entries[0].receipt + ' at '
                  : 'Latest recorded sale at ') +
                (branch.branch_name || 'this outlet') +
                (tender ? ' · ' + when : '')
              : rows.length
                ? 'Latest sales at ' +
                  (branch.branch_name || 'this outlet') +
                  ' for ' +
                  when +
                  ' (' +
                  (more ? 'latest 50' : rows.length) +
                  ')'
                : 'No recorded sales for ' + when + '.';
    const heading = earliest
      ? rows.length
        ? (ownFirst ? 'Your first recorded sale at ' : 'First recorded sale at ') +
          (branch.branch_name || 'this outlet') +
          (sessionStart ? ' in your session' : '')
        : (ownFirst ? 'No sales recorded by you for ' : 'No recorded sales for ') + when + '.'
      : list.creditKind
        ? creditHeading(list.creditKind, entries.length, when, more)
        : defaultHeading;
    return {
      period: range.period,
      scope: {
        branch_id: String(branchId),
        from: start?.toISOString() ?? null,
        to: end.toISOString(),
        timezone,
        ...(unpaid || paidOnly || customerProduct || (invoiceSelector && !customerList)
          ? { invoice_selector: savedSelector }
          : {}),
        ...(tender ? { tender } : {}),
      },
      ...(customerList ? { customer_name: customerName, customer_id: resolvedCustomerId } : {}),
      recent_sales: {
        heading: total ? total + ' · ' + heading : heading,
        entries,
        ...(unpaid ? { outstanding: true } : {}),
        periodList: !!list.periodList,
        ...(customerLimit && { customerLimit }),
        ...(!list.single &&
        !list.periodList &&
        !customerList &&
        !invoiceSelector &&
        !employee &&
        entries.length
          ? { latest: count }
          : {}),
        ...(list.periodList &&
        !list.creditKind &&
        !customerList &&
        !invoiceSelector &&
        !tender &&
        ['today', 'yesterday'].includes(range.period) &&
        entries.length &&
        entries.every((row) => row.currency === currency && row.currencyDigits === precision)
          ? { day: moment(end).tz(timezone).format('YYYY-MM-DD') }
          : {}),
        ...(list.single ? { single: true } : {}),
        ...(list.printed ? { printed: true, printNote } : {}),
      },
      ...((list.single || customerList || invoiceSelector) && entries.length === 1
        ? { receipt_context: entries[0].id }
        : {}),
      ...(list.periodList && !list.creditKind && !customerList && !invoiceSelector
        ? { sales_export: { tender, empty: !entries.length } }
        : {}),
      answer: [
        ...(total ? [total] : []),
        heading,
        ...(printNote ? [printNote] : []),
        ...entries.map((row) =>
          [
            row.receipt,
            ...(row.invoiceNumber ? ['Invoice ' + row.invoiceNumber] : []),
            row.date,
            row.amount,
            ...(row.returnBreakdown
              ? [
                  'Sale total ' + row.returnBreakdown.original,
                  'Return amount ' + row.returnBreakdown.returned,
                ]
              : []),
            ...(unpaid ? ['Balance due ' + row.balance] : []),
          ].join(' | ')
        ),
      ].join('\n'),
    };
  }
  const receiptCurrency = salesCurrencyGroup(recordedCode(outletCurrency));
  const peakDay = intent === 'peak_sales_day';
  const peakHour = intent === 'peak_sales_hour';
  if (peakDay || peakHour) {
    pipeline.push(
      {
        $group: {
          _id: {
            currency: receiptCurrency,
            period: {
              $dateToString: {
                date: '$date',
                format: peakHour ? '%Y-%m-%d %H:00 %z' : '%Y-%m-%d',
                timezone,
              },
            },
          },
          invalidReceipt: { $max: '$invalidReceipt' },
          amount: { $sum: '$amount' },
          bills: { $sum: 1 },
          digits: { $max: '$currencyDigits' },
        },
      },
      {
        $project: {
          _id: '$_id.period',
          invalidReceipt: 1,
          currencyCode: '$_id.currency',
          currencyDigits: '$digits',
          amount: { $round: ['$amount', { $ifNull: ['$digits', precision] }] },
          bills: 1,
        },
      }
    );
  }
  const ranked = intent === 'top_bills';
  const count = ranked ? reportQuantity(rankedBillCount(question)) : 2;
  if (!Number.isInteger(count) || count < 1 || count > 20)
    throw Object.assign(new Error('Choose between 1 and 20 receipts to rank.'), {
      statusCode: 400,
    });
  const average = ['sales_averages', 'daily_sales_average', 'receipt_average'].includes(intent);
  if (
    intent === 'recorded_total' ||
    intent === 'employee_sales' ||
    intent === 'customer_revenue' ||
    collections ||
    average
  ) {
    const summaryDay =
      range.period === 'today' ||
      (range.period === 'yesterday' &&
        !sessionStart &&
        /\bday[ -]end (?:report|summary)\b/i.test(question));
    const summaries = await sales
      .aggregate(
        [
          ...pipeline,
          {
            $group: {
              _id: receiptCurrency,
              digits: { $max: '$currencyDigits' },
              ...((verifyReceipts || resolvedEmployeeId) && {
                invalidReceipt: { $max: '$invalidReceipt' },
              }),
              amount: { $sum: verifyReceipts ? '$receiptAmount' : '$amount' },
              count: { $sum: 1 },
              ...(collections && { uncertain: { $max: '$uncertain' } }),
              ...(intent === 'recorded_total' && summaryDay
                ? { highest: { $max: '$amount' } }
                : {}),
              ...(average ? { firstDate: { $min: '$date' } } : {}),
            },
          },
          { $sort: { _id: 1 } },
        ],
        { maxTimeMS: 10000 }
      )
      .toArray();
    const activity = intent === 'customer_revenue' && measure === 'customer_activity';
    if (
      activity ||
      (intent === 'recorded_total' &&
        (measure === 'receipt_count' || measure === 'paid_count' || receiptCountRequest(question)))
    ) {
      if (summaries.some((row) => row.invalidReceipt)) throw receiptError();
      const bills = summaries.reduce((total, row) => total + row.count, 0);
      const label = ['week', 'month', 'year'].includes(when) ? 'this ' + when : when;
      return {
        ...(activity && { customer_name: customerName, customer_id: resolvedCustomerId }),
        answer: activity
          ? (bills ? bills + (bills === 1 ? ' bill' : ' bills') : 'No bills') +
            ' recorded for ' +
            customerName +
            ' · ' +
            label +
            '.'
          : bills +
            (paidOnly ? ' paid' : '') +
            (bills === 1 ? ' bill' : ' bills') +
            ' recorded for ' +
            label +
            '.',
        period: range.period,
        metrics: [{ label: paidOnly ? 'Paid bills' : 'Bills', value: String(bills) }],
        scope: {
          measure: activity ? 'customer_activity' : paidOnly ? 'paid_count' : 'receipt_count',
          ...(tender ? { tender } : {}),
          period_label: range.label,
          branch_id: String(branchId),
          from: start?.toISOString() ?? null,
          to: end.toISOString(),
          timezone,
        },
      };
    }
    const firstReceipt =
      average && summaries.length
        ? new Date(Math.min(...summaries.map((row) => +row.firstDate)))
        : null;
    const daily =
      !tender && when === range.period && ['recorded_total', 'receipt_average'].includes(intent)
        ? require('./ai-assist-daily-report').dailyReport(question, intent, responseLanguage, when)
        : null;
    function currencyReport(summary) {
      const code = summary?._id || outletCurrency;
      const digits =
        Number.isInteger(summary?.digits) && summary.digits >= 0 && summary.digits <= 4
          ? summary.digits
          : code === outletCurrency
            ? precision
            : currencyFractionDigits(code);
      if ((verifyReceipts || resolvedEmployeeId || collections) && summary) {
        if (summary.invalidReceipt) throw receiptError();
        summary.amount = checkedAmount(summary.amount, digits);
      }
      const formatAmount = (value) => [code, value.toFixed(digits)].filter(Boolean).join(' ');
      const amount = formatAmount(summary?.amount || 0);
      const count = summary?.count || 0;
      if (average) {
        const money = (value) =>
          [code === outletCurrency ? currencySymbol(branch.currency) : code, value.toFixed(digits)]
            .filter(Boolean)
            .join(' ');
        const first = start || firstReceipt;
        const days = first
          ? moment(end)
              .tz(timezone)
              .startOf('day')
              .diff(moment(first).tz(timezone).startOf('day'), 'days') + 1
          : 0;
        const metrics = [];
        if (intent !== 'daily_sales_average' && count)
          metrics.push({
            label: 'Average per sale',
            value: money(salesRatio(summary.amount, count, digits)),
          });
        if (intent !== 'receipt_average' && days > 0)
          metrics.push({
            label: 'Average per day',
            value: money(salesRatio(summary?.amount || 0, days, digits)),
          });
        const periodName = ['week', 'month', 'year'].includes(when) ? 'this ' + when : when;
        const basis = amount + ' across ' + count + (count === 1 ? ' sale' : ' sales');
        const dailyBasis =
          intent !== 'receipt_average' && days > 0
            ? ' and ' +
              days +
              (days === 1 ? ' calendar day' : ' calendar days') +
              (!start ? ' since the first recorded sale' : '')
            : '';
        return {
          answer: daily
            ? daily.receipts(amount, count, metrics[0]?.value)
            : (count ? '' : 'No sales were recorded. ') +
              metrics
                .map((row) => row.label + ' ' + periodName + ': ' + row.value + '.')
                .join(' ') +
              ' Based on ' +
              basis +
              dailyBasis +
              '.',
          metrics,
          period: range.period,
          scope: {
            ...(tender ? { tender } : {}),
            period_label: range.label,
            branch_id: String(branchId),
            from: start?.toISOString() ?? null,
            to: end.toISOString(),
            timezone,
          },
        };
      }
      const label = collections
        ? (net ? 'Net ' : 'Gross ') + (tender === 'upi' ? 'UPI' : tender) + ' payments'
        : intent === 'employee_sales'
          ? 'Sales recorded by ' + employeeName
          : intent === 'customer_revenue'
            ? 'Recorded sales for ' + customerName
            : paidOnly
              ? 'Paid sales'
              : 'Total recorded sales';
      return {
        answer: daily
          ? daily.receipts(amount, count)
          : label +
            ' for ' +
            when +
            ' were ' +
            amount +
            ' across ' +
            count +
            ' ' +
            (count === 1 ? 'bill.' : 'bills.') +
            (collections
              ? ' Includes the ' +
                (tender === 'upi' ? 'UPI' : tender) +
                (net
                  ? ' portion of paid bills after returns, by sale date.'
                  : ' portion of split payments on recorded paid bills, before refunds.')
              : ''),
        period: range.period,
        metrics: [{ label: label + ' · ' + when, value: amount }],
        ...(intent === 'employee_sales'
          ? { employee_name: employeeName, employee_id: resolvedEmployeeId }
          : {}),
        ...(intent === 'customer_revenue'
          ? { customer_name: customerName, customer_id: resolvedCustomerId }
          : {}),
        ...(intent === 'recorded_total' && !paidOnly
          ? {
              sales_export: {
                tender,
                empty: count === 0,
                totals: count
                  ? [
                      {
                        currency: code || '',
                        digits,
                        bills: count,
                        amount: summary.amount.toFixed(digits),
                      },
                    ]
                  : [],
              },
            }
          : {}),
        ...(!paidOnly &&
        (summaryDay || range.period === 'all_time') &&
        intent === 'recorded_total' &&
        !tender
          ? {
              sales_summary: {
                ...(daily && { labels: daily.summaryLabels }),
                amount,
                bills: count,
                outlet: branch.branch_name,
                period: when,
                ...(summaryDay
                  ? {
                      day: moment(end).tz(timezone).format('YYYY-MM-DD'),
                      average: count
                        ? formatAmount(salesRatio(summary.amount, count, digits))
                        : null,
                      highest: count ? formatAmount(summary.highest) : null,
                    }
                  : {}),
              },
            }
          : {}),
        scope: {
          ...(paidOnly && { measure: 'paid_amount' }),
          ...(collections && { collection_basis: net ? 'net' : 'gross' }),
          ...(tender ? { tender } : {}),
          period_label: range.label,
          branch_id: String(branchId),
          from: start?.toISOString() ?? null,
          to: end.toISOString(),
          timezone,
        },
      };
    }
    if (collections && summaries.some((row) => row.uncertain)) {
      const affected = summaries
        .filter((row) => row.uncertain)
        .map((row) => row._id || outletCurrency);
      return {
        period: range.period,
        metrics: [],
        ...(net &&
          ['today', 'yesterday'].includes(range.period) && {
            suggestions: [
              'Show payment mix ' + range.period,
              'Gross ' + tender + ' payments ' + range.period,
            ],
          }),
        answer:
          'I can’t verify ' +
          (net ? 'net ' : 'gross ') +
          tender +
          ' payments for ' +
          when +
          ' (' +
          affected.join(', ') +
          (net
            ? '). At least one receipt has an unverified balance, refund method or payment allocation. Review the payment breakdown.'
            : '). Check the original payment and returned amounts in Sales History.'),
      };
    }
    if (summaries.length <= 1) return currencyReport(summaries[0]);
    const reports = summaries.map(currencyReport);
    const { sales_summary, ...report } = reports[0];
    return {
      ...report,
      ...(report.sales_export && {
        sales_export: {
          ...report.sales_export,
          totals: reports.flatMap((row) => row.sales_export.totals),
        },
      }),
      answer: reports.map((row) => row.answer).join('\n'),
      metrics: reports.flatMap((row) => row.metrics),
      summary: 'Receipts for ' + when + ' were recorded in ' + summaries.length + ' currencies.',
      presentation: {
        version: 1,
        title: average ? 'Average sales by currency' : 'Sales by currency',
        columns: [
          'Currency',
          'Bills',
          ...reports[0].metrics.map((metric) => metric.label.split(' · ')[0]),
        ],
        rows: reports.map((row, i) => [
          summaries[i]._id,
          summaries[i].count,
          ...row.metrics.map((metric) => metric.value),
        ]),
      },
    };
  }
  const includeTotal =
    intent === 'largest_bill' &&
    /\b(?:and|also|plus|along with)\b/i.test(question) &&
    totalWords.test(question);
  if (includeTotal) {
    const periods = [
      ...question
        .toLowerCase()
        .matchAll(/\b(?:today|yesterday|(?:(?:this|last|previous)\s+)?(?:week|month|year))\b/g),
    ];
    if (new Set(periods.map((match) => match[0])).size > 1)
      throw Object.assign(
        new Error(
          'Choose one period for the sales total and largest bill, or ask for each period separately.'
        ),
        { statusCode: 400 }
      );
  }
  // Rank only verified receipts. Put incomplete rows behind every real bill,
  // including zero-value bills, and retain the group flag for disclosure.
  const sortBy =
    peakDay || peakHour
      ? { amount: -1, _id: 1 }
      : { invalidReceipt: 1, amount: -1, date: -1, _id: 1 };
  const groups = await sales
    .aggregate(
      [
        ...pipeline,
        {
          $group: {
            _id: receiptCurrency,
            digits: { $max: '$currencyDigits' },
            invalidReceipt: { $max: '$invalidReceipt' },
            rows: { $topN: { sortBy, output: '$$ROOT', n: count + 1 } },
            ...(includeTotal ? { total: { $sum: '$amount' }, count: { $sum: 1 } } : {}),
          },
        },
        { $sort: { _id: 1 } },
      ],
      { maxTimeMS: 10000 }
    )
    .toArray();
  const scope = {
    branch_id: String(branchId),
    from: start?.toISOString() ?? null,
    to: end.toISOString(),
    timezone,
  };
  if (!groups.length) {
    const zero = [outletCurrency, (0).toFixed(precision)].filter(Boolean).join(' ');
    return {
      answer:
        'No recorded bills with a valid total at this outlet for ' +
        when +
        '.' +
        (includeTotal
          ? ' Total recorded sales for the same period were ' + zero + ' across 0 bills.'
          : ''),
      period: range.period,
      scope,
      metrics: includeTotal ? [{ label: 'Total recorded sales', value: zero }] : [],
    };
  }
  function renderRank(group) {
    const { _id: currency } = group;
    const rows = group.rows.filter((row) => !row.invalidReceipt);
    const digits = Number.isInteger(group.digits) ? group.digits : currencyFractionDigits(currency);
    if (group.invalidReceipt && (includeTotal || peakDay || peakHour || !rows.length))
      throw receiptError();
    if (!peakDay && !peakHour) checkRows(rows);
    else for (const row of rows) row.amount = checkedAmount(row.amount, digits);
    if (includeTotal) group.total = checkedAmount(group.total, digits);
    const total = includeTotal ? group : null;
    const value = [currency, rows[0].amount.toFixed(digits)].filter(Boolean).join(' ');
    const tied = rows.filter((row) => row.amount === rows[0].amount);
    const where = branch.branch_name || 'this outlet';
    if (ranked) {
      const metrics = rows.slice(0, count).map((row) => ({
        label: String(row.sales_id || row._id),
        value: [currency, row.amount.toFixed(digits)].filter(Boolean).join(' '),
      }));
      const lines = metrics.map(
        ({ label, value }, index) => index + 1 + '. ' + label + ' · ' + value
      );
      if (rows.length > count && rows[count].amount === rows[count - 1].amount)
        lines.push(
          'More receipts share the last amount shown. The most recent receipts appear first for tied amounts.'
        );
      return {
        answer: 'Highest bills at ' + where + ' for ' + when + ':\n' + lines.join('\n'),
        period: range.period,
        scope,
        metrics,
        ranked_receipts: rows.slice(0, count).map((row) => String(row._id)),
      };
    }
    if (peakDay || peakHour) {
      const unit = peakHour ? 'hour' : 'day';
      const periods = tied.map(
        (row) => row._id + ' (' + row.bills + ' ' + (row.bills === 1 ? 'bill' : 'bills') + ')'
      );
      const answer =
        tied.length === 1
          ? 'The highest sales ' +
            unit +
            ' for ' +
            when +
            ' at ' +
            where +
            ' was ' +
            periods[0] +
            ', with ' +
            value +
            ' in recorded sales.'
          : (tied.length === 2 ? 'Two' : 'At least three') +
            ' ' +
            unit +
            's tied for highest sales at ' +
            where +
            ' for ' +
            when +
            ', with ' +
            value +
            ' each: ' +
            periods.join(', ') +
            '.';
      return {
        answer,
        period: range.period,
        scope,
        metrics: [{ label: peakHour ? 'Highest hourly sales' : 'Highest daily sales', value }],
      };
    }
    const labels = tied.map((row) => String(row.sales_id || row._id));
    const answer =
      'The largest bill for ' +
      when +
      ' at ' +
      where +
      ' was ' +
      value +
      '. ' +
      (tied.length === 1
        ? 'Receipt ' +
          labels[0] +
          '. Recorded at ' +
          moment(rows[0].date).tz(timezone).format('YYYY-MM-DD HH:mm:ss Z') +
          '.'
        : (tied.length === 2
            ? 'Two receipts share that amount'
            : 'At least three receipts share that amount') +
          ', including ' +
          (labels.length === 2 ? labels.join(' and ') : labels.join(', ')) +
          '. Specify the receipt number to print.');
    const metrics = [{ label: 'Largest bill', value }];
    let summary = '';
    if (total) {
      const amount = [currency, total.total.toFixed(digits)].filter(Boolean).join(' ');
      metrics.push({ label: 'Total recorded sales', value: amount });
      summary =
        ' Total recorded sales for the same period were ' +
        amount +
        ' across ' +
        total.count +
        ' ' +
        (total.count === 1 ? 'bill.' : 'bills.');
    }
    return {
      answer: answer + summary,
      period: range.period,
      scope,
      metrics,
      ...(tied.length === 1
        ? { receipt_context: String(rows[0]._id) }
        : { ranked_receipts: tied.map((row) => String(row._id)) }),
    };
  }
  const reports = groups.map((group) => {
    const report = renderRank(group);
    if (group.invalidReceipt)
      report.answer =
        'Only verified bills are ranked. Some receipt totals could not be verified. ' +
        report.answer;
    return report;
  });
  if (reports.length === 1) return reports[0];
  const receiptIds = reports.flatMap(
    (report) => report.ranked_receipts || (report.receipt_context ? [report.receipt_context] : [])
  );
  return {
    period: range.period,
    scope,
    answer: reports.map((report, index) => groups[index]._id + ' · ' + report.answer).join('\n'),
    metrics: reports.flatMap((report) => report.metrics),
    ...(receiptIds.length ? { ranked_receipts: receiptIds } : {}),
    ...(ranked
      ? {
          summary: 'Highest receipts for ' + when + ', ranked within each currency.',
          presentation: {
            version: 1,
            title: 'Highest receipts by currency',
            columns: ['Row', 'Currency', 'Receipt', 'Amount'],
            rows: reports
              .flatMap((report, i) =>
                report.metrics.map((metric) => [groups[i]._id, metric.label, metric.value])
              )
              .map((row, i) => [i + 1, ...row]),
          },
        }
      : {}),
  };
}
module.exports = {
  tenderNames,
  canReadCustomerRevenue,
  canReadReceipts,
  reportQuantity,
  employeeFilter,
  customerFilter,
  read,
  reportWindow,
  calendarOnly,
  hasExplicitWindow,
  rollingWindows,
  visibleSavedPeople,
};
