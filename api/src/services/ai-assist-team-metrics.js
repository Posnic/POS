'use strict';

const { policy, toMinor, fromMinor } = require('../utils/currency');

function discountMetric(question) {
  const text = String(question || '')
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      / (?:for |during )?(?:today|yesterday|(?:this|last|previous) (?:month|week|year))$/i,
      ''
    )
    .replace(/^(?:please )?(?:(?:show|tell) me )?/i, '');
  const match =
    /^(?:who|which (?:cashier|employee|staff(?: member)?|salesperson)) (?:gave|gives?|has given|offered|applied) (?:the )?(.+)$/i.exec(
      text
    ) || /^(?:rank|compare|sort) (?:cashiers|employees|staff|salespeople) by (.+)$/i.exec(text);
  if (
    /^(?:who|which (?:cashier|employee|staff(?: member)?|salesperson)) discounted (?:the )?most (?:bills|invoices|receipts)$/i.test(
      text
    )
  )
    return 'discounted';
  if (!match) return;
  const metric = match[1];
  if (
    /^(?:(?:highest|largest|biggest) single discount|(?:highest|largest|biggest) discount (?:on|in) (?:one|a single) (?:bill|receipt|invoice))$/i.test(
      metric
    )
  )
    return 'largest';
  if (
    /^(?:(?:(?:highest|largest|biggest) )?(?:total discounts?(?: amount| value)?|discount (?:amount|value))|(?:away )?most money in discounts|away the most money in discounts)$/i.test(
      metric
    )
  )
    return 'saved';
  if (/^(?:(?:most|more) discounts|discounts most often|discounted bills)$/i.test(metric))
    return 'discounted';
}

const billLeader =
  /^(?:who|which (?:cashier|employee|staff member|salesperson)) (?:did|made|handled|processed|issued|completed|rang up|had|has) (?:the )?(?:most|highest number of) (?:bills|receipts|transactions|checkouts)[?.!]*$/i;

// Match a complete group request before the outlet-wide average resolver.
// Named people, payment filters and revenue rankings belong to different reports.
function cashierMetric(question) {
  const text = String(question || '')
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      / (?:for |during )?(?:today|yesterday|(?:this|last|previous) (?:month|week|year))$/i,
      ''
    )
    .replace(
      /^(?:please )?(?:(?:compare|show|give|tell)(?: me)?|what is|what's|how many) (?:the )?/i,
      ''
    );
  if (
    /^(?:average|avg) (?:bill|receipt|ticket|transaction)(?: value| size| amount)? (?:by|per|for each) (?:cashier|employee|staff member|salesperson|checkout operator)s?$/i.test(
      text
    )
  )
    return 'average';
  if (billLeader.test(text)) return 'billLeader';
  const count = /^(?:bills?|transactions?|receipts?|checkouts?) (.+)$/i.exec(text);
  if (!count) return;
  const direct =
    /^(.+?) (?:by|per|for each) (?:cashier|employee|staff member|salesperson|checkout operator)s?$/i.exec(
      count[1]
    );
  const spoken =
    /^(?:did|does|do) (?:each|every) (?:cashier|employee|staff member|salesperson|checkout operator) (?:handle|process|ring up|issue|complete) (.+)$/i.exec(
      count[1]
    );
  const rate = direct?.[1] || spoken?.[1];
  if (/^(?:per|a|each) (?:selling )?day$/i.test(rate)) return 'day';
  if (/^(?:per|an|each) (?:(?:working|clocked|staffed) )?hour$/i.test(rate)) return 'hour';
}

function comparisonSummary(rows, metric, clocked) {
  const visible = rows.length > 3 ? rows.slice(0, 2) : rows;
  const lines = visible.map(([name, code, , , average, , daily, hour]) => {
    const prefix = name + ' · ' + code + ' ';
    if (metric === 'average') return prefix + average + ' average bill';
    const value = clocked ? hour : daily;
    const rate =
      value === '—'
        ? 'hourly rate unavailable'
        : value +
          (value === '1.00' ? ' bill per ' : ' bills per ') +
          (clocked ? 'clocked hour' : 'selling day');
    if (metric === 'day' || metric === 'hour') return name + ' (' + code + ') · ' + rate;
    return prefix + average + ' average · ' + rate;
  });
  if (rows.length > 3) lines.push('See all ' + rows.length + ' cashier and currency rows below.');
  return lines.join('\n');
}

