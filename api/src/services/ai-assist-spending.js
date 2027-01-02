'use strict';

const moment = require('moment-timezone');
const { policy, toMinor } = require('../utils/currency');
const debits = require('../utils/cash-book-debits');
const periods = [
  'today',
  'yesterday',
  'week',
  'last_week',
  'month',
  'last_month',
  'year',
  'last_year',
];
const intents = ['expense_categories', 'expense_comparison', 'expense_outliers'];

function allowed(req) {
  return (
    req.user?.access?.report?.read === true &&
    req.user.access.sales?.session_filter !== true &&
    req.user.access.expense?.read !== false &&
    require('../controllers/expenses.controller').checkPermission('expense', 'read', req.user) &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  );
}

// A rolling window includes today. Calendar ranges use the outlet's local days.
function expenseWindow(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/\bpast (day|week)$/i, 'past one $1');
  const { splitWindow } = require('./ai-assist-report-window');
  const calendar = require('./ai-assist-largest-bill');
  const rolling = calendar.rollingWindows(text);
  const tail = rolling.at(-1);
  if (tail) {
    const before = text
      .slice(0, tail.index)
      .replace(/(?:^| )(?:(?:for|over|during|in) )?(?:the )?$/i, '')
      .trim();
    const after = text.slice(tail.index + tail[0].length).replace(/^,?\s*/, '');
    if (!before || !after || /^(?:on|for|in) /i.test(after))
      return { text: [before, after].filter(Boolean).join(' '), when: tail[0] };
  }
  const part = splitWindow(text, 'expense');
  if (part.when && calendar.calendarOnly.test(part.when.replace(/^from /i, ''))) return part;
  if (calendar.calendarOnly.test(text)) return { text: '', when: text };
  return { text };
}

// Keep date parsing in periodFrom. Strip the window only when extracting
// the category so "expenses this month for fuel" cannot become an outlet total.
function expenseText(question) {
  return question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )/i, '')
    .replace(/^(?:for )?(?:today|yesterday|(?:this|last|previous) (?:week|month|year)),? /i, '')
    .replace(
      /\b(spend|spent|expenses?|spending|money out) (?:today|yesterday|(?:this|last|previous) (?:week|month|year)) (on|for|in) /i,
      '$1 $2 '
    )
    .replace(
      / (?:for |between )?(?:today|yesterday|(?:this|last|previous) (?:week|month|year))(?: (?:and|vs\.?|versus|to) (?:today|yesterday|(?:this|last|previous) (?:week|month|year)))?$/i,
      ''
    );
}

function categoryRequest(question) {
  const text = expenseText(question);
  const match =
    /^(?:(?:how much|what) (?:did|do) (?:i|we) spend (?:on|for)|how much (?:have|had) (?:i|we) spent (?:on|for)|(?:(?:show(?: me)?|list|compare|calculate|what are|what is) )?(?:(?:my|our|the|total) )*(?:expenses?|spending|money out) (?:for|on|in)) (.+)$/i.exec(
      text
    ) ||
    /^(?:(?:show(?: me)?|list|compare|calculate|what are|what is|how much (?:are|were|was)) )?(?:(?:my|our|the|total) )*(.+?) (?:expenses?|spending)$/i.exec(
      text
    );
  const name = match?.[1].replace(/^(?:the )?category /i, '').trim();
  if (
    !name ||
    name.length > 120 ||
    /^(?:total|all|our|my|the|any|operating|monthly|daily|business|shop|cash book|each category|by category|this|last|previous|today|yesterday)$/i.test(
      name
    ) ||
    /\b(?:customer\w*|supplier\w*|purchases?|sales|compare|show|list|identify|unusual\w*|unnecessary|excessive|breakdown|categories|summary|staff|employees?|branches|how|profit|record|add|delete|edit|create|post|pay|change|approve|update|expenses?|spending)\b/i.test(
      name
    )
  )
    return;
  return name;
}

function categorySwitch(question) {
  if (
    !/^(?:what about|how about|and|same for|(?:for |over |during |in )?(?:the )?(?:past|last|previous)\b|(?:on |from )?\d)/i.test(
      question.trim()
    )
  )
    return;
  const { text, when } = expenseWindow(question);
  if (when && !text) return { when, question };
  const match =
    /^(?:what about|how about|and|same for) (.{1,120}?)(?: expenses?| spending)?$/i.exec(
      expenseText(text)
    );
  if (
    !match ||
    /\b(?:today|yesterday|tomorrow|week|month|year|days?|last|previous|current|next|all|total|instead|it|that|those|them|this|stock|items?|products?|revenue|income|refunds?|invoices?|tax|discount|margin|balances?|payments?|cash flow|branches?|outlets?|period|expenses?|spending)\b/i.test(
      match[1]
    )
  )
    return;
  const category = categoryRequest('Show expenses for ' + match[1]);
  if (category) return { category, question, when };
}

