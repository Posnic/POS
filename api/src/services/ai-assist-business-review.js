'use strict';

const moment = require('moment-timezone');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const { profitGroups, emptyProfit } = require('./ask-posnic-scheduled-financials');
const { canSeeFinancials, moduleAccessAllowed } = require('../utils/access-resolver');

function allowed(user) {
  return (
    canSeeFinancials(user) &&
    moduleAccessAllowed(user, 'sales', 'read') &&
    !user.access?.sales?.session_filter
  );
}
// A reference to last month in "how are we doing compared to last month?"
// sets the baseline. It is not a request to report the last completed month.
function performancePeriod(text) {
  const match =
    /^how (?:did (?:we|i|the shop|the store|the business) (?:do|perform)|(?:are we|am i|is (?:the|my|our) (?:shop|store|business)) (?:doing|performing))(?: (?:so far|financially))? (?:compared (?:to|with)|versus|vs\.?|against) (?:the )?(?:last|previous) (week|month|year)[?.!]*$/i.exec(
      text.trim().replace(/\s+/g, ' ')
    );
  return match?.[1].toLowerCase();
}
// Correct the report subject locally so a product or customer name is never rewritten.
function reportSubject(text) {
  return text.replace(
    /\b(?:buisness|bussiness|busines|busness|buisiness|bussines|buissness)\b/gi,
    'business'
  );
}

