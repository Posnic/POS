'use strict';

const moment = require('moment-timezone');
const money = require('../utils/currency');
const { customerFilter } = require('./ai-assist-largest-bill');

// Resolve day counts relative to the outlet's due dates. Bounds are inclusive
// internally. Explicitly different wording such as "over" and "at least"
// must remain distinguishable at the boundary.
function dayRange(text) {
  const span = /^(?:between )?(\d{1,5}) *(?:-|to|through|and) *(\d{1,5})[ -]days?$/.exec(text);
  if (span) {
    const min = Number(span[1]),
      max = Number(span[2]);
    if (text.startsWith('between ') !== text.includes('and')) return null;
    if (!min || max < min) return { invalid: true };
    return { min, max, label: min + ' to ' + max + ' days past due' };
  }
  const single =
    /^(?:(older than|more than|over|at least|under|less than|up to|at most|exactly) )?(\d{1,5})(\+)?[ -]days?( or more)?$/.exec(
      text
    );
  if (!single || [single[1], single[3], single[4]].filter(Boolean).length > 1) return null;
  const days = Number(single[2]),
    unit = days === 1 ? ' day' : ' days';
  const op = single[1] || (single[3] || single[4] ? 'at least' : 'exactly');
  if (/^(older than|over|more than)$/.test(op))
    return { min: days + 1, label: 'more than ' + days + unit + ' past due' };
  if (!days) return { invalid: true };
  if (op === 'at least') return { min: days, label: 'at least ' + days + unit + ' past due' };
  if (op === 'exactly')
    return { min: days, max: days, label: 'exactly ' + days + unit + ' past due' };
  const strict = op === 'under' || op === 'less than';
  if (strict && days === 1) return { invalid: true };
  return {
    min: 1,
    max: days - Number(strict),
    label: (strict ? 'under ' : 'up to ') + days + unit + ' past due',
  };
}
function ageWords(question) {
  return question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/[\u2013\u2014]/g, '-');
}
function overdueThreshold(question) {
  const subject = ageWords(question)
    .replace(
      /^((?:show|list|find|display|which) (?:all )?)?customers with (?:outstanding )?balances /,
      '$1customer balances '
    )
    .replace(
      /^(?:(?:can|could|would) you )?(?:(?:show|list|find|display)(?: me)? |which )?(?:(?:the|all) )?/,
      ''
    );
  const match =
    /^(overdue )?(?:(?:customer )?(debts?|receivables?|outstanding balances?|balances?|unpaid (?:bills?|invoices?)|customers?|buyers?|clients?)|who (?:is|owes us money)) (?:(?:that|which|who) )?(?:(?:are|is) )?(?:(overdue|past[ -]due|late)(?: by)? )?(.+?)(?: (overdue|past[ -]due|late))?$/.exec(
      subject
    );
  if (!match) return null;
  if (
    !match[1] &&
    !match[3] &&
    !match[5] &&
    (!match[2] ||
      !/^older than /.test(match[4]) ||
      /^(customers?|buyers?|clients?|balances?)$/.test(match[2]))
  )
    return null;
  return dayRange(match[4]);
}

// A short age fragment is only meaningful immediately after a customer
// balance report. Never use the fragment to schedule or prepare reminders.
function ageReply(question) {
  const text = ageWords(question);
  if (/^(?:break (?:it|these|them) down by age|show (?:the )?ag(?:e)?ing breakdown)$/.test(text))
    return { intent: 'receivable_ageing' };
  if (/^(?:only|just) (?:the )?(?:overdue|past due)(?: ones| customers)?$/.test(text))
    return { intent: 'overdue_customers', range: { min: 1, label: 'past due' } };
  const value = text
    .replace(
      /^(?:(?:what|how) about |and |who is in |show |list )?(?:(?:only|just) )?(?:the )?/,
      ''
    )
    .replace(/ instead$/, '')
    .replace(/ (?:bucket|band|overdue|late|past[ -]due)$/, '');
  if (value === text && /^\d+ days?$/.test(value)) return null;
  const range = dayRange(value);
  return range ? { intent: 'overdue_customers', range } : null;
}

