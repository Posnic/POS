'use strict';

const platform = require('./ask-posnic-platform.service');
const { policy } = require('../utils/currency');
const { checkedAmount } = require('./ai-assist-recorded-sales');
const employees = require('../controllers/users.controller');

const { employeeAmounts } = require('./ai-assist-employee-amounts');

function matches(question) {
  return require('./ai-assist-directory-language').employeeList(question);
}

// Keep the seller outside tender parsing. An operator may be named Cash or Card.
const seller = String.raw`(?<name>[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}._@+'’-]{0,99})`;
const methods = 'cash|(?:credit[ -]|debit[ -])?card|upi';
const tender = `(?<payment>${methods})`;
const role = '(?:(?:employee|cashier|operator|staff member) )?';
const paymentAliases = new Map([
  ['नकद', 'cash'],
  ['ரொக்க', 'cash'],
  ['कार्ड', 'card'],
  ['கார்டு', 'card'],
]);
const localTender = `(?<payment>${methods}|${[...paymentAliases.keys()].join('|')})`;
const exact = (source) => new RegExp('^' + source + '$', 'iu');
const spokenSales = [
  `(?:what|how much) did ${role}${seller} (?:ring up(?: on the till)?|take in)(?: (?:in |by |via )?${tender})?`,
  `how much (?:business|(?:${tender} )?sales) did ${role}${seller} (?:bring in|ring up)`,
  `what (?:were|are) (?:the )?(?:${tender} )?takings for (?:cashier|operator|employee) ${seller}`,
].map(exact);

const localSales = [
  `(?<day>कल|आज) ${seller} ने कितनी (?:${localTender} )?बिक्री की`,
  `(?<day>kal|aaj) ${seller} ne kitni (?:${localTender} )?sales ki`,
  `${seller} ki (?<day>kal|aaj) ki (?:${localTender} )?sales kitni thi`,
  `(?<day>நேற்று|நேத்து|இன்று) ${seller} எவ்வளவு (?:${localTender} )?விற்பனை செய்தார்`,
  `(?<day>நேற்று|நேத்து|இன்று) ${seller} (?:${localTender} )?sales எவ்வளவு`,
].map(exact);

function firstMatch(patterns, text) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match.groups;
  }
}

function spokenSeller(question) {
  const text = question
    .trim()
    .replace(/[?!.।]+$/u, '')
    .trim()
    .replace(/\s+/g, ' ');
  const date =
    /^(?:today|yesterday|(?:this|last|previous) (?:week|month|year)),? | (?:today|yesterday|(?:this|last|previous) (?:week|month|year))$/i;
  const match = firstMatch(localSales, text) || firstMatch(spokenSales, text.replace(date, ''));
  if (!match) return null;
  const { name, payment, day } = match;
  if (
    /^(?:we|i|you|they|she|he|it|staff|cashier|operator|employee|everyone|customer|customers|sales|shop|outlet|branch|हम|मैं|நான்|நாம்)$/iu.test(
      name
    )
  )
    return null;
  // In these Hindi constructions the verb establishes past tense for kal.
  const period = day && (/^(?:कल|kal|நேற்று|நேத்து)$/iu.test(day) ? 'yesterday' : 'today');
  const filters = paymentAliases.get(payment) || payment || '';
  return { name, filters, ...(period && { period }) };
}

function salesRequest(question) {
  if (/\bby\b/i.test(question) && require('./ai-assist-daily-measure').sameClock(question))
    return null;
  const spoken = spokenSeller(question);
  if (spoken) return spoken;
  const text = question
    .trim()
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(
      /\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year)|all[ -]time)\b(?:['\u2019]s\b)?/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /\bsales by (?:weekdays?|days?[ -]of[ -](?:the[ -])?week)(?:$| (?:from|between|on) \d{4}-)/i.test(
      text
    )
  )
    return null;
  const sales = String.raw`(?:(?:cash|(?:credit[ -]|debit[ -])?card|upi)\s+)?sales`;
  const pattern = new RegExp(
    `^(?:(?:how much (?:in ${sales} )?did |how much ${sales} did )(.+?) (?:make|sell|record)(?: (?:in )?${sales})?|(.+?) (?:made|mades|makes|recorded) ${sales}(?: how much)?|(?:show (?:me )?)?(?:total )?${sales} (?:by|made by|recorded by|for (?:employee|cashier)) (.+?)|(.+?)[’']s ${sales})$`,
    'id'
  );
  const match = pattern.exec(text);
  if (!match) return null;
  const [start, end] = match.indices.slice(1).find(Boolean);
  const name = text
    .slice(start, end)
    .replace(/^(?:what (?:was|were|are|is)|show(?: me)?)\s+/i, '')
    .replace(/^(?:employee|cashier|staff member)\s+/i, '')
    .trim();
  return name &&
    /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} ._@+'’-]{0,99}$/u.test(name) &&
    !/^(?:we|i|the shop|this outlet|day|hour|week|month|year|outlet|branch|employee|cashier|payment method|item|product|customer|category|staff|date)$/i.test(
      name.replace(/\s+(?:(?:from|between|on)\s+)?\d{4}-\d{2}-\d{2}\b.*$/i, '')
    )
    ? { name, filters: text.slice(0, start) + text.slice(end) }
    : null;
}
function canRead(req) {
  return (
    req.user?.access?.user?.read !== false && employees.checkPermission('user', 'read', req.user)
  );
}