function performanceQuestion(text) {
  const subject = reportSubject(text).trim().replace(/\s+/g, ' ');
  return (
    /^(?:(?:please |can you |could you )?tell me )?how(?:['’]s|s| is| was| did) (?:(?:my|our|the) )?(?:business|shop|store|outlet)(?: (?:doing|going|performing|faring|do|perform|go))?(?: so far)?(?: (?:today|yesterday|(?:this|last|previous) (?:week|month|year)))?[.?!]*$/i.test(
      subject
    ) ||
    (/\b(?:business|shop|store|outlet)\s+(?:performance|overview|doing|performing)\b/i.test(
      subject
    ) &&
      !/\b(?:how to|all outlets|all stores|across|compare|customer|employee)\b/i.test(subject))
  );
}

function topic(text) {
  return (
    (/\b(?:business|shop|store|outlet|trading|company)\b/i.test(text) &&
      /\b(?:review|performance|performing|performed|improve\w*|doing|faring|did|results|checkup|scorecard)\b/i.test(
        text
      )) ||
    /\b(?:year|month|week)(?:['’]s)? performance\b/i.test(text)
  );
}
function supported(text) {
  return !/\b(?:other outlets?|branches|outlets|stores|shops|across|products?|items?|employees?|customers?|suppliers?|cashiers?|category|categories|forecast\w*|predict\w*|next|quarter\w*|20\d\d|fiscal|all time|lifetime|stock|inventory|health|how to use|enable|edit|delete|create sale|by day|by month|per day|per month|cash only|excluding|except|hourly|january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(?:\d+|two|three|four|six|twelve)\s+(?:days|weeks|months|years)\b/i.test(
    text
  );
}
function requestsAdvice(text) {
  return (
    supported(text) &&
    /\b(?:trading|traded|financially|financial|scorecard|business|performance|performed|results|takings|turnover)\b/i.test(
      text
    ) &&
    /\b(?:recommend\w*|improv\w*|do better|work on|next steps?|prioriti[sz]\w*|focus on|opportunities|suggest\w*|advice)\b/i.test(
      text
    )
  );
}
function matches(text) {
  if (performancePeriod(text)) return true;
  return (
    topic(text) &&
    supported(text) &&
    (/^(?:(?:please )?(?:show|check|give)(?: me)? )?(?:(?:my|our|the) )?(?:business|shop|store|outlet) performance(?: for)? (?:today|yesterday|(?:this|last|previous) (?:week|month|year))[.?!]*$/i.test(
      text.trim()
    ) ||
      /\b(?:monthly|annual\w*|weekly|year\w*|compare|review|improv\w*|recommend\w*|suggest\w*|report|results|scorecard)\b/i.test(
        text
      ))
  );
}
function periodFor(text, requested) {
  const reference = performancePeriod(text);
  if (reference) return reference;
  if (/\b(?:annual\w*|yearly)\b/i.test(text) && !/\b(?:this|last|previous) year\b/i.test(text))
    return 'last_year';
  if (
    /\b(?:monthly|weekly)\b/i.test(text) &&
    !/\b(?:this|last|previous) (?:month|week)\b/i.test(text)
  )
    return /\bmonthly\b/i.test(text) ? 'last_month' : 'last_week';
  return require('./ask-posnic.service').periodFrom(text, requested, 'month');
}
function windows(start, end, unit, timezone, complete) {
  const current = moment.tz(start, timezone);
  const previous = current.clone().subtract(1, unit);
  const priorEnd = complete
    ? current.clone().subtract(1, 'millisecond')
    : moment.tz(end, timezone).subtract(1, unit);
  return [
    { starting_date: previous.toDate(), ending_date: priorEnd.toDate() },
    { starting_date: start, ending_date: end },
  ];
}

function manualGuide(user, period, combined) {
  if (!allowed(user)) return 'Ask your shop admin for sales and financial report access.';
  const periods = {
    today: 'today',
    yesterday: 'yesterday',
    week: 'Sunday to today',
    last_week: 'last week (Sun to Sat)',
    month: 'this month',
    last_month: 'last month',
    year: 'Jan 1 to today',
    last_year: 'Jan to Dec of last year',
  };
  const label = Object.hasOwn(periods, period) ? periods[period] : 'the requested dates';
  return (
    'On Dashboard, select ' +
    label +
    ' and check sales and net profit.\n' +
    (combined
      ? 'Also check current stock and outstanding balances.'
      : 'Compare with the same span one period earlier.')
  );
}

// Name both windows in the reply itself. A chart or a scheduled attachment
// may not be visible alongside the answer.
function rangeLabel({ starting_date, ending_date }, zone) {
  const start = moment.tz(starting_date, zone).locale('en'),
    end = moment.tz(ending_date, zone).locale('en');
  const full = (unit) =>
    start.isSame(start.clone().startOf(unit)) && end.isSame(start.clone().endOf(unit));
  if (full('year')) return start.format('YYYY');
  if (full('month')) return start.format('MMM YYYY');
  if (start.isSame(end, 'day')) return start.format('D MMM YYYY');
  return (
    start.format(
      start.isSame(end, 'month') ? 'D' : start.isSame(end, 'year') ? 'D MMM' : 'D MMM YYYY'
    ) +
    ' to ' +
    end.format('D MMM YYYY')
  );
}

function compare(code, prior, current, dates) {
  const { currency } = current;
  const digits = currency.currencyDigits;
  const fmt = (value) => value.toFixed(digits);
  const delta = (a, b) => fromMinor(toMinor(b, currency) - toMinor(a, currency), currency);
  const avg = (r) =>
    r.bills ? fromMinor(Math.round(toMinor(r.revenue, currency) / r.bills), currency) : null;
  const margin = (r) => (r.revenue > 0 ? (r.net_profit / r.revenue) * 100 : null);
  const missing = prior.cost_missing_sales + current.cost_missing_sales;
  const rows = [],
    advice = [];
  function add(label, key, format = fmt) {
    const a = key(prior),
      b = key(current);
    const show = (v) => (v === null ? '—' : format(v));
    const diff = a === null || b === null ? null : format === fmt ? delta(a, b) : b - a;
    rows.push([
      label,
      show(a),
      show(b),
      diff === null ? '—' : (diff > 0 ? '+' : '') + format(diff),
    ]);
  }
  add('Sales before tax', (r) => r.revenue);
  add('Bills', (r) => r.bills, String);
  add('Average before tax', avg);
  add('Returns', (r) => r.returns);
  if (!missing) {
    add('Cost of goods', (r) => r.cogs);
    add('Gross profit', (r) => r.gross_profit);
  }
  const damaged = current.damage_loss || prior.damage_loss;
  if (damaged) add('Damaged returns', (r) => r.damage_loss || 0);
  if (current.pl_includes_cashbook) add('Operating expenses', (r) => r.expenses);
  if (!missing) {
    add('Net profit', (r) => r.net_profit);
    add('Net margin (%)', margin, (v) => v.toFixed(2));
  }
  const gain = delta(prior.revenue, current.revenue);
  const change =
    gain === 0 ? 'were unchanged' : (gain > 0 ? 'rose by ' : 'fell by ') + fmt(Math.abs(gain));
  const comparable = prior.bills > 0 && current.bills > 0;
  const notes = ['Sales before tax ' + (comparable ? change : fmt(current.revenue)) + '.'];
  if (!current.bills)
    advice.push(
      'No sales were recorded. Check opening hours and receipt sync before drawing conclusions.'
    );
  else if (!prior.bills)
    advice.push('No earlier bills for comparison. Use this period as a baseline.');
  else {
    if (current.bills < prior.bills)
      advice.push('Fewer bills were recorded. Compare busy hours before changing staffing.');
    if (avg(current) < avg(prior))
      advice.push(
        'Average spend fell. Review the product mix and discounts before testing bundles.'
      );
  }
  if (missing)
    advice.unshift(
      'Check purchase costs on ' +
        missing +
        (missing === 1 ? ' receipt' : ' receipts') +
        '. Profit and margin are unavailable.'
    );
  else {
    const net = delta(prior.net_profit, current.net_profit);
    notes.push(
      'Net profit ' +
        (!comparable
          ? fmt(current.net_profit)
          : net === 0
            ? 'was unchanged'
            : (net > 0 ? 'rose by ' : 'fell by ') + fmt(Math.abs(net))) +
        '.'
    );
    if (comparable && gain >= 0 && net < 0)
      notes.push(
        'Costs rose by ' +
          fmt(delta(net, gain)) +
          (gain > 0 ? ', exceeding the revenue gain.' : '.')
      );
    if (
      current.cogs > prior.cogs &&
      current.revenue > 0 &&
      prior.revenue > 0 &&
      current.cogs / current.revenue > prior.cogs / prior.revenue
    )
      advice.push(
        'Goods costs took a larger share of sales. Compare supplier prices and product margins.'
      );
    if (current.expenses > prior.expenses && net < 0)
      advice.push('Operating expenses increased. Check Cash Book debits for one-off charges.');
    if (current.net_profit < 0)
      advice.push(
        'The outlet recorded a loss. Review loss-making products before offering discounts.'
      );
  }
  if (current.returns > prior.returns)
    advice.push('Returns increased. Review refund reasons before reordering.');
  if (!advice.length)
    advice.push('Review top products and stock coverage before increasing purchases.');
  const explanation = code + ' · ' + notes.concat(advice).join(' ');
  const coverage =
    dates +
    '. Sales exclude tax and reflect returns. Margin changes are percentage points.' +
    (current.pl_includes_cashbook ? '' : ' Cash Book expenses excluded by outlet settings.');
  const table = {
    version: 1,
    title: 'Business performance · ' + code,
    layout: 'performanceReview',
    currency: code,
    columns: ['Measure', 'Previous', 'Current', 'Change'],
    rows,
    note: coverage,
    stats: [
      ['Sales before tax', fmt(current.revenue)],
      ['Net profit', missing ? 'Unavailable' : fmt(current.net_profit)],
      ['Bills', String(current.bills)],
      ['Average before tax', avg(current) === null ? '—' : fmt(avg(current))],
    ],
    warning: missing ? advice[0] : '',
  };
  const impact = [['Revenue', gain]];
  if (!missing) impact.push(['Goods cost', delta(current.cogs, prior.cogs)]);
  if (damaged)
    impact.push(['Damaged returns', delta(current.damage_loss || 0, prior.damage_loss || 0)]);
  if (current.pl_includes_cashbook)
    impact.push(['Operating expenses', delta(current.expenses, prior.expenses)]);
  if (
    !missing &&
    impact.reduce((n, r) => n + BigInt(toMinor(r[1], currency)), 0n) !==
      BigInt(toMinor(delta(prior.net_profit, current.net_profit), currency))
  )
    throw new Error('Profit changes do not reconcile.');
  const chart = {
    version: 1,
    title: 'Profit drivers · ' + code,
    currencyDigits: digits,
    chartColumn: 1,
    waterfall: { start: prior.net_profit, end: current.net_profit, unit: code, period: dates },
    columns: ['Component', 'Profit impact'],
    rows: impact,
    note: 'Positive values increased profit. Negative values reduced it.',
  };
  return { explanation, table, views: missing ? [table] : [table, chart] };
}

async function review(model, branch, ranges) {
  const currency = policy(branch),
    include = branch.pl_include_cashbook !== false;
  const [before, now] = await Promise.all(
    ranges.map((r) => profitGroups(model, r, currency, include))
  );
  const codes = new Set([...before.keys(), ...now.keys()]);
  if (!codes.size) codes.add(currency.currencyCode || currency.currencySymbol);
  const label = (r) =>
    [r.starting_date, r.ending_date]
      .map((date) => moment.tz(date, model.timeZone).format('YYYY-MM-DD HH:mm'))
      .join(' to ');
  const dates =
    'Previous ' + label(ranges[0]) + '. Current ' + label(ranges[1]) + ' (' + model.timeZone + ')';
  const sections = [],
    tables = [],
    presentations = [];
  for (const code of [...codes].sort()) {
    const a = before.get(code),
      b = now.get(code);
    if (
      !code ||
      a?.invalid ||
      b?.invalid ||
      (a && b && a.currency.currencyDigits !== b.currency.currencyDigits)
    ) {
      sections.push(
        (code || 'Unknown currency') +
          ' · ' +
          (a?.damage_unverified || b?.damage_unverified
            ? 'Verify damaged return costs before comparing profit.'
            : 'Check currency precision and amounts before comparing.')
      );
      continue;
    }
    const empty = emptyProfit((a || b)?.currency || currency, include);
    const report = compare(code, a || empty, b || empty, dates);
    sections.push(report.explanation);
    tables.push(report.table);
    presentations.push(...report.views);
  }
  const heading =
    rangeLabel(ranges[1], model.timeZone) + ' vs ' + rangeLabel(ranges[0], model.timeZone);
  return {
    answer: heading + '\n' + sections.join('\n\n'),
    metrics: [],
    tables,
    presentations,
    dates,
    complete: tables.length === codes.size && tables.every((table) => !table.warning),
    source: 'Outlet receipts, recorded purchase costs and Cash Book policy',
    link: '#/dashboard',
  };
}
module.exports = {
  reportSubject,
  performanceQuestion,
  manualGuide,
  requestsAdvice,
  review,
  windows,
  periodFor,
  matches,
  topic,
  supported,
  allowed,
};
