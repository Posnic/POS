'use strict';

const moment = require('moment-timezone');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const follow =
  /^(?:(?:use|try|at|make it|what about|change (?:it|the rate) to)\s+)?\d+(?:\.\d{1,2})?\s*(?:%|percent)(?:\s+(?:please|instead))?[.!?]?$/i;
const ratePattern = /(?<![-+.\d])\d+(?:\.\d{1,2})?\s*(?:%|percent\b)/gi;
function discovery(q) {
  if (
    /\b(?:partners?|vendors?|channels?|platforms?|marketplaces?|delivery|aggregators?|venues?|drivers?|affiliates?|referrals?|suppliers?|payout|payroll|pay out|transfer|configure|enable|set up)\b/i.test(
      q
    )
  )
    return;
  if (
    /\bcommissions?\b/i.test(q) &&
    /\b(?:people|persons?|earns?|earned|sales|receipts?|staff|employees?|sellers?|team|cashiers?|salespeople|reps?|operators?)\b/i.test(
      q
    )
  )
    return 'staffCommission';
  if (
    /\b(?:shifts?|clocked (?:work )?sessions?|timecards?)\b/i.test(q) &&
    /\b(?:takings|ticket value|bills?|sales|revenue|performance|turnover)\b/i.test(q)
  )
    return 'shiftPerformance';
}
function topic(q) {
  if (
    /\b(?:staff|employees?|team|cashiers?|sellers?|salespeople|salespersons?|sales reps?|operators?)\b/i.test(
      q
    ) &&
    /\bcommissions?\b/i.test(q) &&
    !/\b(?:pay out|send|transfer|set up|save|configure|enable|channels?|venues?|partners?)\b/i.test(
      q
    )
  )
    return 'staff_commission';
  if (
    /\bshifts?\b/i.test(q) &&
    /\b(?:compare|comparing|comparison|performance|per shift|by shift|across shifts|shift breakdown)\b/i.test(
      q
    ) &&
    !/\b(?:create|edit|assign|schedule|change|swap|payout|payroll)\b/i.test(q)
  )
    return 'shift_performance';
}
// Match names consistently across employee reports and follow-up requests.
const normalize = (s) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
function sellerFilter(question, employees, commission) {
  const text = normalize(question)
    .replace(/[?!.]+$/, '')
    .replace(
      /\b(?:for\s+)?(?:today|yesterday|(?:this|last|previous)\s+(?:week|month|year)|(?:last|past|previous)\s+\d+\s+(?:days?|weeks?)|all time)\b/g,
      ' '
    )
    .replace(/(?:\b(?:at|using|with)\s+)?\d+(?:\.\d+)?\s*(?:%|percent\b)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const subject = text
    .replace(
      /^(?:please )?(?:calculate|estimate|work out|show(?: me)?|give me|what is|how much is) (?:the )?/,
      ''
    )
    .replace(/ please$/, '');
  // Only an explicit group or an unqualified report may expand to all sellers.
  const group =
    /^(?:(?:the|our|my|all|each|every) )?(?:staff|team|employees?|cashiers?|sellers?|salespeople|operators?|sales reps?)$/;
  let target;
  if (commission) {
    const before = subject.match(/^(.+?) (?:sales )?commissions?$/)?.[1];
    const after = subject.match(/\bcommissions? (?:for |of |by )?(.+)$/)?.[1];
    if (
      /^(?:sales )?commissions?$/.test(subject) ||
      (before && group.test(before)) ||
      (after && group.test(after))
    )
      return;
    target = after ?? before;
  } else {
    const request = subject.replace(/^(?:compare|comparing|comparison of) /, '');
    target =
      request.match(/\bfor (.+)$/)?.[1] ??
      request.match(
        /^(.+?)(?:['’]s)? (?:shift (?:performance|sales|revenue)|(?:sales|revenue|performance) (?:across|by|per) shifts?)$/
      )?.[1];
    if (!target && !/\b(?:employee|seller|cashier|staff member)\s|['’]s\b/.test(request)) return;
    if (target && group.test(target)) return;
  }
  return lookupSeller(target, employees);
}
function lookupSeller(text, employees) {
  const target = normalize(text || '')
    .replace(/^(?:the )?(?:employee|seller|cashier|staff member) /, '')
    .replace(/['’]s$/, '');
  if (!target) return { error: 'Please include one employee username or ask for all employees.' };
  const matches = employees.filter((u) => u.username && normalize(u.username) === target);
  if (matches.length !== 1)
    return {
      error: matches.length
        ? 'More than one employee matches that username. Check the employee directory before running the report.'
        : 'I couldn’t match that exact username in this outlet. Try “Just” followed by the full employee username.',
    };
  return { id: String(matches[0]._id), name: matches[0].username };
}
function resolve(question, previous, periodOnly, member) {
  if (
    !['staff_commission', 'shift_performance'].includes(previous?.intent) ||
    !previous.scope?.branch_id
  )
    return;
  const { intent, commissionBps, scope } = previous;
  const seller = scope.selected_employee || previous.commissionSeller;
  const teamSelection = { branch: scope.branch_id, from: scope.from, to: scope.to };
  if (periodOnly)
    return { intent, seller, commissionBps, teamSelection: { ...teamSelection, newPeriod: true } };
  if (intent === 'staff_commission' && follow.test(question.trim()))
    return { intent, seller, period: previous.period, teamSelection };
  if (member) return { intent, period: previous.period, commissionBps, member, teamSelection };
}
function commissionRate(question, previous) {
  const rates = question.match(ratePattern) || [];
  const rate = rates.length === 1 ? Math.round(parseFloat(rates[0]) * 100) : previous;
  if (
    /(?:\d\s*,\s*\d|[-+]\s*\d+|(?:\d|\.)\s*(?:to|or|and|\u2013)\s*\d+\s*%)/i.test(
      question.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, '')
    ) ||
    !Number.isInteger(rate) ||
    rate < 1 ||
    rate > 10000 ||
    rates.length > 1
  )
    return;
  return rate;
}
function format(amount, setting) {
  return setting.currencyCode + ' ' + fromMinor(amount, setting).toFixed(setting.currencyDigits);
}
function percentage(minor, bps) {
  return Number((BigInt(minor) * BigInt(bps) + 5000n) / 10000n);
}
async function read(req, model, scope, intent, period, question, followup) {
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const base = { scope, employee_ids: [], metrics: [] };
  const stop = (answer) => ({ ...base, answer });
  const commission = intent === 'staff_commission';
  // Preserve an unresolved selection on clarification so a date never widens it to all staff.
  scope.selected_employee = { unresolved: true };
  if (commission && !followup.teamSelection && !discovery(question))
    return stop(
      'Do you want a commission estimate for all outlet employees? Include the sales percentage and period.'
    );
  if (
    !followup.member &&
    /\b(?:only|except|exclude|excluding|without|profit|margin|tax|gst|cash|card|upi|tiered|tiers|above|below|targets?|over|minimum|deduct|unpaid|payout|payroll|named|group by|other outlets?|all (?:outlets?|branches))\b/i.test(
      question
    )
  )
    return stop(
      'This comparison uses posted sales for the current outlet. Remove the additional filters to continue.'
    );
  const start = scope.from ? new Date(scope.from) : new Date(0),
    end = new Date(Math.min(Date.now(), +new Date(scope.to)));
  const branch = await req.db.collection('branches').findOne({ _id: branch_id, license });
  if (!branch) throw new Error('Outlet unavailable.');
  const home = policy(branch);
  const employees = await req.db
    .collection('users')
    .find(
      { license, 'branch_access.branch_id': { $in: [branch_id, String(branch_id)] } },
      { projection: { username: 1 } }
    )
    .toArray();
  const names = new Map(employees.map((u) => [String(u._id), u.username || 'Unnamed employee']));
  // Resolve rate and identity independently. Correcting one must preserve the other.
  const rate = commission ? commissionRate(question, followup.commissionBps) : undefined;
  if (rate !== undefined) base.commissionBps = rate;
  const seller = followup.member
    ? lookupSeller(followup.member, employees)
    : followup.teamSelection
      ? followup.seller
      : sellerFilter(question, employees, commission);
  if (seller) {
    if (!seller.id || names.get(seller.id) !== seller.name)
      return stop(
        seller.error ||
          'Please repeat the report request with the current employee username and period.'
      );
    scope.selected_employee = seller;
    base.employee_ids = [seller.id];
  } else delete scope.selected_employee;
  if (commission && rate === undefined)
    return stop(
      'What commission rate should I use for ' +
        (seller ? seller.name + ' in ' : '') +
        String(period).replace(/_/g, ' ') +
        '? Enter one percentage, such as 2.5%. I’ll estimate it on posted sales after returns. No payout will be recorded.'
    );
  const shifts = new Map(),
    records = new Map(),
    digits = new Map();
  const local = (date) => moment(date).tz(scope.timezone).format('YYYY-MM-DD HH:mm');
  if (!commission) {
    const filter = seller
      ? { user_id: { $in: [seller.id, employees.find((u) => String(u._id) === seller.id)._id] } }
      : {};
    const list = await req.db
      .collection('shifts')
      .find(
        {
          license,
          branch_id,
          ...filter,
          clock_in: { $lte: end },
          $or: [{ clock_out: { $gt: start } }, { clock_out: null }],
        },
        { projection: { clock_in: 1, clock_out: 1, user_id: 1, status: 1 } }
      )
      .sort({ clock_in: 1, _id: 1 })
      .limit(501)
      .toArray();
    if (list.length > 500)
      return stop('More than 500 shifts overlap this period. Select a shorter period.');
    for (const shift of list) {
      const id = String(shift.user_id);
      if (!names.has(id)) continue;
      if (
        !(shift.clock_in instanceof Date) ||
        (shift.clock_out == null
          ? shift.status !== 'open'
          : !(shift.clock_out instanceof Date) ||
            shift.clock_out <= shift.clock_in ||
            shift.status === 'open')
      )
        return stop(
          'A timecard has inconsistent clock times. Check shifts before comparing sales.'
        );
      if (!shifts.has(id)) shifts.set(id, []);
      shifts.get(id).push(shift);
      records.set(String(shift._id), { id, shift, totals: new Map() });
    }
  }
  const cursor = req.db.collection('sales').aggregate(
    [
      ...model.employeeReceiptStages({ $gte: start, $lte: end }, seller?.id),
      ...(seller ? [{ $match: { seller: seller.id } }] : []),
      ...require('./ai-assist-employee-amounts').employeeAmounts(branch),
      {
        $project: {
          date: 1,
          seller: 1,
          amount: 1,
          invalidReceipt: 1,
          currencyCode: 1,
          currencyDigits: 1,
          refund_reconciliation_pending: 1,
        },
      },
    ],
    { maxTimeMS: 15000 }
  );
  let unmatched = 0,
    overlaps = 0,
    count = 0;
  for await (const sale of cursor) {
    if (!names.has(sale.seller)) {
      unmatched++;
      continue;
    }
    let key = sale.seller;
    if (!commission) {
      const matches = (shifts.get(key) || []).filter(
        (s) => sale.date >= s.clock_in && (!s.clock_out || sale.date < s.clock_out)
      );
      if (matches.length !== 1) {
        if (matches.length) overlaps++;
        else unmatched++;
        continue;
      }
      key = String(matches[0]._id);
    }
    if (sale.invalidReceipt && !sale.refund_reconciliation_pending)
      throw require('./ai-assist-recorded-sales').receiptError();
    if (sale.refund_reconciliation_pending)
      return stop(
        'A return is pending reconciliation. Finish reconciliation before using these totals.'
      );
    const code = sale.currencyCode || home.currencyCode;
    if (!/^[A-Z]{3}$/.test(code)) return stop('Check receipt currency before calculating totals.');
    const setting = policy({
      currencyCode: code,
      currencyDigits:
        sale.currencyDigits ?? (code === home.currencyCode ? home.currencyDigits : undefined),
    });
    if (digits.has(code) && digits.get(code) !== setting.currencyDigits)
      return stop('Receipts have conflicting currency precision. Check currency settings.');
    digits.set(code, setting.currencyDigits);
    if (!records.has(key)) records.set(key, { id: key, totals: new Map() });
    const totals = records.get(key).totals;
    if (!totals.has(code)) totals.set(code, { setting, amount: 0, bills: 0 });
    const total = totals.get(code);
    total.amount += toMinor(sale.amount, setting);
    if (!Number.isSafeInteger(total.amount))
      return stop('Choose a shorter period to calculate accurate totals.');
    total.bills++;
    count++;
  }
  const rows = [],
    ids = [];
  for (const { id, shift, totals } of records.values()) {
    const name = names.get(id);
    const line = shift
      ? [name, local(shift.clock_in), shift.clock_out ? local(shift.clock_out) : 'Open']
      : [name];
    if (!totals.size) {
      rows.push([...line, 0, '—', '—']);
      ids.push(id);
    }
    for (const { amount, bills, setting } of [...totals.values()].sort((a, b) =>
      a.setting.currencyCode.localeCompare(b.setting.currencyCode)
    )) {
      const value = commission
        ? percentage(amount, rate)
        : Number((BigInt(amount) * 2n + BigInt(bills)) / (2n * BigInt(bills)));
      rows.push([...line, bills, format(amount, setting), format(value, setting)]);
      ids.push(id);
    }
  }
  if (rows.length > 500) return stop('Choose a shorter period to see all rows.');
  rows.sort(
    (a, b) =>
      a[0].localeCompare(b[0]) || (commission ? 0 : String(a[1]).localeCompare(String(b[1])))
  );
  const excluded =
    (unmatched
      ? ' ' +
        unmatched +
        (unmatched === 1 ? ' unmatched bill excluded.' : ' unmatched bills excluded.')
      : '') +
    (overlaps
      ? ' ' +
        overlaps +
        (overlaps === 1
          ? ' bill matched overlapping shifts and was excluded.'
          : ' bills matched overlapping shifts and were excluded.')
      : '');
  const note =
    (commission
      ? 'Estimated on posted receipt totals after returns, including applicable tax and credit sales. Rounded once per seller and currency. No payout recorded.'
      : 'Bills are matched to the seller from clock-in up to, but excluding, clock-out. Only sales in this period count. Shift times use ' +
        scope.timezone +
        '.') + ' Unassigned sellers are excluded.';
  return {
    ...base,
    employee_ids: seller ? [seller.id] : [...new Set(ids)],
    answer:
      (commission
        ? 'Commission estimate' + (seller ? ' for ' + seller.name : '') + ' at ' + rate / 100 + '%'
        : 'Shift comparison' + (seller ? ' for ' + seller.name : '')) +
      ' · ' +
      count +
      (count === 1 ? ' matched bill at ' : ' matched bills at ') +
      scope.outlet +
      '.' +
      excluded,
    presentation: {
      version: 1,
      title:
        (commission ? 'Sales commissions' : 'Sales by shift') +
        ' · ' +
        String(period).replace(/_/g, ' '),
      columns: commission
        ? ['Employee', 'Bills', 'Sales', 'Estimate at ' + rate / 100 + '%']
        : ['Employee', 'Clock in', 'Clock out', 'Bills', 'Sales', 'Average bill'],
      layout: 'visitHistory',
      compactPages: true,
      paginate: true,
      rows,
      note: rows.length ? note : 'No matching records for this period. ' + note,
    },
  };
}
module.exports = { read, topic, follow, resolve, discovery };