// Use the same range grammar for reports and reminder reviews. Only a
// complete draft request can select a range. No delivery verbs or recipients.
function reminderRequest(question) {
  const text = ageWords(question).replace(/,? (?:do not send|don't send|without sending)$/, '');
  const match =
    /^(?:please )?(?:prepare|draft|write|compose|create|generate) (?:(?:a|one) )?(?:payment )?reminders?(?: drafts?)?(?: (?:per|for each) (invoice|bill|receipt|customer))?(?: for (.+))?$/.exec(
      text
    );
  if (!match) return null;
  const perBill = !!match[1] && match[1] !== 'customer';
  const subject = match[2];
  if (
    !subject ||
    /^(?:them|(?:the )?(?:above|listed) (?:list|customers|balances)|(?:each of )?(?:these|those)(?: overdue)?(?: customers| bills| invoices| balances)?)$/.test(
      subject
    )
  )
    return {
      follow: true,
      perBill: perBill || /^each of (?:these|those) (?:invoices|bills)$/.test(subject || ''),
    };
  const range = overdueThreshold(subject.replace(/^(bills?|invoices?) /, 'unpaid $1 '));
  return range ? { range, perBill } : null;
}

function rangeKey(range) {
  if (!range || range.label === 'past due') return;
  return range.label.replace(/ past due$/, '');
}
function storedRange(key) {
  if (typeof key !== 'string' || key.length > 40) return null;
  const range = dayRange(key);
  return range && !range.invalid && rangeKey(range) === key ? range : null;
}

// Match the whole request. Never widen a named account, date, outlet or
// reminder instruction to a list of every customer in the current outlet.
function customerRequest(question) {
  if (typeof question !== 'string' || question.length > 200) return;
  const text = question
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?.!।]+$/u, '')
    .replace(/^(?:कृपया|தயவுசெய்து) /u, '')
    .replace(/,? (?:लिस्ट कर दो|दिखाएँ|दिखाएं|बताओ|சொல்லுங்கள்|காட்டுங்கள்)$/u, '');
  if (
    /^ग्राहकों (?:को (?:अभी )?कितना (?:पैसा|रुपया) चुकाना है|का (?:कुल )?बकाया (?:कितना है|बताइए))$/u.test(
      text
    )
  )
    return { intent: 'customer_balances', locale: 'hi' };
  if (
    /^(?:जो ग्राहक (?:इनवॉयस|इनवॉइस|बिल की) (?:ड्यू डेट|तारीख) मिस कर चुके हैं,? उन्हें (?:पहचानो|दिखाओ)|किन ग्राहकों की भुगतान तारीख निकल गई है)$/u.test(
      text
    )
  )
    return { intent: 'overdue_customers', locale: 'hi' };
  if (
    /^(?:வாடிக்கையாளர்கள் (?:எனக்கு |நமக்கு )?(?:இன்னும் )?எவ்வளவு பணம்(?: கொடுக்க வேண்டும்)?|வாடிக்கையாளர்களின் (?:மொத்த )?பாக்கி எவ்வளவு)$/u.test(
      text
    )
  )
    return { intent: 'customer_balances', locale: 'ta' };
  if (
    /^(?:இன்வாய்ஸ் (?:கடன்ற|கடந்த|கெடு) தேதிகளை(?:த்)? தவறவிட்ட வாடிக்கையாளர்களை அடையாளம் (?:காண்பீர்கள்|காட்டவும்)|கெடு கடந்த வாடிக்கையாளர்கள் யார்)$/u.test(
      text
    )
  )
    return { intent: 'overdue_customers', locale: 'ta' };
}

const localDebt = {
  hi: {
    customer_balances: 'ग्राहकों का बकाया',
    overdue_customers: 'समय पर न चुकाया गया बकाया',
    empty: 'कोई सत्यापित बकाया नहीं मिला।',
    guide: 'Invoices में बिना भुगतान और आंशिक भुगतान वाले बिल देखें।',
    overdue: 'केवल वे बिल गिनें जिनकी भुगतान तारीख बीत चुकी है।',
    open: 'हर मुद्रा में बची हुई राशि अलग से जोड़ें।',
  },
  ta: {
    customer_balances: 'வாடிக்கையாளர் பாக்கி',
    overdue_customers: 'கெடு கடந்த பாக்கி',
    empty: 'உறுதிப்படுத்தப்பட்ட பாக்கி எதுவும் இல்லை.',
    guide: 'Invoices இல் செலுத்தாத அல்லது பகுதி செலுத்திய பில்களைப் பார்க்கவும்.',
    overdue: 'கெடு கடந்த பில்களை மட்டும் கணக்கிடவும்.',
    open: 'ஒவ்வொரு நாணயத்திற்கும் பாக்கியைத் தனியாகக் கூட்டவும்.',
  },
};
function debtLabels(question, intent, preference) {
  const request = customerRequest(question);
  if (!request || request.intent !== intent) return;
  return localDebt[!preference || preference === 'auto' ? request.locale : preference];
}
function debtGuide(question, intent, preference) {
  const labels = debtLabels(question, intent, preference);
  if (labels)
    return labels.guide + '\n' + (intent === 'overdue_customers' ? labels.overdue : labels.open);
}

function intentFrom(question) {
  const local = customerRequest(question);
  if (local) return local.intent;
  if (reminderRequest(question)?.range) return 'payment_reminders';
  if (overdueThreshold(question)) return 'overdue_customers';
  if (
    /\b(?:prepare|draft|compose|write|create|generate)\b/i.test(question) &&
    /\b(?:reminders?|messages?|notices?)\b/i.test(question) &&
    /\b(?:overdue|past[ -]due|late payments?)\b/i.test(question) &&
    !/\b(?:suppliers?|vendors?|payables?|employees?|staff)\b/i.test(question)
  )
    return 'payment_reminders';
  if (
    /\b(?:suppliers?|vendors?|payables?|record|collect|remind\w*|send|email|write off|settle|apply)\b/i.test(
      question
    )
  )
    return;
  if (
    /\b(?:ageing|aging|age breakdown|age analysis|(?:how far|how long|how many days) (?:past|overdue)|days past due)\b/i.test(
      question
    ) &&
    /\b(?:receivables?|debtors?|customers?|buyers?|owe|unpaid invoices?|outstanding invoices?)\b/i.test(
      question
    )
  )
    return 'receivable_ageing';
  if (
    /\b(?:customers|buyers|clients|debtors)\b/i.test(question) &&
    /\b(?:overdue|past[ -]due|behind on payments|miss(?:ed)? (?:their |the )?(?:invoice |payment )?due dates?|due dates? (?:miss|passed|expired)|(?:haven['’]t|have not|didn['’]t|did not|not|never) paid\b.{0,45}\bby (?:their |the )?due date)\b/i.test(
      question
    )
  )
    return 'overdue_customers';
  if (
    /\b(?:customers|buyers|clients|debtors)\b/i.test(question) &&
    /\b(?:outstanding|unpaid|unsettled|owe|owing|dues?|balances? due|on credit)\b/i.test(question)
  )
    return 'customer_balances';
}