function switchReport(change, last, branch) {
  if (
    !change ||
    !['expense_categories', 'expense_comparison'].includes(last?.intent) ||
    (!change.when && !last.scope?.expense_category) ||
    last.scope?.branch_id !== String(branch) ||
    (!periods.includes(last.period) && !last.scope.expense_window)
  )
    return;
  return {
    intent: last.intent,
    expenseCategory: change.category || last.scope.expense_category,
    expenseWindow:
      change.when ||
      (!/\b(?:today|yesterday|(?:last|this|previous) (?:week|month|year))\b/i.test(change.question)
        ? last.scope.expense_window
        : undefined),
    period: require('./ask-posnic.service').periodFrom(change.question, null, last.period),
  };
}

function intentFrom(text) {
  if (!/\b(?:expenses?|spend|spent|spending|money out|costs?|outgoings?)\b/i.test(text)) return;
  const window = expenseWindow(text);
  if (window.when) text = window.text;
  if (categoryRequest(text))
    return /^compare /i.test(expenseText(text)) ? 'expense_comparison' : 'expense_categories';
  // Only shop-wide spending requests can use "costs" as
  // operating expenses. Product, supplier and inventory costs are separate.
  text = text.replace(
    /^((?:(?:show|list|display)(?: me)? )?(?:our |my |all )?(?:operating )?)costs?(?= (?:for )?(?:today|yesterday)[?.!]*$)/i,
    (_, prefix) => prefix.replace(/operating $/i, '') + 'expenses'
  );
  if (
    /^(?:(?:please )?(?:show|list|find|flag|compare|identify|point out)(?: me)? )?(?:(?:our|the|my|any|all|operating|unnecessary|unusual|excessive) )*costs?(?: differences?| that are (?:not needed|(?:way )?too high)(?: or (?:are )?(?:way )?too high)?)?(?: (?:from |for |in )?(?:this|last|previous) (?:month|year|week)(?: (?:and|versus|vs|with) (?:this|last|previous) (?:month|year|week))?)?[.?!]*$/i.test(
      text.trim()
    )
  )
    text = text
      .replace(/\bcosts?\b/i, 'expenses')
      .replace(/\bnot needed\b|\b(?:way )?too high\b/gi, 'unnecessary');

  if (
    !/\b(?:expenses?|spending|outgoings?|money out)\b/i.test(text) ||
    /\b(?:customers?|clients?|shoppers?|patrons?|buyers?|guests?|members?|record|add|post|pay|edit|update|delete|approve|create|how to|profit|revenue|sales|purchases?|income|reduce|cut)\b/i.test(
      text
    )
  )
    return;
  if (/\b(?:unusual\w*|excessive|anomal\w*|outliers?|unnecessary|suspicious|spikes?)\b/i.test(text))
    return 'expense_outliers';
  if (
    /\b(?:compar\w*|versus|vs|change\w*|differences?|rose|increase\w*|decrease\w*|higher|lower)\b/i.test(
      text
    )
  )
    return 'expense_comparison';
  if (
    /^(?:(?:show|list|display)(?: me)? )?(?:our |my |all )?(?:expenses?|spending|outgoings?|money out)(?: (?:for )?(?:today|yesterday|(?:last|previous|this) (?:week|month|year)))?[?.!]*$/i.test(
      text.trim()
    )
  )
    return 'expense_categories';
  if (
    /\b(?:breakdown|break down|categor\w*|report|total|summary|summarise|summarize|how much)\b/i.test(
      text
    )
  )
    return 'expense_categories';
}

function money(value, digits) {
  const raw = (value < 0n ? -value : value).toString().padStart(digits + 1, '0');
  return (
    (value < 0n ? '-' : '') + (digits ? raw.slice(0, -digits) + '.' + raw.slice(-digits) : raw)
  );
}