function canCompare(req) {
  return (
    canRead(req) &&
    req.user.access?.report?.read === true &&
    req.user.access?.sales?.read !== false &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  );
}

// Only resolve names already supplied by the operator. Do not send the
// directory (or even the stored spelling of a username) to a provider.
async function sellerHint(req, question) {
  if (
    !canCompare(req) ||
    !req.tenantContext?.branchId ||
    !req.tenantContext.licenseId ||
    !/\b(?:sales?|takings?|turnover|business|sell|sold|ring|rang|revenue|take|took|bikri)\b|बिक्री|बेचा|விற்பனை/iu.test(
      question
    ) ||
    !/\b(?:cashier|employee|operator|ring|rang|bring in|brought in|sold|ne|ki|take in|took in)\b|எவ்வளவு|ने|बिक्री/iu.test(
      question
    ) ||
    /\b(?:customer|buyer|supplier|refund|return|profit|products?|items?|compare|versus|vs|discount|commission|branch|outlet|except|excluding|void|cancel|create|edit|delete)\b/i.test(
      question
    )
  )
    return;
  const tokens = [];
  for (const match of question.matchAll(/[\p{L}\p{M}\p{N}_]+(?:[.+@'’_-][\p{L}\p{M}\p{N}_]+)*/gu)) {
    const token = match[0].replace(/[’']s$/i, '');
    if (token.length > 100 || !/\p{L}/u.test(token)) continue;
    if (
      /^(?:card|cash|upi|cashier|staff|employee|operator|sales?|business|yesterday|today|kal|ने|की|कल|ki|ne|how|what|did|the|take|in|for|on|ring|up)$/i.test(
        token
      ) &&
      !/\b(?:employee|cashier|operator)\s+$/i.test(question.slice(0, match.index))
    )
      continue;
    tokens.push(token);
  }
  if (!tokens.length || tokens.length > 32) return;
  const { licenseId, branchId } = req.tenantContext;
  const rows = await req.db
    .collection('users')
    .find(
      {
        license: licenseId,
        'branch_access.branch_id': { $in: [branchId, String(branchId)] },
        username: { $in: tokens },
      },
      { projection: { username: 1, _id: 0 }, collation: { locale: 'en', strength: 2 } }
    )
    .limit(2)
    .maxTimeMS(2000)
    .toArray();
  if (rows.length > 1) return { ambiguous: true };
  if (rows.length)
    return require('./ai-assist-report-capabilities').reportIdentity(question, rows[0].username);
}

async function staffReport(req, prefs, window) {
  if (
    !req.assistAccess?.cloud ||
    !canRead(req) ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    throw Object.assign(new Error('Employee read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const coverage = ['coverage', 'missing'].includes(window);
  if ((coverage || window === 'clocked') && !require('./ai-assist-staff-activity').allowed(req))
    throw Object.assign(new Error('Outlet staff report access is required.'), { statusCode: 403 });
  const scope = platform.scope(req);
  const ShiftService = require('./shift.service');
  const { rows, truncated, at } = await new ShiftService().outletStaff(scope, window);
  if (coverage) {
    const title =
      window === 'missing'
        ? 'Scheduled now without an open timecard'
        : 'Current roster and timecards';
    const note =
      'Timecards do not establish physical presence. Check stale or duplicate entries with the team.';
    return {
      intent: 'shift_coverage',
      mode: 'direct',
      answer:
        title +
        ' at this outlet · ' +
        at +
        '. ' +
        (rows.length
          ? truncated
            ? 'Showing the first 100 entries. '
            : ''
          : 'No matching entries. ') +
        note,
      ...(rows.length
        ? {
            presentation: {
              version: 1,
              layout: 'visitHistory',
              title,
              paginate: true,
              columns: ['Employee', 'Start', 'End', 'Timecard'],
              rows,
            },
          }
        : {}),
    };
  }
  const actual = window === 'clocked';
  const title = actual ? 'Open timecards' : window === 'day' ? 'Scheduled today' : 'Scheduled now';
  const note = actual
    ? 'Open timecards do not confirm physical presence.'
    : 'Planned shifts only. Check open timecards for clock-ins.';
  return {
    intent: actual ? 'open_timecards' : 'staff_schedule',
    mode: 'direct',
    answer:
      title +
      ' at this outlet · ' +
      at +
      '. ' +
      (rows.length
        ? truncated
          ? 'Showing the first 100 entries. '
          : ''
        : 'No matching entries. ') +
      note,
    ...(rows.length
      ? {
          presentation: {
            version: 1,
            layout: 'visitHistory',
            title,
            paginate: true,
            columns: actual ? ['Employee', 'Clocked in', 'Status'] : ['Employee', 'Start', 'End'],
            rows,
          },
        }
      : {}),
  };
}

async function answer(req, prefs) {
  if (!canRead(req) || !platform.capabilityAllowed(prefs, 'insights', req.user)) {
    throw Object.assign(
      new Error('Employee read access and AI Assist insights are required to list employees.'),
      { statusCode: 403 }
    );
  }
  const scope = platform.scope(req);
  const result = await employees.userModel.userPage(
    {},
    { page: 1, limit: 10, sort: { username: 1, _id: 1 } },
    {
      currentBranch: scope.branch_id,
      license: req.tenantContext?.licenseId || req.user.license,
      user: req.user,
    }
  );
  if (!result.status) throw new Error('Could not load the employee list.');
  const { total, list } = result.data;
  const names = list.map(
    (row) =>
      row.username || [row.firstname, row.lastname].filter(Boolean).join(' ') || 'Unnamed employee'
  );
  return {
    intent: 'employee_list',
    mode: 'direct',
    scope: { branch_id: scope.branch_id },
    answer: total
      ? total +
        ' employee' +
        (total === 1 ? '' : 's') +
        ' in this outlet.\n\n' +
        names.map((name) => '• ' + name).join('\n') +
        (total > names.length ? '\n\nShowing ' + names.length + ' of ' + total + '.' : '')
      : 'There are no employees listed for this outlet.',
    link: '#/users',
  };
}

async function currentDirectoryForHistory(req, preferences, rows) {
  if (
    !req.assistAccess?.cloud ||
    !canRead(req) ||
    !platform.capabilityAllowed(preferences, 'insights', req.user)
  )
    return null;
  const branch = platform.scope(req).branch_id;
  const requested = rows.some((row) =>
    row.messages?.some(
      ({ role, payload }) =>
        role === 'assistant' &&
        payload?.intent === 'employee_list' &&
        payload.scope?.branch_id === branch
    )
  );
  if (!requested) return null;
  // A single current directory covers every retained list in this outlet, including older messages.
  try {
    return await answer(req, preferences);
  } catch {
    return null;
  }
}

async function salesPerformance(
  req,
  model,
  range,
  period,
  intent,
  question,
  selection,
  inheritedMetric
) {
  const { licenseId, branchId } = req.tenantContext;
  const review = require('./ai-assist-reversal-review');
  if (review.supports(intent))
    return review.read(req, model, range, period, intent, { interactive: true });
  const directory = await req.db
    .collection('users')
    .find(
      {
        license: licenseId,
        'branch_access.branch_id': { $in: [branchId, String(branchId)] },
      },
      { projection: { username: 1 } }
    )
    .toArray();
  const names = new Map(
    directory.map((user) => [String(user._id), user.username || 'Unnamed employee'])
  );
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw new Error('The outlet is unavailable.');
  const home = policy(branch);
  const currency = home.currencyCode || home.currencySymbol || '';
  if (intent === 'employee_discounts' || intent === 'cashier_comparison') {
    return require('./ai-assist-team-metrics').read({
      req,
      model,
      range,
      period,
      intent,
      question,
      names,
      branch,
      home,
      selection,
      inheritedMetric,
    });
  }
  const totals = await req.db
    .collection('sales')
    .aggregate([
      ...model.employeeReceiptStages({
        ...(range.start_date ? { $gte: new Date(range.start_date) } : {}),
        $lte: new Date(range.end_date),
      }),
      { $match: { seller: { $in: Array.from(names.keys()) } } },
      ...employeeAmounts(branch),
      {
        $group: {
          _id: {
            seller: '$seller',
            currency: {
              $cond: [
                { $eq: [{ $ifNull: ['$currencyCode', ''] }, ''] },
                { $literal: currency },
                '$currencyCode',
              ],
            },
          },
          amount: { $sum: '$amount' },
          bills: { $sum: 1 },
          digits: { $max: '$currencyDigits' },
          invalidReceipt: { $max: '$invalidReceipt' },
        },
      },
      { $sort: { '_id.currency': 1, amount: -1, '_id.seller': 1 } },
    ])
    .toArray();
  if (totals.some((row) => row.invalidReceipt))
    throw require('./ai-assist-recorded-sales').receiptError();
  // Use one precision for every employee compared within the same currency.
  const precision = new Map();
  for (const row of totals) {
    const code = row._id.currency;
    if (!/^[A-Z]{3}$/.test(code)) continue;
    const digits = policy({
      currencyCode: code,
      currencyDigits: row.digits ?? (code === currency ? home.currencyDigits : undefined),
    }).currencyDigits;
    precision.set(code, Math.max(digits, precision.get(code) ?? 0));
  }
  const team = intent === 'employee_performance';
  const attributed = new Set(totals.map((row) => row._id.seller));
  const best = new Map(),
    rows = [],
    employeeIds = [];
  for (const row of totals) {
    const code = row._id.currency;
    if (!precision.has(code)) {
      if (team) {
        rows.push([names.get(row._id.seller), 'Currency unavailable', row.bills]);
        employeeIds.push(row._id.seller);
      }
      continue;
    }
    const amount = checkedAmount(row.amount, precision.get(code)).toFixed(precision.get(code));
    if (!best.has(code)) best.set(code, amount);
    if (!team && best.get(code) !== amount) continue;
    rows.push([names.get(row._id.seller), code + ' ' + amount, row.bills]);
    employeeIds.push(row._id.seller);
  }
  if (team) {
    const idle = Array.from(names).filter(([id]) => !attributed.has(id));
    idle.sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
    for (const [id, name] of idle) {
      rows.push([name, (currency ? currency + ' ' : '') + (0).toFixed(home.currencyDigits), 0]);
      employeeIds.push(id);
    }
  }
  const bills = totals.reduce((sum, row) => sum + row.bills, 0);
  const answer = team
    ? attributed.size +
      ' of ' +
      names.size +
      ' assigned employee' +
      (names.size === 1 ? '' : 's') +
      ' recorded ' +
      bills +
      ' bill' +
      (bills === 1 ? '' : 's') +
      ' for ' +
      String(period).replace(/_/g, ' ') +
      '.'
    : rows.length
      ? rows
          .map(
            ([name, amount, bills]) =>
              name +
              ' recorded ' +
              amount +
              ' across ' +
              bills +
              ' bill' +
              (bills === 1 ? '' : 's') +
              '.'
          )
          .join(' ')
      : 'No employees could be ranked for this period.';
  const view = {
    version: 1,
    title: team ? 'Employee sales performance' : 'Highest employee sales',
    note: !rows.length
      ? answer
      : team
        ? 'Sales are grouped by receipt currency.'
        : 'Equal totals share first place.',
    columns: ['Employee', 'Recorded sales', 'Bills'],
    paginate: true,
  };
  const views = [];
  for (let offset = 0; offset < rows.length; offset += 500)
    views.push({ ...view, rows: rows.slice(offset, offset + 500) });
  const sessionNote =
    req.user.access?.sales?.session_filter === true
      ? ' Figures cover only the part of this period within your open session.'
      : '';
  return {
    answer:
      answer +
      sessionNote +
      (totals.some((row) => !/^[A-Z]{3}$/.test(row._id.currency))
        ? ' Amounts without a receipt or outlet currency code are unavailable.'
        : ''),
    employee_ids: employeeIds,
    scope: {
      branch_id: String(branchId),
      outlet: branch.branch_name,
      timezone: model.timeZone,
      from: range.start_date,
      to: range.end_date,
    },
    ...(views.length > 1
      ? { presentations: views }
      : { presentation: views[0] || { ...view, rows: [] } }),
  };
}

module.exports = {
  staffReport,
  sellerHint,
  canCompare,
  salesPerformance,
  salesRequest,
  matches,
  canRead,
  answer,
  currentDirectoryForHistory,
};