// Match only complete, non-overlapping timecards clipped to the report.
// Do not estimate working hours from the first and last sale.
async function clockedTime(req, names, dates) {
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const start = dates.$gte || new Date(0),
    stop = new Date(Math.min(Date.now(), +dates.$lte + 1));
  const shifts = await req.db
    .collection('shifts')
    .find(
      {
        license,
        branch_id,
        clock_in: { $lt: stop },
        $or: [{ clock_out: { $gt: start } }, { clock_out: null }],
      },
      {
        projection: {
          user_id: 1,
          clock_in: 1,
          clock_out: 1,
          status: 1,
          break_minutes: 1,
          worked_minutes: 1,
        },
      }
    )
    .sort({ clock_in: 1 })
    .limit(501)
    .toArray();
  const staff = new Map();
  if (shifts.length > 500)
    return {
      staff,
      note: 'More than 500 shifts overlap this period. Use a shorter period for hourly rates.',
    };
  for (const shift of shifts) {
    const id = String(shift.user_id);
    if (!names.has(id)) continue;
    const record = staff.get(id) || { windows: [], ms: 0 };
    staff.set(id, record);
    const a = Math.max(+start, +shift.clock_in),
      b = Math.min(+stop, +shift.clock_out);
    if (
      !(shift.clock_in instanceof Date) ||
      !(shift.clock_out instanceof Date) ||
      shift.status !== 'closed' ||
      !(b > a) ||
      +shift.clock_out > Date.now() ||
      a < record.windows.at(-1)?.end
    ) {
      record.invalid = true;
      continue;
    }
    const clipped = a !== +shift.clock_in || b !== +shift.clock_out;
    const pause = shift.break_minutes ?? 0;
    const minutes = Math.round((b - a) / 60000) - pause;
    if (
      !Number.isFinite(pause) ||
      pause < 0 ||
      minutes <= 0 ||
      (clipped && pause > 0) ||
      (!clipped && shift.worked_minutes != null && shift.worked_minutes !== minutes)
    ) {
      record.invalid = true;
      continue;
    }
    record.windows.push({ start: a, end: b });
    record.ms += minutes * 60000;
  }
  return {
    staff,
    note: staff.size
      ? ''
      : 'No matching timecards. Selling days count days with recorded bills, not time worked.',
  };
}