function canRead(req) {
  return (
    require('./ai-assist-invoice-list').canReadInvoices(req) &&
    require('./ai-assist-customer-visits').canRead(req) &&
    req.user.access?.customer?.read !== false
  );
}

const bands = [
  'Not due',
  'Due today',
  '1-30 days',
  '31-60 days',
  '61-90 days',
  '91+ days',
  'No due date',
];
const isOverdueBand = (age) => age >= 2 && age <= 5;
function daysPastDue(value, now) {
  if (!value) return null;
  const due =
    typeof value === 'string'
      ? moment.tz(value, moment.ISO_8601, true, now.tz())
      : moment.tz(value, now.tz());
  return due.isValid() ? now.diff(due.startOf('day'), 'days') : null;
}
function bucket(value, now) {
  const days = daysPastDue(value, now);
  if (days === null) return 6;
  return days < 0 ? 0 : days === 0 ? 1 : days <= 30 ? 2 : days <= 60 ? 3 : days <= 90 ? 4 : 5;
}

// Statements, ageing and reminder previews must agree on the stored
// currency and precision. Never round a disputed amount into a valid debt.
function accountPolicy(sale, home) {
  const code = sale.currencyCode ?? sale.currency_code;
  const digits = sale.currencyDigits ?? sale.currency_digits;
  if (
    (code != null && code !== '' && !/^[A-Z]{3}$/.test(code)) ||
    (digits != null && (!Number.isInteger(digits) || digits < 0 || digits > 4)) ||
    (sale.currency_code != null && sale.currency_code !== code) ||
    (sale.currency_digits != null && sale.currency_digits !== digits)
  )
    return;
  const currency = code || home.currencyCode || home.currencySymbol || 'Local';
  return {
    currency,
    setting: money.policy({
      currencyCode: currency,
      currencyDigits: digits ?? (currency === home.currencyCode ? home.currencyDigits : undefined),
    }),
  };
}
function exactMinor(value, setting) {
  if (typeof value !== 'number' && typeof value !== 'string') throw Error('Invalid amount');
  const text = String(value).trim();
  const minor = money.toMinor(text, setting);
  const digits = setting.currencyDigits;
  const [, fraction = '', exponent = '0'] = /^[+-]?\d+(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  const excess = fraction.length - Number(exponent) - digits;
  if (excess > 0 && /[1-9]/.test(text.split(/[eE]/)[0].replace(/\D/g, '').slice(-excess)))
    throw Error('Amount exceeds currency precision');
  return minor;
}
function reconciling(sale) {
  return Boolean(
    sale.invoice_payment_pending ||
    sale.payment_correction_pending ||
    sale.refund_reconciliation_pending
  );
}

function balance(sale, setting) {
  return reconciledAmounts(sale, setting)?.due ?? null;
}

function reconciledAmounts(sale, setting) {
  if (reconciling(sale)) return null;
  const present = (x) => x != null && String(x).trim() !== '';
  const minor = (x) => exactMinor(x, setting);
  const total = [sale.sales_total, sale.total, sale.items_total].find(present);
  if (!present(total)) return null;
  const gross = minor(total);
  const paid = [sale.partial_balance, sale.paid_amount].find(present);
  const pending = present(sale.payment_pending) ? minor(sale.payment_pending) : null;
  const net = sale.sale_process === 'PartialReturn' ? minor(sale.items_total) : gross;
  const settled = present(paid)
    ? minor(paid)
    : sale.payment_status.toLowerCase() === 'unpaid'
      ? 0
      : null;
  if (
    present(sale.partial_balance) &&
    present(sale.paid_amount) &&
    minor(sale.paid_amount) !== settled
  )
    return null;
  if (net < 0 || net > gross || (settled !== null && (settled < 0 || settled > net))) return null;
  if (pending === null) return settled === null ? null : { net, due: net - settled };
  if (pending < 0 || pending > net || (settled !== null && pending + settled !== net)) return null;
  return { net, due: pending };
}

function isPostedInvoice(invoice) {
  return !!invoice && !/^(?:draft|cancelled|canceled|voided|void)$/i.test(invoice.status);
}

function linkedInvoiceMatches(invoice, saleId, customerId) {
  return (
    isPostedInvoice(invoice) &&
    String(invoice.sale_id) === String(saleId) &&
    (!invoice.customer_id || String(invoice.customer_id) === String(customerId))
  );
}

// Apply the display limit only after reconciling each candidate. A stale
// partial-payment status with zero debt must not displace an older open bill.
async function outstandingRows(sales, match, wall, branch, limit) {
  const home = money.policy(branch);
  const rows = [];
  const invalid = () =>
    Object.assign(
      new Error(
        'Check invoice balances and finish pending payments or returns before searching again.'
      ),
      { statusCode: 409 }
    );
  let filter = match;
  while (rows.length < limit) {
    const page = await sales
      .aggregate(
        [
          { $match: filter },
          { $sort: { date: -1, _id: -1 } },
          { $match: { payment_status: /^(?:unpaid|pending|partial|partial[l]?y paid)$/i } },
          { $limit: limit },
          {
            $project: {
              sales_id: 1,
              date: 1,
              customer_name: 1,
              customer_id: 1,
              payment_mode: 1,
              payment_status: 1,
              sales_total: 1,
              total: 1,
              items_total: 1,
              sale_process: 1,
              partial_balance: 1,
              paid_amount: 1,
              payment_pending: 1,
              currencyCode: 1,
              currency_code: 1,
              currencyDigits: 1,
              currency_digits: 1,
              invoice_payment_pending: 1,
              payment_correction_pending: 1,
              refund_reconciliation_pending: 1,
              source_invoice_id: 1,
              source: {
                $convert: {
                  input: '$source_invoice_id',
                  to: 'objectId',
                  onError: null,
                  onNull: null,
                },
              },
            },
          },
          {
            $lookup: {
              from: 'invoices',
              localField: 'source',
              foreignField: '_id',
              pipeline: [{ $match: wall }, { $project: { sale_id: 1, customer_id: 1, status: 1 } }],
              as: 'invoice',
            },
          },
        ],
        { maxTimeMS: 10000 }
      )
      .toArray();
    for (const sale of page) {
      const account = accountPolicy(sale, home);
      if (
        !account ||
        (sale.source_invoice_id != null &&
          !linkedInvoiceMatches(sale.invoice[0], sale._id, sale.customer_id))
      )
        throw invalid();
      const { currency, setting } = account;
      let amounts;
      try {
        amounts = reconciledAmounts(sale, setting);
      } catch {
        throw invalid();
      }
      if (!amounts) throw invalid();
      const { net, due } = amounts;
      if (!due) continue;
      rows.push({
        ...sale,
        currencyCode: currency,
        currencyDigits: setting.currencyDigits,
        amount: money.fromMinor(net, setting),
        balance: money.fromMinor(due, setting),
      });
      if (rows.length === limit) break;
    }
    if (page.length < limit) break;
    const last = page.at(-1);
    filter = {
      $and: [
        match,
        { $or: [{ date: { $lt: last.date } }, { date: last.date, _id: { $lt: last._id } }] },
      ],
    };
  }
  return rows;
}

function canReadSummary(req) {
  return (
    require('./ai-assist-invoice-list').canReadInvoices(req) &&
    req.user.access?.sales?.session_filter !== true
  );
}

// Invoice documents include the printed total. For issued invoices the booked
// sale may differ after rounding. Never combine currencies or unsettled debt.
async function invoiceSummary(req, model) {
  const { branchId, licenseId } = req.tenantContext;
  const wall = { branch_id: branchId, license: licenseId };
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const home = money.policy(branch);
  const timezone = require('../utils/date-preference').branchTimezone(branch);
  const now = moment.tz(timezone);
  const scope = {
    branch_id: String(branchId),
    outlet: branch.branch_name || 'Current outlet',
    timezone,
    as_of: now.toISOString(),
  };
  const groups = new Map();
  const invalid = () =>
    Object.assign(
      new Error(
        'Check invoice balances and pending payments or returns before running this report.'
      ),
      { statusCode: 409 }
    );
  const cursor = req.db.collection('invoices').aggregate(
    [
      {
        $match: {
          ...wall,
          status: { $in: require('../repositories/invoice.repository').OWED },
          deleted: { $ne: true },
          is_deleted: { $ne: true },
          training: { $ne: true },
          is_training: { $ne: true },
        },
      },
      {
        $project: {
          sale_id: 1,
          customer_id: 1,
          sale_total: 1,
          total: 1,
          status: 1,
          paid_amount: 1,
          balance: 1,
          due_date: 1,
          currencyCode: 1,
          currency_code: 1,
          currencyDigits: 1,
          currency_digits: 1,
          source: {
            $convert: { input: '$sale_id', to: 'objectId', onError: null, onNull: null },
          },
        },
      },
      {
        $lookup: {
          from: 'sales',
          localField: 'source',
          foreignField: '_id',
          pipeline: [
            {
              $match: {
                ...wall,
                deleted: { $ne: true },
                is_deleted: { $ne: true },
                training: { $ne: true },
                is_training: { $ne: true },
              },
            },
            {
              $project: {
                source_invoice_id: 1,
                customer_id: 1,
                payment_status: 1,
                sale_process: 1,
                sales_total: 1,
                total: 1,
                items_total: 1,
                partial_balance: 1,
                paid_amount: 1,
                payment_pending: 1,
                invoice_payment_pending: 1,
                refund_reconciliation_pending: 1,
                payment_correction_pending: 1,
                currencyCode: 1,
                currency_code: 1,
                currencyDigits: 1,
                currency_digits: 1,
              },
            },
          ],
          as: 'sales',
        },
      },
    ],
    { maxTimeMS: 15000 }
  );
  for await (const doc of cursor) {
    const sale = doc.sales[0];
    if (
      doc.sale_id != null &&
      (!sale ||
        (sale.source_invoice_id != null && String(sale.source_invoice_id) !== String(doc._id)) ||
        (doc.customer_id &&
          sale.customer_id &&
          String(doc.customer_id) !== String(sale.customer_id)) ||
        (sale.sale_process != null &&
          !['Add', 'Edit', 'PartialReturn'].includes(sale.sale_process)) ||
        !/^(?:unpaid|pending|partial|partial[l]?y paid)$/i.test(sale.payment_status))
    )
      throw invalid();
    const account = accountPolicy(doc, home);
    if (!account) throw invalid();
    const { currency, setting } = account;
    const digits = setting.currencyDigits;
    let due;
    try {
      const total = exactMinor(doc.sale_total ?? doc.total, setting);
      const paid = doc.paid_amount == null ? null : exactMinor(doc.paid_amount, setting);
      due =
        doc.balance != null
          ? exactMinor(doc.balance, setting)
          : total - (paid ?? (doc.status === 'unpaid' ? 0 : NaN));
      if (
        !Number.isSafeInteger(due) ||
        due <= 0 ||
        due > total ||
        (paid !== null && total - due !== paid) ||
        (doc.status === 'unpaid') !== (due === total)
      )
        throw invalid();
      if (sale) {
        const posted = accountPolicy(sale, home);
        const amounts = reconciledAmounts(sale, setting);
        if (
          posted?.currency !== currency ||
          posted.setting.currencyDigits !== digits ||
          amounts?.due !== due ||
          amounts.net !== total
        )
          throw invalid();
      }
    } catch {
      throw invalid();
    }
    if (!groups.has(currency))
      groups.set(currency, { digits, count: 0, total: 0n, late: 0, overdue: 0n });
    const group = groups.get(currency);
    if (group.digits !== digits) throw invalid();
    group.count++;
    group.total += BigInt(due);
    if (isOverdueBand(bucket(doc.due_date, now.clone().startOf('day')))) {
      group.late++;
      group.overdue += BigInt(due);
    }
  }
  const rows = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, g]) => {
      const format = (n) => {
        const s = String(n).padStart(g.digits + 1, '0');
        return g.digits ? s.slice(0, -g.digits) + '.' + s.slice(-g.digits) : s;
      };
      return [code, g.count, format(g.total), g.late, format(g.overdue)];
    });
  const answer = rows.length
    ? rows
        .map(
          ([code, count, total, late, overdue]) =>
            code +
            ' ' +
            total +
            ' outstanding across ' +
            count +
            (count === 1 ? ' invoice' : ' invoices') +
            '. ' +
            late +
            ' overdue (' +
            code +
            ' ' +
            overdue +
            ').'
        )
        .join('\n')
    : 'No outstanding invoices at this outlet.';
  return {
    answer,
    scope,
    metrics: [],
    presentation: {
      version: 1,
      title: 'Invoice receivables',
      layout: 'visitHistory',
      paginate: true,
      columns: ['Currency', 'Open invoices', 'Outstanding', 'Overdue invoices', 'Overdue amount'],
      rows,
      note:
        'Balances as of ' +
        now.format('YYYY-MM-DD HH:mm z') +
        '. Invoices due today or without a due date are excluded from overdue amounts.',
    },
  };
}

