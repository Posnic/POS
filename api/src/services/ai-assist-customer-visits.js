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

function multiMethodRequest(question) {
  return /^(?:(?:can|could|would) you )?(?:(?:list|show|find|identify)(?: me)? (?:the |all )?|which |who (?:were|are) (?:the )?)(?:customers|shoppers|clients|buyers) (?:(?:who|that) )?(?:(?:have |had )?(?:used|paid (?:with|using))|use|using) (?:more than one|multiple|different|two or more) (?:payment (?:methods?|modes?|types?)|ways to pay|tenders?)(?: (?:today|yesterday|(?:this|last) (?:week|month|year)))?[?.!]*$/i.test(
    question.trim().replace(/\s+/g, ' ')
  );
}

// Keep the receipt label literal. Never widen a filtered question to all buyers.
function productBuyers(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(/^(?:(?:can|could|would) you (?:tell me )?)?(?:please )?/i, '');
  const query =
    /^(who|(?:which|how many(?: distinct| unique)?|list(?: all)?|show(?: me)?(?: all)?) (?:customers|buyers|clients|shoppers)(?: who| that)?) (?:bought|purchased) (.{1,100}?) (today|yesterday|(?:last|this) (?:week|month|year))$/i.exec(
      text
    );
  if (
    !query ||
    segments.matches(text) ||
    repeatGroup(query[2]) ||
    /^(?:something|anything|nothing|again|once|twice|more than .*|at least .*|.+ times?)$/i.test(
      query[2]
    ) ||
    /\b(?:across|branches|outlets|except|only|excluding|today|yesterday|between|since|before|after|by card|by cash|and|or)\b/i.test(
      query[2]
    )
  )
    return null;
  return { name: query[2], list: !/^how many/i.test(query[1]), period: query[3].toLowerCase() };
}