// Compare within a currency only. The sales repository already adjusts both
// discount fields for returns. Raw extra_discount can be a percentage.
async function read({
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
}) {
  const discounts = intent === 'employee_discounts';
  const scope = {
    branch_id: String(req.tenantContext.branchId),
    outlet: branch.branch_name,
    timezone: model.timeZone,
    from: range.start_date,
    to: range.end_date,
  };
  const clarify = (answer) => ({ scope, answer, employee_ids: [], metrics: [] });
  if (selection) {
    const name = names.get(selection.id);
    if (!name || name.toLowerCase() !== selection.name)
      throw Object.assign(
        new Error('This employee is no longer available in the current report.'),
        { statusCode: 403 }
      );
    names = new Map([[selection.id, name]]);
    scope.selected_employee = { id: selection.id, name: selection.name };
  }
  const rank =
    discounts &&
    (discountMetric(question) ||
      (['largest', 'saved', 'discounted'].includes(inheritedMetric) && inheritedMetric));
  if (rank) scope.cashier_metric = rank;
  const metric = !discounts && (cashierMetric(question) || inheritedMetric);
  if (metric) scope.cashier_metric = metric;
  const filters = discounts
    ? question
    : question.replace(
        /\b(?:bills?|transactions?|receipts?|checkouts?)\s+(?:per|an?)\s+(?:(?:clocked|staffed|working)\s+)?hour\b|\bhourly productivity\b/gi,
        ''
      );
  if (
    !selection &&
    !metric &&
    /\b(?:hours?|hourly|shifts?|cash|card|upi|credit|manual|coupons?|rewards?|only|excluding|except|across|branches|profit|margins?|named|overtime|attendance|trend|versus|vs)\b/i.test(
      filters
    )
  )
    return clarify(
      'I can compare all active cashiers for one outlet and period using posted bills. Remove the extra filter or choose another report.'
    );
  const dates = {
    ...(range.start_date ? { $gte: new Date(range.start_date) } : {}),
    $lte: new Date(range.end_date),
  };
  if (metric === 'billLeader') {
    // Count posted receipts once across currencies. No exchange rate or timecard is needed.
    const counts = await req.db
      .collection('sales')
      .aggregate(
        [
          ...model.employeeReceiptStages(dates, selection?.id),
          { $match: { seller: { $in: [...names.keys()] } } },
          { $group: { _id: '$seller', bills: { $sum: 1 } } },
          { $sort: { bills: -1, _id: 1 } },
        ],
        { maxTimeMS: 15000 }
      )
      .toArray();
    if (!counts.length) return clarify('No qualifying employee bills for this period.');
    if (counts.length > 500)
      return clarify('More than 500 cashiers. Select a shorter reporting period.');
    const rows = counts.map(({ _id, bills }) => [names.get(_id), bills]);
    const top = rows[0][1];
    const leaders = rows.filter((row) => row[1] === top);
    const label =
      leaders.length > 3 ? leaders.length + ' cashiers' : leaders.map((row) => row[0]).join(', ');
    return {
      scope,
      employee_ids: counts.map((row) => row._id),
      metrics: [],
      answer:
        label +
        (leaders.length > 1 ? ' tied for first with ' : ' handled ') +
        top +
        (top === 1 ? ' bill' : ' bills') +
        (leaders.length > 1 ? ' each.' : '.'),
      presentation: {
        version: 1,
        title: 'Bills by cashier · ' + String(period).replace(/_/g, ' '),
        columns: ['Employee', 'Bills'],
        rows,
        paginate: true,
        note:
          'Each posted bill counts once across all currencies.' +
          (req.user.access?.sales?.session_filter ? ' Limited to your open session.' : ''),
      },
    };
  }
  const time =
    !discounts &&
    metric !== 'day' &&
    metric !== 'average' &&
    require('./ai-assist-staff-activity').allowed(req)
      ? await clockedTime(req, names, dates)
      : { staff: new Map(), note: 'Selling days count days with recorded bills, not time worked.' };
  if ((metric === 'hour' || filters !== question) && !time.staff.size)
    return clarify(time.note + ' A reliable hourly rate is unavailable.');
  const sales = req.db.collection('sales').aggregate(
    [
      ...model.employeeReceiptStages(dates, selection?.id),
      ...require('./ai-assist-employee-amounts').employeeAmounts(branch),
      { $match: { seller: { $in: [...names.keys()] } } },
      {
        $project: {
          date: 1,
          seller: 1,
          amount: 1,
          invalidReceipt: 1,
          currencyCode: 1,
          currencyDigits: 1,
          currency_code: 1,
          currency_digits: 1,
          discount: 1,
          sale_extra_discount: 1,
          extra_discount: 1,
          day: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: model.timeZone } },
        },
      },
    ],
    { maxTimeMS: 15000 }
  );
  const currencies = new Map();
  let skipped = 0;
  for await (const sale of sales) {
    if (sale.invalidReceipt) throw require('./ai-assist-recorded-sales').receiptError();
    const code = sale.currencyCode || sale.currency_code || home.currencyCode;
    if (!/^[A-Z]{3}$/.test(code)) {
      skipped++;
      continue;
    }
    const setting = policy({
      currencyCode: code,
      currencyDigits:
        sale.currencyDigits ??
        sale.currency_digits ??
        (code === home.currencyCode ? home.currencyDigits : undefined),
    });
    const digits = setting.currencyDigits;
    let amount, line, bill;
    try {
      amount = toMinor(sale.amount, setting);
      if (discounts) {
        if (sale.sale_extra_discount == null && Number(sale.extra_discount || 0) !== 0) {
          skipped++;
          continue;
        }
        line = toMinor(sale.discount || 0, setting);
        bill = toMinor(sale.sale_extra_discount || 0, setting);
        if (line < 0 || bill < 0) {
          skipped++;
          continue;
        }
      }
    } catch {
      skipped++;
      continue;
    }
    if (!currencies.has(code)) currencies.set(code, { digits, records: new Map() });
    const group = currencies.get(code);
    if (group.digits !== digits)
      return clarify(
        'Receipts use conflicting precision for ' +
          code +
          '. Check currency settings before comparing employees.'
      );
    if (!group.records.has(sale.seller))
      group.records.set(sale.seller, {
        id: sale.seller,
        name: names.get(sale.seller),
        bills: 0,
        matched: 0,
        amount: 0,
        discounted: 0,
        saved: 0,
        largest: 0,
        days: new Set(),
      });
    const row = group.records.get(sale.seller);
    row.bills++;
    const clock = time.staff.get(sale.seller);
    if (
      clock &&
      !clock.invalid &&
      clock.windows.some((w) => sale.date >= w.start && sale.date < w.end)
    )
      row.matched++;
    row.amount += amount;
    row.days.add(sale.day);
    if (discounts && line + bill > 0) {
      row.discounted++;
      row.saved += line + bill;
      row.largest = Math.max(row.largest, line + bill);
    }
  }
  if (selection && !currencies.size) {
    return {
      scope,
      employee_ids: [selection.id],
      metrics: [],
      answer: skipped
        ? 'No verified receipts for this employee. Check incomplete amounts.'
        : 'No qualifying bills for this employee in the selected period.',
    };
  }
  const rows = [],
    employee_ids = [],
    summary = [];
  for (const [code, { digits, records }] of [...currencies].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const money = (n) =>
      fromMinor(n, { currencyCode: code, currencyDigits: digits }).toFixed(digits);
    const ordered = [...records.values()].sort(
      (a, b) =>
        (discounts ? b[rank || 'discounted'] - a[rank || 'discounted'] : b.bills - a.bills) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id)
    );
    if (rank === 'saved' || rank === 'largest') {
      const top = ordered[0][rank];
      const leaders = ordered
        .filter((r) => r[rank] === top)
        .map((r) => r.name)
        .join(', ');
      const label = rank === 'saved' ? 'Highest total discount' : 'Largest discount on one bill';
      summary.push(
        top
          ? code + ' · ' + label + ' · ' + leaders + ' (' + money(top) + ').'
          : code + ' · No line or bill discounts recorded.'
      );
    } else if (discounts && selection) {
      const r = ordered[0];
      summary.push(
        r.name +
          ' · ' +
          r.discounted +
          ' of ' +
          r.bills +
          ' bills discounted for a total of ' +
          code +
          ' ' +
          money(r.saved) +
          '.'
      );
    } else if (discounts) {
      const most = ordered[0].discounted;
      const highest = Math.max(...ordered.map((r) => r.saved));
      const leaders = (field, n) =>
        ordered
          .filter((r) => r[field] === n)
          .map((r) => r.name)
          .join(', ');
      summary.push(
        most
          ? code +
              ' · Most discounted bills · ' +
              leaders('discounted', most) +
              ' (' +
              most +
              '). Highest discount value · ' +
              leaders('saved', highest) +
              ' (' +
              money(highest) +
              ').'
          : code + ' · No line or bill discounts recorded.'
      );
    }
    for (const r of ordered) {
      employee_ids.push(r.id);
      if (time.staff.size) {
        const clock = time.staff.get(r.id);
        const usable = clock && !clock.invalid && clock.ms > 0;
        rows.push([
          r.name,
          code,
          r.bills,
          money(r.amount),
          money(Math.round(r.amount / r.bills)),
          usable ? r.matched : '—',
          usable ? (clock.ms / 3600000).toFixed(2) : '—',
          usable ? ((r.matched * 3600000) / clock.ms).toFixed(2) : '—',
        ]);
        continue;
      }
      rows.push(
        discounts
          ? [
              r.name,
              code,
              r.bills,
              r.discounted,
              ((100 * r.discounted) / r.bills).toFixed(1) + '%',
              money(rank === 'largest' ? r.largest : r.saved),
            ]
          : [
              r.name,
              code,
              r.bills,
              money(r.amount),
              money(Math.round(r.amount / r.bills)),
              r.days.size,
              (r.bills / r.days.size).toFixed(2),
            ]
      );
    }
  }
  if (rows.length > 500)
    return clarify(
      'More than 500 employee and currency combinations. Select a shorter reporting period.'
    );
  const note = discounts
    ? 'Each bill counts once. Line and bill discounts include automatic discounts. Coupons and loyalty are excluded.'
    : time.staff.size
      ? 'Sales include all qualifying bills. Hourly rates count bills from clock-in up to but excluding clock-out, divided by closed shift hours after breaks. Hours repeat across currencies. A dash means timecards were missing, open, overlapping, inconsistent or split across periods with an unallocated break.'
      : time.note;
  const answer = rows.length
    ? discounts
      ? summary.join('\n')
      : comparisonSummary(rows, metric, time.staff.size > 0)
    : 'No qualifying employee bills for this period.';
  return {
    scope,
    employee_ids,
    metrics: [],
    answer:
      answer +
      (skipped
        ? ' Excluded ' + skipped + ' receipts with incomplete or inconsistent amounts.'
        : ''),
    presentation: {
      version: 1,
      title:
        (discounts ? 'Employee discounts' : 'Cashier performance') +
        ' · ' +
        String(period).replace(/_/g, ' '),
      layout: 'visitHistory',
      paginate: true,
      rows,
      columns: discounts
        ? [
            'Employee',
            'Currency',
            'Bills',
            'Discounted',
            'Share',
            rank === 'largest' ? 'Largest bill discount' : 'Discount value',
          ]
        : time.staff.size
          ? [
              'Employee',
              'Currency',
              'Bills',
              'Sales',
              'Average bill',
              'On shift',
              'Hours',
              'Bills per hour',
            ]
          : [
              'Employee',
              'Currency',
              'Bills',
              'Sales',
              'Average bill',
              'Selling days',
              'Bills per day',
            ],
      note:
        note +
        ' Partial returns use remaining values. Cancelled and fully returned bills are excluded.' +
        (req.user.access?.sales?.session_filter ? ' Limited to your open session.' : ''),
    },
  };
}
function productivity(question) {
  return (
    /\b(?:cashiers?|employees?|staff|salespeople|salesperson|team|checkout operators?)\b/i.test(
      question
    ) &&
    /\b(?:productivity|how productive)\b/i.test(question) &&
    !/\b(?:increase|improve|boost|enable|change|set|permissions?|salary|wages?|commission|attendance)\b/i.test(
      question
    )
  );
}
module.exports = { read, productivity, cashierMetric, billLeader, discountMetric };