async function read(req, model, intent, period, question, savedCategory, savedWindow) {
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branch_id, license });
  if (!branch || !allowed(req))
    throw Object.assign(new Error('Expense report unavailable.'), { statusCode: 403 });
  const zone = model.timeZone;
  const home = policy(branch);
  const compare = intent === 'expense_comparison',
    review = intent === 'expense_outliers';
  const parsed = expenseWindow(question);
  const when = parsed.when || savedWindow;
  if (when) question = parsed.text;
  const invalidWindow = () => ({
    period,
    metrics: [],
    answer:
      'Choose one valid expense period, such as the last 7 days or two dates in YYYY-MM-DD format.',
  });
  let range;
  const calendar = require('./ai-assist-largest-bill');
  if (calendar.hasExplicitWindow(question)) return invalidWindow();
  if (when) {
    if (/\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year))\b/i.test(question))
      return invalidWindow();
    try {
      range = calendar.reportWindow(when, 'today', zone, branch);
    } catch (error) {
      if (error.statusCode === 400) return invalidWindow();
      throw error;
    }
    if (range.period !== 'custom' || +range.start_date > Date.now()) return invalidWindow();
    period = 'custom';
  }
  const pair = /\bthis (week|month|year)\b/i.exec(question);
  if (compare && pair && /\b(?:last|previous)\b/i.test(question)) period = pair[1].toLowerCase();
  if (compare && /\btoday\b/i.test(question) && /\byesterday\b/i.test(question)) period = 'today';
  if (!range && !periods.includes(period))
    return {
      period,
      metrics: [],
      answer: 'Choose a calendar day, week, month or year for this outlet.',
    };
  const { start_date: from, end_date: end } =
    range || require('./ask-posnic.service').dateRange(period, zone);
  const to = new Date(Math.min(Date.now(), +end));
  const days = moment(to).tz(zone).startOf('day').diff(moment(from).tz(zone), 'days') + 1;
  const month = when && /^[a-z]+ \d{4}$/i.test(when);
  const prior = range
    ? moment(from)
        .tz(zone)
        .subtract(month ? 1 : days, month ? 'month' : 'days')
        .toDate()
    : moment(from)
        .tz(zone)
        .subtract(1, ['today', 'yesterday'].includes(period) ? 'day' : period.replace('last_', ''))
        .toDate();
  const scope = {
    branch_id: String(branch_id),
    outlet: branch.branch_name,
    timezone: zone,
    ...(when ? { expense_window: when } : {}),
    from,
    to,
    ...((review || compare) && { previous_from: prior, previous_to: new Date(+from - 1) }),
  };
  const selected = savedCategory || categoryRequest(question);
  if (selected) scope.expense_category = selected;
  const base = { scope, period, metrics: [], link: '#/expenses' };
  const stop = (answer) => ({ ...base, answer });
  if (
    /\b(?:all[ -]time|lifetime|\d+ (?:days?|weeks?|months?|years?)|\d{4}|between \d|by (?:employee|staff|recipient|branch)|except|excluding|only|over \d+|under \d+|across (?:all )?(?:shops|branches|outlets))\b/i.test(
      question
    ) ||
    (pair &&
      [...question.matchAll(/\b(?:previous|last) (week|month|year)?/gi)].some(
        (match) => match[1]?.toLowerCase() !== pair[1].toLowerCase()
      ))
  )
    return stop(
      'Choose a calendar day, week, month or year for this outlet. Expenses are grouped by category.'
    );
  const docs = await req.db
    .collection('expenses')
    .find(
      {
        branch_id: { $in: [branch_id, String(branch_id)] },
        license: { $in: [license, String(license)] },
        ...debits(),
        date: { $gte: scope.previous_from || from, $lte: to },
      },
      {
        projection: {
          date: 1,
          category: 1,
          amount: 1,
          currencyCode: 1,
          currency_code: 1,
          currencyDigits: 1,
          currency_digits: 1,
        },
      }
    )
    .sort({ date: 1, _id: 1 })
    .limit(20001)
    .maxTimeMS(15000)
    .toArray();
  if (docs.length > 20000) return stop('More than 20,000 entries. Choose a shorter period.');
  const currencies = new Map();
  const categoryLabel = (name) => name.trim().replace(/\s+/g, ' ');
  const filterKey = selected && categoryLabel(selected).toLowerCase();
  for (const doc of docs) {
    const category = categoryLabel(String(doc.category || '')) || 'Uncategorised';
    const key = category.toLowerCase();
    if (filterKey && key !== filterKey) continue;
    const code = doc.currencyCode ?? doc.currency_code ?? home.currencyCode;
    const explicit = doc.currencyDigits ?? doc.currency_digits;
    const digits =
      explicit ??
      (code === home.currencyCode
        ? home.currencyDigits
        : policy({ currencyCode: code }).currencyDigits);
    if (
      typeof code !== 'string' ||
      !/^[A-Z]{3}$/.test(code) ||
      !Number.isInteger(digits) ||
      digits < 0 ||
      digits > 4 ||
      (currencies.has(code) && currencies.get(code).digits !== digits)
    )
      return stop('Check the currency and decimal places on Cash Book entries before reporting.');
    let amount;
    try {
      if (!['number', 'string'].includes(typeof doc.amount) || Number(doc.amount) < 0)
        throw new Error();
      amount = BigInt(toMinor(doc.amount, { currencyDigits: digits }));
      if (Number(doc.amount) !== Number(amount) / 10 ** digits)
        throw new Error('Invalid precision');
    } catch {
      return stop('An expense amount is invalid. Review Cash Book before using totals.');
    }
    if (!currencies.has(code))
      currencies.set(code, { digits, groups: new Map(), total: 0n, previous: 0n });
    const currency = currencies.get(code);
    // Keep one display label per currency while matching the same way as a
    // category question, including when comparing against an earlier period.
    if (!currency.groups.has(key))
      currency.groups.set(key, { category, current: [], past: [], sum: 0n, previous: 0n });
    const group = currency.groups.get(key);
    if (doc.date < from) {
      group.past.push(amount);
      group.previous += amount;
      currency.previous += amount;
    } else {
      group.current.push({ amount, date: doc.date });
      group.sum += amount;
      currency.total += amount;
    }
  }
  const rows = [],
    summary = [],
    stats = [];
  let missing = 0,
    checked = 0;
  for (const code of [...currencies.keys()].sort()) {
    const { digits, groups, total, previous } = currencies.get(code);
    const fmt = (value) => money(value, digits);
    if (!review) {
      stats.push(['Money out · ' + code, fmt(total)]);
      if (compare) stats.push(['Change · ' + code, fmt(total - previous)]);
    }
    if (compare) {
      const change = total - previous;
      const direction = change > 0n ? 'up ' : change < 0n ? 'down ' : '';
      summary.push(
        code +
          ' ' +
          fmt(total) +
          ', ' +
          (direction ? direction + fmt(change < 0n ? -change : change) : 'unchanged') +
          ' from ' +
          fmt(previous) +
          ' in the previous period.'
      );
    } else if (!review) {
      let count = 0,
        largest = 0n,
        leader = '',
        ties = 0;
      for (const g of groups.values()) {
        count += g.current.length;
        if (g.sum > largest) {
          largest = g.sum;
          leader = g.category;
          ties = 1;
        } else if (g.sum === largest) ties++;
      }
      let line =
        code + ' ' + fmt(total) + ' across ' + count + (count === 1 ? ' entry.' : ' entries.');
      if (groups.size > 1 && largest > 0n) {
        line +=
          ' ' +
          (ties > 1
            ? ties +
              ' categories tied for highest spending at ' +
              code +
              ' ' +
              fmt(largest) +
              ' each.'
            : 'Largest category was ' + leader + ' (' + code + ' ' + fmt(largest) + ').');
      }
      summary.push(line);
    }
    for (const g of [...groups.values()].sort((a, b) => a.category.localeCompare(b.category))) {
      const { category } = g;
      if (compare)
        rows.push([category, code, fmt(g.previous), fmt(g.sum), fmt(g.sum - g.previous)]);
      else if (!review) rows.push([category, code, g.current.length, fmt(g.sum)]);
      else {
        if (g.past.length < 3) {
          missing += g.current.length;
          continue;
        }
        g.past.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const twiceMedian =
          g.past[Math.floor((g.past.length - 1) / 2)] + g.past[Math.floor(g.past.length / 2)];
        if (!twiceMedian) {
          missing += g.current.length;
          continue;
        }
        for (const { amount, date } of g.current) {
          checked++;
          if (amount >= twiceMedian)
            rows.push([
              category,
              code,
              moment(date).tz(zone).format('YYYY-MM-DD'),
              fmt(amount),
              fmt(twiceMedian),
            ]);
        }
      }
    }
  }
  if (rows.length > 500) return stop('Over 500 results. Choose a shorter period.');
  const day = (date) => moment(date).tz(zone).format('DD MMM YYYY');
  const label = day(from) + (day(from) === day(to) ? '' : ' – ' + day(to));
  const subject = selected ? ' · ' + selected : '';
  const baseline = scope.previous_from
    ? ' Previous period ' + day(prior) + ' – ' + day(scope.previous_to) + '.'
    : '';
  // Empty results can mean no debits, no usable comparison, or a clean review.
  const reviewSummary = () => {
    const flagged = rows.length + ' flagged among ' + checked + ' assessed.';
    const coverage = missing ? ' ' + missing + ' lacked a reliable baseline.' : '';
    if (rows.length !== 1) return flagged + coverage;
    const [category, code, , amount, threshold] = rows[0];
    const finding =
      amount === threshold
        ? 'was twice the previous category median.'
        : `exceeded the ${code} ${threshold} review threshold.`;
    return `${category} · ${code} ${amount} ${finding}\n${flagged}${coverage}`;
  };
  const answer = review
    ? !checked && !missing
      ? 'No recorded Money Out entries for this period.'
      : !checked
        ? 'Not enough history to compare.\nEach category needs 3 prior entries and a positive median.'
        : !rows.length && !missing
          ? 'No expenses reached twice the previous category median.\nChecked ' +
            checked +
            (checked === 1 ? ' expense.' : ' expenses.')
          : reviewSummary()
    : summary.length
      ? 'Cash Book expenses' + subject + ' for ' + label + '\n' + summary.join('\n')
      : selected
        ? 'No Money Out entries for “' + selected + '” for ' + label + '.' + baseline
        : 'No recorded Money Out entries for this period.';
  if (review) stats.push(['Flagged', rows.length], ['Assessed', checked], ['No baseline', missing]);
  const presentation = {
    version: 1,
    layout: 'visitHistory',
    paginate: true,
    rows,
    stats: stats.length <= 8 ? stats : undefined,
    title:
      (review ? 'High expenses' : compare ? 'Expense comparison' : 'Expenses by category') +
      ' · ' +
      label +
      subject,
    columns: review
      ? ['Category', 'Currency', 'Date', 'Amount', 'Threshold']
      : compare
        ? ['Category', 'Currency', 'Previous', 'Selected', 'Change']
        : ['Category', 'Currency', 'Entries', 'Money out'],
    note:
      'Cash Book debits and legacy expenses only. Current periods run to date.' +
      baseline +
      (review
        ? ' Flags amounts at least twice the previous category median, requiring three entries and a positive median. Review the purpose before cutting costs.'
        : ''),
  };
  if (!rows.length) return { ...base, answer };
  const expense_export = require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        String(license),
        scope.branch_id,
        zone,
        intent,
        period,
        from,
        scope.previous_from,
        scope.previous_to,
        ...(when ? [when, day(to)] : []),
        answer,
        presentation,
      ])
    )
    .digest('hex');
  return { ...base, answer, presentation, expense_export };
}

