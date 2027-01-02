'use strict';
const { canSeeFinancials } = require('../utils/access-resolver');
const { postedSales } = require('../helpers/reportable-sales');
const {
  recordedCode,
  receiptAmountExpression,
  invalidReceiptValue,
} = require('./ai-assist-recorded-sales');

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const platform = require('./ask-posnic-platform.service');
const moment = require('moment-timezone');
const { policy, toMinor, fromMinor } = require('../utils/currency');

const variants = (id) =>
  ObjectId.isValid(String(id)) ? [String(id), new ObjectId(String(id))] : [String(id)];
const forbidden = (message) => Object.assign(new Error(message), { statusCode: 403 });

// Owners also have explicit branch assignments. Never widen access from a role
// or from outlet IDs supplied in a question, body, token, or conversation.
async function authorized(req, { directory = false } = {}) {
  const scope = platform.scope(req);
  const db = await BaseModel.getDb();
  const user = await db.collection('users').findOne(
    {
      _id: { $in: variants(scope.user_id) },
      license: { $in: variants(scope.license) },
      isActive: { $ne: false },
      status: { $in: ['active', null] },
    },
    { projection: { status: 1, role: 1, usertype: 1, access: 1, branch_access: 1 } }
  );
  const financials = canSeeFinancials(user);
  if (
    !require('./ai-assist-operator').activeOperator(user) ||
    (!directory && (!financials || user.access?.sales?.session_filter === true))
  )
    throw forbidden(
      'Outlet comparison requires financial access without a single-session restriction.'
    );
  if (!platform.capabilityAllowed(await platform.getPreferences(req), 'insights', user))
    throw forbidden('Insights are not enabled for your role.');
  const ids = [
    ...new Set(
      (user.branch_access || []).map((entry) => String(entry.branch_id || '')).filter(Boolean)
    ),
  ];
  if (!ids.includes(scope.branch_id))
    throw forbidden('Your current outlet is no longer available.');
  if (!directory && ids.length > 100)
    throw Object.assign(new Error('Outlet comparison supports up to 100 assigned outlets.'), {
      statusCode: 400,
    });
  const branches = await db
    .collection('branches')
    .find(
      {
        _id: { $in: ids.flatMap(variants) },
        license: { $in: variants(scope.license) },
        isActive: { $ne: false },
        status: { $nin: ['inactive', 'suspended', 'deleted'] },
      },
      {
        projection: {
          branch_name: 1,
          currency: 1,
          currencyCode: 1,
          currency_code: 1,
          currencyDigits: 1,
          currency_digits: 1,
        },
      }
    )
    .sort({ branch_name: 1, _id: 1 })
    .toArray();
  if (!branches.some((branch) => String(branch._id) === scope.branch_id))
    throw forbidden('Your current outlet is unavailable.');
  return { db, scope, branches, user };
}

function asksBranchCount(question) {
  return require('./ai-assist-directory-language').branchCount(question);
}