async function read(
  req,
  model,
  intent,
  question,
  { ageSummary = false, asOf = new Date(), billMode, ageFilter, priorOverdue, preference } = {}
) {
  if (!canRead(req))
    throw Object.assign(new Error('Customer, invoice and financial report access is required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const scope = {
    branch_id: String(branchId),
    timezone: model.timeZone,
    as_of: asOf.toISOString(),
  };
  const now = moment.tz(scope.as_of, model.timeZone).startOf('day');
  const wall = { license: licenseId, branch_id: branchId };
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const home = money.policy(branch);
  const prompt = (answer) => ({ answer, scope, customer_ids: [], metrics: [] });
  const drafts = intent === 'payment_reminders';
  const request = drafts && reminderRequest(question);
  const perBill =
    drafts &&
    (billMode ??
      request?.perBill ??
      /\b(?:each|per|every|individual)\s+(?:(?:unpaid|overdue|late|outstanding|past[- ]due)\s+)?(?:bill|invoice|receipt)s?\b/i.test(
        question
      ));
  const oldScope = priorOverdue?.scope;
  if (
    request?.follow &&
    (priorOverdue?.intent !== 'overdue_customers' ||
      !priorOverdue.presentation ||
      oldScope?.branch_id !== scope.branch_id ||
      !oldScope.overdue_snapshot ||
      (oldScope.overdue_range && !storedRange(oldScope.overdue_range)))
  )
    return prompt(
      'Open an overdue customer report first, then ask for drafts from that list. Nothing was sent.'
    );
  const threshold = drafts
    ? request?.range || (request?.follow ? storedRange(oldScope.overdue_range) : ageFilter)
    : intent === 'overdue_customers'
      ? ageFilter || overdueThreshold(question)
      : null;
  if (threshold?.invalid)
    return prompt('Choose positive days in ascending order, such as 31 to 60 days past due.');
  const overdueOnly = drafts || intent === 'overdue_customers';
  const instructions = (request ? '' : question).replace(
    /\b(?:don['’]?t|do not|never|without)\s+(?:send(?:ing)?|contact(?:ing)?|notify(?:ing)?)\b/gi,
    ''
  );
  if (
    drafts &&
    /\b(?:for|to)\s+(?:customer\s+)?(?!all\b|our\b|an?\b|every\b|each\b|customers?\b|the\b|overdue\b|past\b|late\b|unpaid\b|chase\b|remind\b|follow\b|collect\b)[a-z]+/i.test(
      instructions
    )
  )
    return prompt(
      'These drafts cover all overdue customers. Search the overdue customer list to review a specific account. Nothing was sent.'
    );
  if (
    overdueOnly &&
    !threshold &&
    /\b(?:send|notify|schedule|deliver|text them|every day|weekly|daily|automatically|tomorrow|except|excluding|only|named|specific|suppliers?|vendors?|payables?)\b|\d|@/i.test(
      instructions
    )
  )
    return prompt(
      drafts
        ? 'I can prepare drafts for all overdue customers at this outlet. Nothing was sent or scheduled.'
        : 'Choose a single overdue range, such as 31 to 60 days past due.'
    );
  if (
    !threshold &&
    !request &&
    /\d|\b(?:last|yesterday|tomorrow|since|between|before|after|except|excluding|above|below|only|across|branches|month|week|year)\b/i.test(
      question
    )
  )
    return prompt(
      'This report shows all current customer balances at this outlet. Ask for accounts receivable ageing to see overdue amounts by age.'
    );
  // Bind a follow-up to the exact bills the operator just saw. Re-read
  // permissions and current balances on every request, including copy.
  const snapshot =
    overdueOnly && (!drafts || request?.follow)
      ? require('node:crypto').createHash('sha256')
      : null;
  const visible = await customerFilter(req.tenantContext, {});
  const oid = (input) => ({ $convert: { input, to: 'objectId', onError: null, onNull: null } });
  const cursor = req.db.collection('sales').aggregate(
    [
      {
        $match: {
          ...wall,
          deleted: { $ne: true },
          is_deleted: { $ne: true },
          training: { $ne: true },
          is_training: { $ne: true },
          payment_status: /^(?:unpaid|pending|partial|partial[l]?y paid)$/i,
          $or: [
            { sale_process: { $in: ['Add', 'Edit', 'PartialReturn'] } },
            { sale_process: null, source_invoice_id: { $ne: null } },
          ],
        },
      },
      ...(snapshot ? [{ $sort: { _id: 1 } }] : []),
      {
        $project: {
          invoice_payment_pending: 1,
          payment_correction_pending: 1,
          refund_reconciliation_pending: 1,
          currency_code: 1,
          currency_digits: 1,
          sales_id: 1,
          sales_total: 1,
          items_total: 1,
          total: 1,
          payment_status: 1,
          partial_balance: 1,
          paid_amount: 1,
          payment_pending: 1,
          sale_process: 1,
          currencyCode: 1,
          currencyDigits: 1,
          due_date: 1,
          person: oid('$customer_id'),
          linked: { $ne: [{ $ifNull: ['$source_invoice_id', null] }, null] },
          source: oid('$source_invoice_id'),
        },
      },
      {
        $lookup: {
          from: 'customers',
          localField: 'person',
          foreignField: '_id',
          pipeline: [{ $match: visible }, { $project: { name: 1 } }],
          as: 'customer',
        },
      },
      { $unwind: '$customer' },
      {
        $match: {
          'customer.name': {
            $type: 'string',
            $not: /^\s*(?:walk[- ]?in(?:[- ]customer)?|guest)?\s*$/i,
          },
        },
      },
      {
        $lookup: {
          from: 'invoices',
          localField: 'source',
          foreignField: '_id',
          pipeline: [
            { $match: wall },
            { $project: { invoice_id: 1, sale_id: 1, customer_id: 1, status: 1, due_date: 1 } },
          ],
          as: 'invoice',
        },
      },
    ],
    { maxTimeMS: 15000 }
  );
  const groups = new Map(),
    ids = new Set(),
    unverified = new Set();
  let uncertain = 0,
    bills = 0;
  for await (const sale of cursor) {
    const id = String(sale.person);
    if (reconciling(sale)) {
      uncertain++;
      unverified.add(id);
      continue;
    }
    const invoice = sale.invoice[0];
    if (sale.linked && !linkedInvoiceMatches(invoice, sale._id, sale.person)) {
      uncertain++;
      unverified.add(id);
      continue;
    }
    const policy = accountPolicy(sale, home);
    if (!policy) {
      uncertain++;
      unverified.add(id);
      continue;
    }
    const { currency, setting } = policy;
    let due;
    try {
      due = balance(sale, setting);
    } catch {
      due = null;
    }
    if (due === null) {
      uncertain++;
      unverified.add(id);
      continue;
    }
    if (!due) continue;
    const dueDate = invoice?.due_date ?? sale.due_date;
    if (threshold) {
      const ageDays = daysPastDue(dueDate, now);
      if (ageDays === null || ageDays < threshold.min || ageDays > (threshold.max ?? Infinity))
        continue;
    }
    const age = bucket(dueDate, now);
    if (overdueOnly && !isOverdueBand(age)) continue;
    if (snapshot)
      snapshot.update(
        JSON.stringify([
          id,
          sale.customer.name,
          String(sale._id),
          currency,
          setting.currencyDigits,
          due,
          dueDate,
        ])
      );
    ids.add(id);
    const key = JSON.stringify([currency, setting.currencyDigits]);
    if (!groups.has(key))
      groups.set(key, {
        currency,
        setting,
        accounts: new Map(),
        bands: bands.map(() => ({ sum: 0, count: 0 })),
      });
    const group = groups.get(key);
    if (!group.accounts.has(id))
      group.accounts.set(id, {
        id,
        name: sale.customer.name,
        charges: [],
        total: 0,
        overdue: 0,
        count: 0,
      });
    const account = group.accounts.get(id);
    if (drafts) {
      if (perBill && bills >= 500)
        return prompt('More than 500 overdue bills. Ask for one reminder per customer.');
      const reference = invoice?.invoice_id || sale.sales_id;
      account.charges.push({
        id: String(sale._id),
        due,
        reference: typeof reference === 'string' ? reference : '',
      });
    }
    if (
      !Number.isSafeInteger(account.total + due) ||
      !Number.isSafeInteger(group.bands[age].sum + due)
    )
      return prompt(
        'The outstanding balance exceeds the report precision limit. Review the original invoices.'
      );
    account.total += due;
    account.count++;
    if (isOverdueBand(age)) account.overdue += due;
    group.bands[age].sum += due;
    group.bands[age].count++;
    bills++;
    if (ids.size > 500)
      return prompt(
        'More than 500 customers have open balances. Review the full report in Invoices.'
      );
  }
  if (overdueOnly) {
    if (rangeKey(threshold)) scope.overdue_range = rangeKey(threshold);
    const current = snapshot?.digest('hex');
    if (!drafts) scope.overdue_snapshot = current;
    if (request?.follow && current !== oldScope.overdue_snapshot)
      return prompt(
        'The overdue list changed. Check the latest balances before preparing reminders. Nothing was sent.'
      );
  }
  if (ageSummary) return { scope, customer_ids: [...ids], groups, uncertain };
  const labels = !threshold && !drafts && debtLabels(question, intent, preference);
  const ageing = intent === 'receivable_ageing',
    rows = [],
    customerIds = [],
    draftChecks = [],
    totals = [];
  for (const group of [...groups.values()].sort((a, b) => a.currency.localeCompare(b.currency))) {
    const value = (n) => money.fromMinor(n, group.setting).toFixed(group.setting.currencyDigits);
    if ((threshold && !drafts) || labels) {
      const sum = group.bands.reduce((total, band) => total + BigInt(band.sum), 0n);
      if (sum > BigInt(Number.MAX_SAFE_INTEGER))
        return prompt(
          'The outstanding balance exceeds the report precision limit. Review the original invoices.'
        );
      totals.push(group.currency + ' ' + value(Number(sum)));
    }
    if (ageing)
      group.bands.forEach(({ count, sum }, i) =>
        rows.push([bands[i], group.currency, count, value(sum)])
      );
    else
      for (const a of [...group.accounts.values()].sort(
        (a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
      )) {
        if (drafts) {
          if (unverified.has(a.id)) continue;
          const charges = a.charges.sort((x, y) => x.id.localeCompare(y.id));
          for (const charge of perBill ? charges : [{ due: a.overdue }]) {
            const amount = group.currency + ' ' + value(charge.due);
            const bill = charge.reference ? ' on bill ' + charge.reference : '';
            rows.push([
              a.name,
              amount,
              'Hello ' +
                a.name +
                ', our records show ' +
                amount +
                (scope.overdue_range
                  ? (bill || ' for bills') + ' ' + scope.overdue_range + ' past due'
                  : ' past due' + bill) +
                '. Please arrange payment or let us know if you have already paid. Thank you.',
            ]);
            customerIds.push(a.id);
            draftChecks.push(
              require('node:crypto')
                .createHash('sha256')
                .update(
                  JSON.stringify([
                    licenseId,
                    branchId,
                    a.id,
                    perBill,
                    ...(scope.overdue_range ? [scope.overdue_range] : []),
                    perBill ? charge : charges,
                    rows.at(-1),
                  ])
                )
                .digest('hex')
            );
          }
        } else {
          customerIds.push(a.id);
          if (overdueOnly) rows.push([a.name, group.currency, a.count, value(a.overdue)]);
          else rows.push([a.name, group.currency, a.count, value(a.total), value(a.overdue)]);
        }
      }
  }
  if (!ageing) {
    // Keep the operator's account reference out of the message greeting.
    const names = new Map();
    for (const group of groups.values())
      for (const a of group.accounts.values()) names.set(a.id, a.name);
    const labels = require('./ai-assist-supplier-labels')(names);
    rows.forEach((row, i) => {
      row[0] = labels.get(customerIds[i]);
    });
  }
  if (rows.length > 500)
    return prompt('This report exceeds the chat limit. Review balances in Invoices.');
  const answer = labels
    ? labels[intent] + ' · ' + (totals.length ? totals.join(' · ') : labels.empty)
    : threshold && !drafts
      ? (bills ? 'Customer balances ' : 'No verified customer balances ') +
        threshold.label +
        '.' +
        (totals.length ? '\n' + totals.join(' · ') : '')
      : drafts
        ? rows.length
          ? 'Review ' +
            rows.length +
            ' payment reminder draft' +
            (rows.length === 1 ? '' : 's') +
            (threshold ? ' for bills ' + threshold.label : '') +
            '. Nothing was sent.'
          : 'No verified overdue balances are eligible for reminders. Nothing was sent.'
        : overdueOnly
          ? bills
            ? 'Past-due balances by customer and currency.'
            : 'No verified overdue balances for visible customers.'
          : bills
            ? 'Open balances for ' +
              ids.size +
              (ids.size === 1 ? ' customer' : ' customers') +
              ' across ' +
              bills +
              (bills === 1 ? ' bill.' : ' bills.')
            : 'No verified outstanding balances for visible customers.';
  const note =
    (drafts
      ? 'Confirm the recipient and current balance before sharing. Drafts include only amounts past due.'
      : 'Age is measured from the due date in outlet calendar days. Missing dates are excluded from overdue totals.') +
    (uncertain
      ? ' Review ' +
        uncertain +
        ' inconsistent record' +
        (uncertain === 1 ? '' : 's') +
        ' in Invoices. ' +
        (drafts ? 'Affected customers are excluded.' : 'Inconsistent records are excluded.')
      : '');
  return {
    answer,
    summary: answer,
    metrics: [],
    scope,
    customer_ids: [...ids],
    link: '#/invoices',
    presentation: {
      version: 1,
      title: drafts
        ? 'Payment reminder drafts'
        : overdueOnly
          ? threshold
            ? 'Balances ' + threshold.label
            : 'Overdue customers'
          : ageing
            ? 'Accounts receivable ageing'
            : 'Customer balances',
      layout: 'visitHistory',
      paginate: true,
      ...(!ageing ? { customerIds } : {}),
      ...(drafts ? { draftColumn: 2, draftChecks, perBill } : {}),
      columns: drafts
        ? ['Customer', 'Past due', 'Draft']
        : overdueOnly
          ? ['Customer', 'Currency', 'Overdue bills', 'Past due']
          : ageing
            ? ['Age', 'Currency', 'Bills', 'Outstanding']
            : ['Customer', 'Currency', 'Bills', 'Outstanding', 'Overdue'],
      rows,
      note,
      stats: drafts
        ? [
            ['Drafts', rows.length],
            ['Sent', 0],
          ]
        : [
            [overdueOnly ? 'Overdue bills' : 'Open bills', bills],
            ['Customers', ids.size],
          ],
    },
  };
}

// Rebuild the draft from today's authorised open balances. A different bill
// with the same total must not silently replace the reviewed one.
async function verifyDraft(req, res) {
  const { report_branch, signature, perBill, overdue_range } = req.body;
  const platform = require('./ask-posnic-platform.service');
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !canRead(req) ||
    !platform.capabilityAllowed(await platform.getPreferences(req), 'insights', req.user)
  )
    throw Object.assign(
      new Error('Reopen the report with receivables access at the original outlet.'),
      { statusCode: 403 }
    );
  if (
    (overdue_range !== undefined && !storedRange(overdue_range)) ||
    typeof signature !== 'string' ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    typeof perBill !== 'boolean'
  )
    throw Object.assign(new Error('Request a new reminder review.'), { statusCode: 400 });
  const model = await require('../controllers/dashboard.controller').ensureContext(req);
  const { presentation: view } = await read(req, model, 'payment_reminders', '', {
    billMode: perBill,
    ageFilter: storedRange(overdue_range),
  });
  const i = view?.draftChecks?.indexOf(signature) ?? -1;
  if (i < 0)
    throw Object.assign(
      new Error('The reminder has changed. Refresh overdue balances before copying.'),
      { statusCode: 409 }
    );
  return res.json({
    type: 'success',
    data: { signature, customerId: view.customerIds[i], row: view.rows[i] },
  });
}
module.exports = {
  canReadSummary,
  invoiceSummary,
  outstandingRows,
  isPostedInvoice,
  linkedInvoiceMatches,
  accountPolicy,
  exactMinor,
  reconciling,
  bands,
  isOverdueBand,
  intentFrom,
  debtGuide,
  ageReply,
  reminderRequest,
  overdueThreshold,
  canRead,
  read,
  balance,
  bucket,
  verifyDraft,
};