async function checkExport(req, res) {
  const { report_branch, intent, period, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !allowed(req) ||
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', req.user)
  )
    return res.status(403).json({
      type: 'error',
      message: 'Expense and financial access at the original outlet is required.',
    });
  if (
    !intents.includes(intent) ||
    !(periods.includes(period) || period === 'custom') ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a fresh expense report.' });
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const category = req.body.expense_category;
  if (
    category !== undefined &&
    (typeof category !== 'string' || !category.trim() || category.length > 120)
  )
    return res.status(400).json({ type: 'error', message: 'Request a fresh expense report.' });
  const when = req.body.expense_window;
  if (
    period === 'custom' &&
    (typeof when !== 'string' ||
      !when ||
      when.length > 150 ||
      expenseWindow(/^from /i.test(when) ? 'expenses ' + when : 'expenses for ' + when).when !==
        when)
  )
    return res.status(400).json({ type: 'error', message: 'Request a fresh expense report.' });
  const result = await read(
    req,
    model,
    intent,
    period,
    '',
    category,
    period === 'custom' ? when : undefined
  );
  if (result.expense_export !== check)
    return res.status(409).json({
      type: 'error',
      message: 'Expenses changed. Run the report again before downloading.',
    });
  return res.json({
    type: 'success',
    data: { check, view: result.presentation, scope: result.scope, summary: result.answer },
  });
}
module.exports = { allowed, categorySwitch, switchReport, intentFrom, intents, read, checkExport };