function buyerQuery(question) {
  if (productBuyers(question)) return 'distinct_buyers';
  const q = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(/^(?:can|could|would) you (?:tell me )?/i, '');
  if (
    /^(?:how many|count|(?:show (?:me )?)?(?:the )?number of) (?:distinct|unique|different) (?:customers|buyers|clients|shoppers)(?: (?:who )?(?:visited(?: (?:the|our) (?:shop|store))?|came in|shopped|bought(?: something)?|made (?:a purchase|purchases)|purchased))?(?: (?:today|yesterday|(?:this|last) (?:week|month|year)))?$/i.test(
      q
    )
  )
    return 'distinct_buyers';
  if (
    /^(?:which|who are(?: the)?|list(?: all)?|show(?: me)?(?: the| all)?|how many) (?:customers|clients|shoppers|buyers) (?:(?:who|that) )?(?:(?:(?:have )?never|haven['’]?t|have not) (?:purchased(?: anything)?|bought(?: anything)?|made (?:a purchase|any purchases|purchases))(?: yet)?|(?:have|with) (?:no|zero) purchases)$/i.test(
      q
    )
  )
    return 'unconverted_customers';
}

const namedAccount = { $type: 'string', $not: /^\s*(?:walk[- ]?in(?:[- ]customer)?|guest)?\s*$/i };

async function withoutPurchases(req) {
  const { licenseId, branchId } = req.tenantContext;
  const visible = await customerFilter(req.tenantContext, { name: namedAccount });
  // Match both legacy string IDs and ObjectIds without joining unrelated outlets.
  const [data] = await req.db
    .collection('customers')
    .aggregate(
      [
        { $match: visible },
        { $project: { name: 1, ids: ['$_id', { $toString: '$_id' }] } },
        {
          $lookup: {
            from: 'sales',
            localField: 'ids',
            foreignField: 'customer_id',
            pipeline: [
              {
                $match: {
                  license: licenseId,
                  branch_id: branchId,
                  ...postedSales(),
                  $expr: { $ne: [segments.buyer(), null] },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'purchase',
          },
        },
        { $match: { 'purchase.0': { $exists: false } } },
        {
          $facet: {
            total: [{ $count: 'n' }],
            rows: [{ $sort: { name: 1, _id: 1 } }, { $limit: 500 }],
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: 15000 }
    )
    .toArray();
  const count = data.total[0]?.n || 0;
  const answer =
    count +
    (count === 1 ? ' customer has' : ' customers have') +
    ' no recorded purchases at this outlet.';
  return {
    answer,
    summary: answer,
    metrics: [],
    customer_ids: data.rows.map((row) => String(row._id)),
    presentation: {
      version: 1,
      title: 'Customers without purchases',
      paginate: true,
      layout: 'visitHistory',
      columns: ['Customer', 'Recorded purchases'],
      rows: data.rows.map((row) => [row.name, row.purchase.length]),
      stats: [['Customers', count]],
      note:
        (count > 500 ? 'Showing the first 500. ' : '') +
        'All recorded dates at this outlet. Walk-ins, cancellations and fully returned bills are excluded.',
    },
  };
}

function birthdayPeriod(question) {
  const request = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const match =
    /^(?:(?:can|could|would) you )?(?:(?:show|list|find)(?: me)?(?: all| the)?|which|who are(?: the)?|how many) (?:(?:customers|clients|shoppers)(?: (?:who )?(?:have|with)(?: a| their)?| whose)? birthdays?|(?:customer|client) birthdays)(?: (?:fall|falling))?(?: (?:in|for|on))? (today|tomorrow|this month|next month)$/i.exec(
      request
    );
  return match?.[1].toLowerCase();
}

// Date-only birthdays keep their recorded day regardless of the outlet offset.
// Only names and month/day leave the report. Never add ages or contact fields.
async function birthdayReport(req, question, now) {
  const period = birthdayPeriod(question);
  if (!period)
    return {
      answer: 'Choose today, tomorrow, this month or next month for customer birthdays.',
      metrics: [],
    };
  const target = now.clone();
  if (period === 'tomorrow') target.add(1, 'day');
  if (period === 'next month') target.add(1, 'month');
  const month = period.endsWith('month');
  const suffix = target.format(month ? 'MM' : 'MM-DD');
  const visible = await customerFilter(req.tenantContext, {
    name: namedAccount,
    date_of_birth: {
      $type: 'string',
      $regex: month ? '^[0-9]{4}-' + suffix + '-[0-9]{2}$' : '^[0-9]{4}-' + suffix + '$',
      $lte: now.format('YYYY-MM-DD'),
    },
  });
  const [result] = await req.db
    .collection('customers')
    .aggregate(
      [
        { $match: visible },
        {
          $match: {
            $expr: {
              $eq: [
                {
                  $dateToString: {
                    format: '%Y-%m-%d',
                    date: {
                      $dateFromString: {
                        dateString: '$date_of_birth',
                        format: '%Y-%m-%d',
                        onError: null,
                        onNull: null,
                      },
                    },
                  },
                },
                '$date_of_birth',
              ],
            },
          },
        },
        { $project: { name: 1, day: { $substrBytes: ['$date_of_birth', 8, 2] } } },
        {
          $facet: {
            total: [{ $count: 'n' }],
            rows: [{ $sort: { day: 1, name: 1, _id: 1 } }, { $limit: 500 }],
          },
        },
      ],
      { maxTimeMS: 15000, allowDiskUse: true }
    )
    .toArray();
  const count = result.total[0]?.n || 0;
  const label = month ? 'in ' + target.format('MMMM') : 'on ' + target.format('D MMMM');
  const answer = count
    ? count + ' customer ' + (count === 1 ? 'birthday ' : 'birthdays ') + label + '.'
    : 'No recorded customer birthdays ' + label + '.';
  return {
    answer,
    summary: answer,
    metrics: [],
    ...(count
      ? {
          presentation: {
            version: 1,
            title: 'Customer birthdays',
            layout: 'visitHistory',
            paginate: true,
            columns: ['Customer', 'Birthday'],
            rows: result.rows.map((row) => [
              row.name,
              Number(row.day) + ' ' + target.format('MMM'),
            ]),
            stats: [['Customers', count]],
            note:
              (count > 500 ? 'Showing the first 500. ' : '') +
              'Only visible accounts with a valid recorded birthday are included.',
          },
        }
      : {}),
  };
}

function priorBuyerRequest(question) {
  if (typeof question !== 'string' || question.length > 220) return;
  const q = question
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?.!।]+$/u, '');
  const en =
    /^(?:which|show|list|identify) (?:the )?(?:customers|shoppers|buyers) (?:who )?(?:bought|shopped|made purchases) (this|last) (month|week|year) and (?:also )?(?:(?:bought|shopped) )?before (?:\1 \2|then)$/i.exec(
      q
    );
  if (en)
    return {
      locale: 'en',
      period: (en[1].toLowerCase() === 'last' ? 'last_' : '') + en[2].toLowerCase(),
    };
  if (
    /^इस महीने (?:रेपीट |रिपीट )?(?:कस्टमर्स|ग्राहक)(?: पहचानें| दिखाएँ)?,? जो पहले भी (?:खरीदारी कर चुके हैं|खरीद चुके हैं)$/u.test(
      q
    )
  )
    return { locale: 'hi', period: 'month' };
  if (
    /^இந்த மாத(?:த்தில்|ம்) (?:ரெபீட் |ரிப்பீட் )?(?:கஸ்டமர்ஸ்|வாடிக்கையாளர்கள்) (?:அடையாளம் காணுங்கள்|காட்டுங்கள்),? அவர்கள் (?:முன்பேவும்|முன்பும்|ஏற்கனவே) வாங்கியிருக்கிறார்கள்$/u.test(
      q
    )
  )
    return { locale: 'ta', period: 'month' };
}

function priorBuyerGuide(question, preference) {
  const request = priorBuyerRequest(question);
  if (!request) return;
  const locale = !preference || preference === 'auto' ? request.locale : preference;
  const period = request.period.startsWith('last_')
    ? request.period.replace('_', ' ')
    : 'this ' + request.period;
  if (locale === 'hi' && request.period === 'month')
    return 'Sales History में इस महीने खरीदने वाले ग्राहकों को देखें।\nहर ग्राहक का इस महीने से पहले का कोई मान्य बिल भी जाँचें।';
  if (locale === 'ta' && request.period === 'month')
    return 'Sales History இல் இந்த மாதம் வாங்கிய வாடிக்கையாளர்களைப் பாருங்கள்.\nஇம்மாதத்திற்கு முன்பும் அவர்கள் வாங்கியதை உறுதிப்படுத்துங்கள்.';
  return (
    'Open Sales History and find customers who bought ' +
    period +
    '.\nCheck each account for a completed sale before that period.'
  );
}

function visitIntent(question) {
  if (priorBuyerRequest(question)) return 'returning_customers';
  if (birthdayPeriod(question)) return 'customer_birthdays';
  const buyerIntent = buyerQuery(question);
  if (buyerIntent) return buyerIntent;
  if (multiMethodRequest(question)) return 'multi_method_customers';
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
  if (intent === 'customer_birthdays') return birthdayReport(req, question, now);
  const distinct = intent === 'distinct_buyers';
  let product = distinct && productBuyers(question);
  if (product) selected = { period: require('./ask-posnic.service').periodFrom(product.period) };
  if (distinct && !product && selected?.buyerScope) {
    const { branch_id, timezone, buyerProduct } = selected.buyerScope;
    if (branch_id !== String(req.tenantContext.branchId) || timezone !== zone)
      throw Object.assign(new Error('Ask again in the current outlet.'), { statusCode: 409 });
    product = buyerProduct;
  }
  if (distinct || intent === 'unconverted_customers') {
    if (!product && buyerQuery(question) !== intent)
      return {
        answer:
          'Ask for distinct buyers in one calendar period or customers with no recorded purchases at this outlet.',
        metrics: [],
      };
    if (!distinct) return withoutPurchases(req);
  }
  const methods = intent === 'multi_method_customers';
  if (methods && !multiMethodRequest(question))
    return {
      answer: 'Choose a single calendar period for customers who used multiple payment methods.',
      metrics: [],
    };
  const inactive = intent === 'lapsed_customers';
  const prior =
    intent === 'returning_customers' &&
    (priorBuyerRequest(question) ||
      (selected?.priorPurchase && { period: selected.period, locale: 'en' }));
  if (prior) {
    if (selected?.preference && selected.preference !== 'auto')
      prior.locale = ['hi', 'ta'].includes(selected.preference) ? selected.preference : 'en';
    selected = { period: prior.period };
  }
  const repeat = intent === 'repeat_buyers';
  const group = selected?.group || (repeat ? 'all' : 'separate');
  const singleDay = repeat && group === 'same';
  let range;
  if (prior || distinct || methods || repeat || (!inactive && selected?.group)) {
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
        prior ? '' : product ? product.period : question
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
  if (methods) return methodCustomers(req, range, filter, zone, selected.period);
  const recordedName = product && {
    $regex: '^' + product.name.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '$',
    $options: 'i',
  };
  // Collapse older bills into one marker per customer. Display only
  // shopping days and posted bills inside the requested outlet period.
  const dayKey = { $dateToString: { date: '$date', timezone: zone, format: '%Y-%m-%d' } };
  const [data] = await req.db
    .collection('sales')
    .aggregate(
      [
        {
          $match: {
            license: licenseId,
            branch_id: branchId,
            ...(product
              ? {
                  items: {
                    $elemMatch: {
                      $or: [{ item_name: recordedName }, { item_name: null, name: recordedName }],
                    },
                  },
                }
              : {}),
            ...postedSales(),
            date: { $lte: to.toDate(), ...(inactive || prior ? {} : { $gte: from.toDate() }) },
          },
        },
        {
          $group: {
            _id: {
              person: segments.buyer(),
              day: prior ? { $cond: [{ $lt: ['$date', from.toDate()] }, null, dayKey] } : dayKey,
            },
            bills: { $sum: 1 },
          },
        },
        { $match: { '_id.person': { $ne: null } } },
        {
          $group: {
            _id: '$_id.person',
            ...(prior
              ? {
                  earlier: { $max: { $eq: ['$_id.day', null] } },
                  days: { $sum: { $cond: ['$_id.day', 1, 0] } },
                  bills: { $sum: { $cond: ['$_id.day', '$bills', 0] } },
                }
              : { days: { $sum: 1 }, bills: { $sum: '$bills' } }),
            last: { $max: '$_id.day' },
          },
        },
        {
          $match: prior
            ? { earlier: true, days: { $gte: 1 } }
            : distinct
              ? { bills: { $gte: 1 } }
              : inactive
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
            'account.name': namedAccount,
          },
        },
        {
          $facet: {
            count: [{ $group: { _id: null, value: { $sum: 1 }, bills: { $sum: '$bills' } } }],
            ...(distinct && !product?.list
              ? {}
              : {
                  rows: [
                    { $sort: inactive ? { last: 1, _id: 1 } : { days: -1, last: -1, _id: 1 } },
                    { $limit: 500 },
                  ],
                }),
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: 15000 }
    )
    .toArray();
  const count = data.count[0]?.value || 0;
  const start = from.format('YYYY-MM-DD');
  if (distinct) {
    const end = to.format('YYYY-MM-DD');
    const answer =
      count +
      ' distinct ' +
      (count === 1 ? 'buyer' : 'buyers') +
      (product ? ' for “' + product.name + '”' : '') +
      ' here ' +
      (start === end ? 'on ' + start : 'from ' + start + ' through ' + end) +
      '.\nExcludes walk-ins and unnamed sales.';
    return {
      answer,
      summary: answer,
      metrics: [],
      ...(product?.list
        ? {
            customer_ids: data.rows.map((r) => String(r._id)),
            presentation: {
              version: 1,
              title: 'Buyers of ' + product.name,
              layout: 'visitHistory',
              paginate: true,
              columns: ['Customer', 'Last purchase', 'Shopping days', 'Bills'],
              rows: data.rows.map((r) => [r.account.name, r.last, r.days, r.bills]),
              note:
                (count > 500 ? 'Showing the first 500. ' : '') +
                'Matches the exact product name recorded at checkout. Counts posted bills containing the item, excluding cancelled and fully returned bills.',
            },
          }
        : {}),
      period: selected.period,
      scope: {
        ...(product ? { buyerProduct: { name: product.name, list: product.list } } : {}),
        branch_id: String(branchId),
        from: from.toISOString(),
        to: to.toISOString(),
        timezone: zone,
      },
    };
  }
  const title = inactive
    ? 'Inactive customers'
    : singleDay
      ? 'Same-day repeat buyers'
      : repeat
        ? 'Repeat buyers'
        : 'Returning customers';
  const periodLabel = start + ' – ' + to.format('YYYY-MM-DD');
  const priorSummary =
    prior &&
    {
      en:
        count +
        (count === 1 ? ' customer' : ' customers') +
        ' bought during ' +
        periodLabel +
        ' and before this period.',
      hi: count + ' ग्राहकों ने ' + periodLabel + ' में और इससे पहले भी खरीदारी की।',
      ta:
        count + ' வாடிக்கையாளர்கள் ' + periodLabel + ' காலத்திலும் அதற்கு முன்பும் வாங்கியுள்ளனர்.',
    }[prior.locale];
  const answer =
    priorSummary ||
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
      ...(prior ? { priorPurchase: true } : {}),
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
        (prior ? 'Days and bills cover only the selected period. ' : '') +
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

async function methodCustomers(req, { from, to }, filter, zone, period) {
  const { licenseId, branchId } = req.tenantContext;
  const { receiptValueStages, invalidReceiptValue } = require('./ai-assist-recorded-sales');
  const { reportPaymentEntries } = require('../helpers/reportable-sales');
  // Group by account ID, never by display name. Reuse the payment report's
  // reconciled tender portions so an ambiguous split return adds no method.
  const [data] = await req.db
    .collection('sales')
    .aggregate(
      [
        {
          $match: {
            license: licenseId,
            branch_id: branchId,
            ...postedSales(),
            payment_status: /^paid$/i,
            date: { $gte: from.toDate(), $lte: to.toDate() },
          },
        },
        ...receiptValueStages(),
        {
          $project: {
            buyer: segments.buyer(),
            entries: {
              $cond: [
                { $or: [invalidReceiptValue(), { $lte: ['$receiptAmount', 0] }] },
                [],
                reportPaymentEntries(),
              ],
            },
          },
        },
        { $match: { buyer: { $ne: null } } },
        { $unwind: '$entries' },
        {
          $project: {
            buyer: 1,
            method: {
              $toLower: {
                $trim: {
                  input: {
                    $cond: [{ $eq: [{ $type: '$entries.k' }, 'string'] }, '$entries.k', ''],
                  },
                },
              },
            },
            amount: {
              $convert: { input: '$entries.v', to: 'decimal', onError: null, onNull: null },
            },
          },
        },
        {
          $match: {
            amount: { $gt: 0 },
            method: {
              $nin: [
                '',
                'other',
                'unknown',
                'unallocated after return',
                'unreconciled payment',
                'split',
                'multiple',
                'on account',
                'unpaid',
              ],
            },
          },
        },
        { $group: { _id: '$buyer', methods: { $addToSet: '$method' } } },
        { $match: { 'methods.1': { $exists: true } } },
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
            'account.name': namedAccount,
          },
        },
        {
          $facet: {
            count: [{ $count: 'value' }],
            rows: [{ $sort: { 'account.name': 1, _id: 1 } }, { $limit: 500 }],
          },
        },
      ],
      { allowDiskUse: true, maxTimeMS: 15000 }
    )
    .toArray();
  const count = data.count[0]?.value || 0;
  const answer =
    count +
    ' ' +
    (count === 1 ? 'customer used' : 'customers used') +
    ' multiple payment methods ' +
    (from.isSame(to, 'day')
      ? 'on ' + from.format('YYYY-MM-DD')
      : 'from ' + from.format('YYYY-MM-DD') + ' through ' + to.format('YYYY-MM-DD')) +
    '.';
  return {
    answer,
    summary: answer,
    metrics: [],
    period,
    customer_ids: data.rows.map((r) => String(r._id)),
    scope: {
      branch_id: String(branchId),
      from: from.toISOString(),
      to: to.toISOString(),
      timezone: zone,
    },
    presentation: {
      version: 1,
      title: 'Payment methods',
      paginate: true,
      layout: 'visitHistory',
      columns: ['Customer', 'Methods'],
      rows: data.rows.map((r) => [
        r.account.name,
        r.methods
          .sort()
          .map((m) => (m === 'upi' ? 'UPI' : m[0].toUpperCase() + m.slice(1)))
          .join(', '),
      ]),
      note:
        (count > 500 ? 'Showing the first 500. ' : '') +
        'Counts positive, reconciled payments on paid bills, including split bills. Excludes walk-ins and unallocated returns.',
    },
  };
}

module.exports = {
  productBuyers,
  canRead,
  multiMethodRequest,
  visitIntent,
  priorBuyerGuide,
  read,
  repeatFollow,
  repeatGroup,
  groupOptions,
};