async function countBranches(req, { currentOnly = false } = {}) {
  const { branches, scope } = await authorized(req, { directory: true });
  const outlets = branches.map((row) => ({
    branch_id: String(row._id),
    outlet: row.branch_name || 'Unnamed outlet',
  }));
  if (currentOnly) {
    const current = outlets.find((row) => row.branch_id === scope.branch_id);
    return {
      intent: 'branch_count',
      mode: 'direct',
      scope: { outlets: [current] },
      answer: 'Your current branch is ' + current.outlet + '.',
    };
  }
  const preview = outlets
    .slice(0, 10)
    .map((row) => row.outlet + (row.branch_id === scope.branch_id ? ' (current)' : ''));
  return {
    intent: 'branch_count',
    mode: 'direct',
    scope: { outlets },
    answer:
      'You have access to ' +
      outlets.length +
      ' active ' +
      (outlets.length === 1 ? 'branch' : 'branches') +
      ' in this shop.\n' +
      preview.join(', ') +
      (outlets.length > preview.length
        ? '\n… and ' + (outlets.length - preview.length) + ' more.'
        : ''),
  };
}
function invalidReceipt() {
  return Object.assign(
    new Error(
      'I couldn’t verify the branch comparison. Check receipt totals and currency precision in Sales History, then run the report again.'
    ),
    { statusCode: 409 }
  );
}
async function read(req, range, timezone) {
  const { db, scope, branches } = await authorized(req);
  const from = new Date(range.start_date),
    to = new Date(range.end_date);
  if (!Number.isFinite(+from) || !Number.isFinite(+to) || from > to || +to - +from > 367 * 86400000)
    throw Object.assign(new Error('A valid report period of up to one year is required.'), {
      statusCode: 400,
    });
  const rows = await db
    .collection('sales')
    .aggregate(
      [
        {
          $match: {
            license: { $in: variants(scope.license) },
            branch_id: { $in: branches.flatMap((branch) => variants(branch._id)) },
            date: { $gte: from, $lte: to },
            ...postedSales(),
          },
        },
        {
          // Resolve the payable balance once, including partial returns. Retain
          // only the grouping fields and reject non-monetary BSON values.
          $project: {
            _id: 0,
            branch_id: 1,
            date: 1,
            currencyCode: 1,
            currency_code: 1,
            currencyDigits: 1,
            currency_digits: 1,
            receiptAmount: receiptAmountExpression(),
          },
        },
        {
          $group: {
            _id: { branch: { $toString: '$branch_id' }, currency: recordedCode('') },
            precisions: { $addToSet: { $ifNull: ['$currencyDigits', '$currency_digits'] } },
            transactions: { $sum: 1 },
            amount: { $sum: '$receiptAmount' },
            invalid: { $max: invalidReceiptValue() },
            latest_sale: { $max: '$date' },
          },
        },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  const rowsByBranch = new Map();
  for (const row of rows) {
    const id = row._id.branch;
    if (!rowsByBranch.has(id)) rowsByBranch.set(id, []);
    rowsByBranch.get(id).push(row);
  }
  return {
    outlets: branches.flatMap((branch) => {
      const outlet = policy(branch);
      const home = outlet.currencyCode || outlet.currencySymbol;
      const branchId = String(branch._id);
      const totals = new Map();
      for (const row of rowsByBranch.get(branchId) || []) {
        const currency = row._id.currency === '' ? home : row._id.currency;
        const precision = row.precisions.filter((d) => d != null);
        if (
          row.invalid ||
          typeof currency !== 'string' ||
          precision.length > 1 ||
          precision.some((d) => !Number.isInteger(d) || d < 0 || d > 4)
        )
          throw invalidReceipt();
        const digits = policy({
          currencyCode: currency,
          currencyDigits: precision[0] ?? (currency === home ? outlet.currencyDigits : undefined),
        }).currencyDigits;
        const total = totals.get(currency) || {
          amount: 0,
          transactions: 0,
          digits,
          latest_sale: null,
        };
        if (total.digits !== digits) throw invalidReceipt();
        try {
          total.amount += toMinor(String(row.amount), { currencyDigits: digits });
        } catch (error) {
          if (error.message !== 'Invalid amount') throw error;
          throw invalidReceipt();
        }
        if (!Number.isSafeInteger(total.amount)) throw invalidReceipt();
        total.transactions += row.transactions;
        total.digits = Math.max(total.digits, digits);
        if (!total.latest_sale || row.latest_sale > total.latest_sale)
          total.latest_sale = row.latest_sale;
        totals.set(currency, total);
      }
      if (!totals.has(home))
        totals.set(home, {
          amount: 0,
          transactions: 0,
          digits: outlet.currencyDigits,
          latest_sale: null,
        });
      return Array.from(totals, ([currency, total]) => ({
        branch_id: branchId,
        outlet: branch.branch_name || 'Unnamed outlet',
        currency,
        ...total,
        amount: fromMinor(total.amount, { currencyDigits: total.digits }),
      }));
    }),
    from: from.toISOString(),
    to: to.toISOString(),
    timezone: moment.tz.zone(timezone) ? timezone : 'UTC',
    as_of: new Date().toISOString(),
  };
}

// Compare like currencies across adjacent completed periods, retaining outlets
// with no receipts and currencies that disappeared in the second period.
async function performance(req, prior, range, zone) {
  const period = (r) => read(req, { start_date: r.starting_date, end_date: r.ending_date }, zone);
  const [before, current] = await Promise.all([period(prior), period(range)]);
  const ids = (data) => [...new Set(data.outlets.map((row) => row.branch_id))].sort();
  const branchIds = ids(current);
  if (JSON.stringify(ids(before)) !== JSON.stringify(branchIds))
    throw forbidden('Outlet assignments changed.');
  const currencies = new Map();
  for (const [key, data] of [
    ['before', before],
    ['now', current],
  ]) {
    for (const row of data.outlets) {
      if (!currencies.has(row.currency)) currencies.set(row.currency, new Map());
      const records = currencies.get(row.currency);
      if (!records.has(row.branch_id)) records.set(row.branch_id, {});
      records.get(row.branch_id)[key] = row;
    }
  }
  const tables = [];
  for (const [currency, records] of [...currencies].sort(([a], [b]) =>
    String(a).localeCompare(String(b))
  )) {
    const rows = [],
      declines = [];
    for (const { before, now } of records.values()) {
      const digits = Math.max(before?.digits ?? 0, now?.digits ?? 0);
      const minor = (amount) => BigInt(toMinor(amount ?? 0, { currencyDigits: digits }));
      const a = minor(before?.amount),
        b = minor(now?.amount);
      const delta = b - a,
        count = now?.transactions || 0;
      const money = (value) => {
        const str = String(value).padStart(digits + 1, '0');
        return digits ? str.slice(0, -digits) + '.' + str.slice(-digits) : str;
      };
      if (delta < 0n) {
        // Reprice the current number of bills at the previous exact average.
        // Round once, then take the remainder so both effects reconcile.
        const n = BigInt(before.transactions);
        const atPriorAverage = (a * BigInt(count) + n / 2n) / n;
        const volume = atPriorAverage - a,
          basket = b - atPriorAverage;
        const signed = (v) => (v < 0n ? '-' : v > 0n ? '+' : '') + money(v < 0n ? -v : v);
        const action = !count
          ? 'No bills. Check opening hours, currency and receipt sync.'
          : volume < 0n && basket < 0n && basket === volume
            ? 'Review quieter shifts, discounts and returns.'
            : volume < basket
              ? 'Compare bill counts by shift and check trading hours.'
              : 'Check discounts, returns and the mix of items sold.';
        declines.push([
          before.outlet,
          signed(delta),
          'Bill count ' + signed(volume) + ', average bill ' + signed(basket) + '. ' + action,
        ]);
      }
      const change = a ? (10000n * (delta < 0n ? -delta : delta) + a / 2n) / a : null;
      const pct =
        change === null
          ? b
            ? 'New'
            : 'No sales'
          : (delta < 0n ? '-' : delta > 0n ? '+' : '') +
            String(change / 100n) +
            '.' +
            String(change % 100n).padStart(2, '0') +
            '%';
      rows.push([
        (now || before).outlet,
        money(a),
        money(b),
        pct,
        String(count),
        count ? money((b + BigInt(Math.floor(count / 2))) / BigInt(count)) : '—',
      ]);
    }
    rows.sort((a, b) => a[0].localeCompare(b[0]));
    tables.push({
      title: 'Recorded sales · ' + (currency || 'Outlet currency'),
      columns: ['Branch', 'Previous', 'Current', 'Change', 'Bills', 'Avg. bill'],
      rows,
      note: 'Bills and average bill refer to the current period. New means no sales in the prior period.',
    });
    if (declines.length)
      tables.push({
        title: 'Sales declines · ' + (currency || 'Outlet currency'),
        columns: ['Branch', 'Change', 'Contributions and next check'],
        rows: declines.sort((a, b) => a[0].localeCompare(b[0])),
        note: 'Bill count uses the previous average. The remaining change reflects average bill size. These are rounded contributions. Check the largest decline first.',
      });
  }
  const day = (d) => moment.tz(d, zone).format('D MMM YYYY');
  return {
    tables,
    branchIds,
    metrics: [],
    source: 'Recorded sales in assigned outlets',
    answer:
      'Reviewing ' +
      branchIds.length +
      ' assigned ' +
      (branchIds.length === 1 ? 'branch' : 'branches') +
      ' against ' +
      day(prior.starting_date) +
      ' through ' +
      day(prior.ending_date) +
      '. Sales reflect returns. Unsynced receipts are excluded. Each currency is shown separately.',
  };
}

// Match a whole outlet comparison before receipt or product superlatives.
// Leave named outlets, filters and other financial measures to their own reports.
function rankingRequest(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/^(?:please |can you |could you )/, '')
    .replace(/(?:^| )(?:today|yesterday|(?:this|last) (?:week|month|year))$/, '')
    .trim();
  if (
    /^compare (?:all )?(?:my |our |the )?(?:stores|branches|shops|outlets)(?: by (?:sales|revenue))?$/.test(
      text
    ) ||
    /^how (?:are|were) (?:all )?(?:my |our |the )?(?:stores|branches|shops|outlets) (?:doing|performing)$/.test(
      text
    )
  )
    return { intent: 'outlet_comparison' };
  const fullList =
    /^(?:rank|compare|sort) (?:my |the |our )?(?:branches|stores|shops|outlets|locations) by (?:average|avg) (?:bill|receipt|sale|transaction)(?: size| value| amount)?$/.test(
      text
    );
  if (fullList) return { intent: 'outlet_sales_ranking', highest: true, average: true };
  const match =
    /^(?:which|what) (?:of (?:my|our|the) )?(?:branch(?:es)?|outlets?|stores?|shops?|locations?) (.+)$/.exec(
      text
    );
  if (!match) return;
  const predicate = match[1]
    .replace(/^(?:is|was|has|had|did|does|are|were) /, '')
    .replace(/^the /, '');
  const average =
    /^(highest|lowest|largest|smallest|biggest|best|worst) (?:average|avg) (?:bill|sale|receipt|transaction)(?: value| amount| size)?$/.exec(
      predicate
    );
  if (average)
    return {
      intent: 'outlet_sales_ranking',
      highest: /^(?:highest|largest|biggest|best)$/.test(average[1]),
      average: true,
    };
  const bills =
    /^(most|fewest|least|highest number of|lowest number of) (?:recorded |completed )?(?:bills|transactions|receipts|checkouts)$/.exec(
      predicate
    );
  if (bills) return { intent: 'outlet_bill_ranking', highest: /^(?:most|highest)/.test(bills[1]) };
  const sales =
    /^(?:sold|selling|sells|sell|made|making|makes|bringing in|brought in) (?:the )?(most|least)(?: (?:money|revenue|sales))?$/.exec(
      predicate
    ) ||
    /^(highest|lowest|most|least|best|worst) (?:recorded |total )?(?:sales|revenue|takings)$/.exec(
      predicate
    ) ||
    /^(?:(?:doing|performing|performed|performs) (?:the )?)?(best|worst|better|poorly|badly|weakest|strongest|lagging behind)(?: (?:in|by) (?:sales|revenue))?$/.exec(
      predicate
    );
  if (sales)
    return {
      intent: 'outlet_sales_ranking',
      highest: /^(?:highest|most|best|better|strongest)$/.test(sales[1]),
    };
}

async function rankingFollowup(req, question) {
  if (
    !req.body.conversation_id ||
    !req.assistAccess.cloud ||
    req.body.checkout_draft ||
    req.body.cart_review
  )
    return;
  const match =
    /^(?:(?:and|what about|how about) )?(?:the )?(highest|lowest|best|worst|most|fewest|by (?:number of )?(?:sales|revenue|bills|receipts|transactions|average (?:bill|sale|receipt|transaction)(?: value| size)?))(?: one| branch| outlet)?[?!]*$/i.exec(
      question.trim()
    );
  // A comparison lists several measures. Only select a ranking when the
  // follow-up identifies one, and always read fresh figures for this outlet.
  const one = /^(?:(?:and|so) )?which one (.+)$/i.exec(question.trim());
  if (!match && !one) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (previous?.rankingBranch !== String(req.tenantContext.branchId)) return;
  if (
    one &&
    ['outlet_comparison', 'outlet_sales_ranking', 'outlet_bill_ranking'].includes(previous.intent)
  ) {
    const explicit = 'which outlet ' + one[1];
    const requested = rankingRequest(explicit);
    if (!requested)
      return unsupportedRanking(explicit) ? { unsupportedOutletRanking: true } : undefined;
    const dated = /\b(?:today|yesterday|(?:last|this) (?:week|month|year))[?!.]*$/i.test(
      one[1].trim()
    );
    return {
      ...requested,
      ...(!dated && !req.body.period ? { period: previous.period } : {}),
    };
  }
  if (!match || !['outlet_sales_ranking', 'outlet_bill_ranking'].includes(previous.intent)) return;
  const phrase = match[1].toLowerCase();
  return {
    average: phrase.startsWith('by ')
      ? phrase.startsWith('by average ')
      : previous.averageBill === true,
    intent: phrase.startsWith('by ')
      ? /sales|revenue|average/.test(phrase)
        ? 'outlet_sales_ranking'
        : 'outlet_bill_ranking'
      : previous.intent,
    highest: phrase.startsWith('by ')
      ? previous.highest === true
      : /^(?:highest|best|most)$/.test(phrase),
    ...(!req.body.period ? { period: previous.period } : {}),
  };
}

function unsupportedRanking(question) {
  return (
    /^(?:which|what) (?:branch|shop|store|outlet|location) .*\b(?:highest|lowest|most|least|fewest|worst|best)\b/i.test(
      question.trim()
    ) &&
    /\b(?:sales|profit|revenue|bills?|customers|margin|transactions|receipts|items|orders)\b/i.test(
      question
    ) &&
    !rankingRequest(question)
  );
}

function averageMinor(row) {
  if (!row.transactions) return null;
  const amount = toMinor(row.amount, { currencyDigits: row.digits });
  return Number(
    (BigInt(amount) + BigInt(Math.floor(row.transactions / 2))) / BigInt(row.transactions)
  );
}

function rankingAnswer(result, period, countBills = false, highest = false, averageBill = false) {
  const order = (a, b) => (highest ? b[1] - a[1] : a[1] - b[1]) || a[0].localeCompare(b[0]);
  const rank = highest ? (countBills ? 'most' : 'highest') : countBills ? 'fewest' : 'lowest';
  if (countBills) {
    const outlets = new Map();
    for (const record of result.outlets) {
      const outlet = outlets.get(record.branch_id) || { name: record.outlet, bills: 0 };
      outlet.bills += record.transactions;
      outlets.set(record.branch_id, outlet);
    }
    const rows = Array.from(outlets.values(), (outlet) => [outlet.name, outlet.bills]).sort(order);
    const count = rows[0][1];
    const names = rows.filter((row) => row[1] === count).map((row) => row[0]);
    return {
      answer:
        rows.length === 1
          ? 'Only one assigned outlet is available, with ' + count + ' recorded bills.'
          : new Intl.ListFormat('en').format(names) +
            (names.length > 1 ? ' tied for the ' : ' had the ') +
            rank +
            ' recorded bills (' +
            count +
            ') for ' +
            String(period).replace(/_/g, ' ') +
            '.',
      presentation: {
        version: 1,
        title: 'Recorded bills by outlet',
        columns: ['Outlet', 'Bills'],
        rows,
        note: 'Counts include all receipt currencies. Sales awaiting sync are outside this report.',
      },
      metrics: [],
      source: 'Recorded bills by authorized outlet',
      scope: {
        outlets: Array.from(outlets, ([branch_id, outlet]) => ({ branch_id, outlet: outlet.name })),
        from: result.from,
        to: result.to,
        timezone: result.timezone,
      },
    };
  }
  const currencies = new Map();
  for (const outlet of result.outlets) {
    if (!currencies.has(outlet.currency)) currencies.set(outlet.currency, []);
    currencies.get(outlet.currency).push(outlet);
  }
  const summaries = [],
    presentations = [];
  for (const [currency, outlets] of currencies) {
    const digits = Math.max(...outlets.map((outlet) => outlet.digits));
    const rows = outlets
      .filter((row) => !averageBill || row.transactions > 0)
      .map((row) => [
        row.outlet,
        averageBill ? fromMinor(averageMinor(row), { currencyDigits: row.digits }) : row.amount,
        row.transactions,
      ])
      .sort(order);
    const label = currency || 'Unspecified currency';
    if (!rows.length) {
      summaries.push(
        'No recorded bills in ' + label + ' for ' + String(period).replace(/_/g, ' ') + '.'
      );
      continue;
    }
    const amount = rows[0][1];
    const names = rows.filter((row) => row[1] === amount).map((row) => row[0]);
    const comparable = /^[A-Z]{3}$/.test(currency);
    if (!comparable) {
      rows.sort((a, b) => a[0].localeCompare(b[0]));
      summaries.push(
        'A currency code is required to rank outlets reporting ' +
          label +
          '. Their amounts are listed separately.'
      );
    } else if (rows.length > 1 && rows.every((row) => row[2] === 0))
      summaries.push(
        'No recorded sales in ' + label + ' for ' + String(period).replace(/_/g, ' ') + '.'
      );
    else if (rows.length === 1 && averageBill)
      summaries.push(
        names[0] +
          ' was the only outlet with bills in ' +
          label +
          '. Average bill: ' +
          label +
          ' ' +
          amount.toFixed(digits) +
          '.'
      );
    else if (rows.length === 1)
      summaries.push(label + ' has only one outlet in this comparison (' + names[0] + ').');
    else
      summaries.push(
        new Intl.ListFormat('en').format(names) +
          (names.length > 1 ? ' tied for the ' : ' had the ') +
          rank +
          (averageBill ? ' average bill at ' : ' recorded sales at ') +
          label +
          ' ' +
          amount.toFixed(digits) +
          '.'
      );
    presentations.push({
      version: 1,
      title: (averageBill ? 'Average bill by outlet · ' : 'Recorded sales by outlet · ') + label,
      columns: ['Outlet', averageBill ? 'Average bill' : 'Recorded sales', 'Bills'],
      rows,
      currencyDigits: digits,
      note:
        (averageBill ? 'Outlets without bills are excluded. ' : '') +
        (comparable
          ? averageBill
            ? 'Sorted by average bill for '
            : 'Sorted by sales amount for '
          : 'Listed alphabetically for ') +
        String(period).replace(/_/g, ' ') +
        '. Sales awaiting sync are outside this report.',
    });
  }
  return {
    answer: summaries.join(' '),
    metrics: [],
    presentations,
    source: 'Recorded sales by authorized outlet and currency',
    scope: {
      outlets: result.outlets.map(({ branch_id, outlet }) => ({ branch_id, outlet })),
      from: result.from,
      to: result.to,
      timezone: result.timezone,
    },
  };
}

function answer(result, period) {
  const outletCount = new Set(result.outlets.map((row) => row.branch_id)).size;
  const windowLabel = ['week', 'month', 'year'].includes(period)
    ? 'this ' + period
    : String(period).replace(/_/g, ' ');
  const tables = new Map();
  for (const row of result.outlets) {
    if (!tables.has(row.currency))
      tables.set(row.currency, {
        version: 1,
        layout: 'visitHistory',
        paginate: true,
        title: 'Branch sales · ' + (row.currency || 'Outlet currency'),
        columns: ['Branch', 'Sales', 'Bills', 'Average bill'],
        rows: [],
        note: 'Sales and averages reflect partial returns. Fully returned bills are excluded. If a bill has no currency, the outlet currency applies.',
      });
    const average = averageMinor(row);
    tables
      .get(row.currency)
      .rows.push([
        row.outlet,
        row.amount.toFixed(row.digits),
        row.transactions,
        average === null
          ? '—'
          : fromMinor(average, { currencyDigits: row.digits }).toFixed(row.digits),
      ]);
  }
  return {
    answer: `Sales by outlet · ${windowLabel}\n${outletCount} assigned outlet${outletCount === 1 ? '' : 's'} · excludes unsynced sales.`,
    presentations: [...tables.values()],
    metrics: result.outlets.map((row) => ({
      label: `${row.outlet} (${row.currency || 'Currency not configured'})`,
      value: `${row.amount.toFixed(row.digits ?? 2)} · ${row.transactions} transaction${row.transactions === 1 ? '' : 's'}`,
    })),
    source: 'Sales records by authorized outlet',
    link: '#/sales',
    scope: {
      outlets: result.outlets,
      from: result.from,
      to: result.to,
      timezone: result.timezone,
      as_of: result.as_of,
    },
  };
}

async function historyAccess(req, options) {
  try {
    return new Set((await authorized(req, options)).branches.map((branch) => String(branch._id)));
  } catch (_error) {
    return new Set();
  }
}

function canReadSaved(payload, allowed) {
  return (
    Array.isArray(payload?.scope?.outlets) &&
    payload.scope.outlets.length > 0 &&
    payload.scope.outlets.every((row) => allowed.has(String(row.branch_id)))
  );
}

module.exports = {
  asksBranchCount,
  countBranches,
  authorized,
  read,
  answer,
  rankingAnswer,
  rankingRequest,
  rankingFollowup,
  unsupportedRanking,
  performance,
  historyAccess,
  canReadSaved,
};
