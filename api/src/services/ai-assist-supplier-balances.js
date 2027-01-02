'use strict';
const approvalDeadline = require('./ai-assist-approval-deadline');

const { paymentScope } = require('./purchase-visibility');
const crypto = require('node:crypto');
const moment = require('moment-timezone');
const Base = require('../models/base.model');
const money = require('../utils/currency');
const { branchTimezone } = require('../utils/date-preference');
const platform = require('./ask-posnic-platform.service');
const { canRead } = require('./ai-assist-supplier-prices');

const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const { currentSecret } = require('../db/tenant-context');
const audience = 'posnic-assist-supplier-payment';
const secret = () =>
  currentSecret('SESSION_SECRET', process.env.ASK_POSNIC_ACTION_SECRET || undefined);
const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};

const columns = [
  'Purchase',
  'Supplier',
  'Currency',
  'Invoice',
  'Paid',
  'Credit used',
  'Due',
  'Due date',
];

// Require a plural, unqualified supplier group. A named vendor or a
// date restriction must never silently expand into the whole outlet.
function groupBalance(text) {
  const group = / (?:all )?(?:(?:our|my|the) )?(?:vendors|suppliers)$/.exec(text);
  if (!group) return false;
  const request = text.slice(0, group.index);
  return (
    /^(?:how much|what) (?:do )?(?:we|i) (?:still )?owe(?: to)?$/.test(request) ||
    /^(?:unpaid|pending|outstanding|open) (?:balances?|amounts?|dues?|payments?) to$/.test(
      request
    ) ||
    /^(?:(?:unpaid|pending|outstanding|open) )?(?:balances?|amounts?|dues?|payments?) (?:(?:we|i) (?:still )?owe(?: to)?|(?:due|owed|payable) to)$/.test(
      request
    )
  );
}

function tamilGroupBalance(text) {
  return /^(?:(?:அனைத்து|எல்லா) )?(?:வெண்டர்களுக்கு|சப்ளையர்களுக்கு|வழங்குநர்களுக்கு) (?:(?:நாங்கள்|நாம்|நான்) )?(?:(?:செலுத்த|கொடுக்க) வேண்டிய (?:தொகை )?(?:என்ன|எவ்வளவு)|எவ்வளவு (?:பாக்கி(?: இருக்கிறது)?|செலுத்த வேண்டும்|கொடுக்க வேண்டும்)|பாக்கி எவ்வளவு)$/.test(
    text
  );
}

function hindiGroupBalance(text) {
  return /^(?:क्या आप |कृपया )?सभी (?:वेंडर|विक्रेता|सप्लायर)(?:ों)? को (?:(?:दिए गए )?बकाया (?:बैलेंस|राशि) (?:दिखा सकते हैं|दिखाएँ|दिखाएं)|कितना (?:पैसा )?देना है)।?$/u.test(
    text
  );
}

function spokenGroupBalance(text) {
  // Keep the supplier group across a spoken restart only if both clauses
  // are complete and neither has a name, payment instruction or date.
  return /^(?:(?:uh|um)[, ]+)?(?:let me check |show me )?which (?:vendors|suppliers)[. ,…]+(?:actually|sorry)[, ]+(?:i need |show me )?(?:the )?outstanding balances? (?:we|i) owe(?:,? (?:yes )?please)?$/.test(
    text
  );
}

function matches(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .trimEnd()
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please )?(?:(?:can|could|would) you (?:please )?)?(?:(?:list|show|tell|give|find|display)(?: me)? |what are |which )?(?:(?:the|our|my|all) )*/,
      ''
    );
  if (
    groupBalance(text) ||
    tamilGroupBalance(text) ||
    hindiGroupBalance(text) ||
    spokenGroupBalance(text)
  )
    return true;
  return /^(?:(?:pending|unpaid|outstanding|open) (?:supplier|vendor|purchase) (?:payments?|balances?|bills?|invoices?)|(?:supplier|vendor) (?:payments?|balances?|bills?|invoices?) (?:are )?(?:still )?(?:pending|outstanding|unpaid|due)|(?:supplier|vendor) (?:dues|payables|balances)|accounts payable)$/.test(
    text
  );
}

function balanceTarget(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trimEnd();
  if (matches(text)) return;
  if (
    /^(?:all (?:vendors|suppliers)|(?:அனைத்து|எல்லா) (?:சப்ளையர்கள்|வெண்டர்கள்|வழங்குநர்கள்))$/i.test(
      text
    )
  )
    return { follow: true, all: true };
  const owe = /^(?:please )?(?:how much|what) do (?:i|we) (?:still )?owe (?:to )?(.+)$/i.exec(text);
  const specific =
    /^(?:how much|what) is (?:still )?outstanding (?:with|to) (.+)$/i.exec(text) ||
    /^(?:show (?:me )?)?(?:pending |unpaid |outstanding )?(?:supplier|vendor) (?:balance|dues|payments) for (.+)$/i.exec(
      text
    );
  const follow =
    /^(?:just |only |what about |how about )(.+)$/i.exec(text) ||
    /^(.+) (?:only|மட்டும்|க்கு எவ்வளவு பாக்கி)$/i.exec(text);
  const label = (owe || specific || follow)?.[1];
  if (!label) return;
  const name = label
    .replace(/^(?:(?:the|our|my) )?(?:supplier|vendor) /i, '')
    .replace(/ (?:now|after (?:the |that |this )?return)$/i, '');
  if (
    !name ||
    name.length > 120 ||
    /^(?:customers?|vendors?|suppliers?|staff|employees?|tax|invoices?|rent|today|yesterday|this month|last month)$/i.test(
      name
    )
  )
    return;
  if (owe && /^(?:them|this supplier|that supplier|this vendor|that vendor)$/i.test(name))
    return { relative: true };
  if (
    follow &&
    /\b(?:today|yesterday|tomorrow|week|month|year|sales?|stock|tax|payments?|invoices?|returns?|overdue|purchases?|customers?|branches|outlets?|profit|cash|first|second|third|last)\b/i.test(
      name
    )
  )
    return;
  return { name, follow: !!follow && !owe && !specific };
}

// A generic request opens a choice of unpaid purchases. An incoming payment,
// named supplier, amount or invoice must never be dropped to fit this route.
function paymentEntry(text) {
  return /^(?:please )?(?:record|log|add|enter|save) (?:a |the )?(?:(?:supplier|vendor|purchase) payment|payment (?:for|to) (?:a |the |my |our )?(?:supplier|vendor))$/i.test(
    text
  );
}

function creditPurchases(question) {
  return /^(?:(?:can|could|would) you )?(?:(?:list|find|show|identify)(?: me)? (?:all |the )?)?(?:(?:supplier )?purchases (?:made |bought )?on (?:credit|account)|(?:credit|on[ -]account) purchases)(?: (?:during |for )?(?:today|yesterday|(?:this|last) (?:week|month|year)))?[?.!]*$/i.test(
    question.trim().replace(/\s+/g, ' ')
  );
}

// A credit clarification is local to the immediately preceding turn and outlet.
// Save a calendar key, never a client-supplied date range or report filter.
async function creditChoice(req, question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[.?!]+$/, '')
    .replace(/\s+/g, ' ');
  const calendar = require('./ask-posnic.service');
  if (
    /^(?:list|identify|show|find)(?: me)? (?:all |the )?transactions paid (?:with|on) credit(?: (?:during |for )?(?:today|yesterday|(?:this|last) (?:week|month|year)))?$/.test(
      text
    )
  )
    return { kind: 'menu', period: calendar.periodFrom(text) };
  if (!req.body.conversation_id) return;
  const choice =
    /^(?:(?:show|list)(?: me)? )?(?:the )?(?:(supplier purchases(?: on (?:account|credit))?|on account|first(?: one)?|1)|(customer credit sales|sales on credit|second(?: one)?|2)|(credit[ -]card(?: payments?| sales)?|third(?: one)?|3))(?: (?:for )?(today|yesterday|(?:this|last) (?:week|month|year)))?$/.exec(
      text
    );
  const periodOnly = /^(?:what about )?(today|yesterday|(?:this|last) (?:week|month|year))$/.test(
    text
  );
  if (!choice && !periodOnly) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const saved = last?.credit_choice;
  if (
    !saved ||
    saved.branch !== String(req.tenantContext.branchId) ||
    !/^(?:today|yesterday|(?:last_)?(?:week|month|year))$/.test(saved.period)
  )
    return;
  if (choice && saved.kind === 'menu')
    return {
      kind: choice[1] ? 'supplier' : choice[2] ? 'customer' : 'card',
      period: choice[4] ? calendar.periodFrom(choice[4]) : saved.period,
    };
  if (periodOnly && ['supplier', 'customer', 'card'].includes(saved.kind))
    return { kind: saved.kind, period: calendar.periodFrom(text) };
}

function guidance(question, community, user, features) {
  if (community && creditPurchases(question))
    return require('./assist-directory').pageDirections(
      question,
      user,
      features,
      'on account purchases'
    );
  const text = question
    .trim()
    .replace(/[.!?]$/, '')
    .replace(/\s+/g, ' ');
  const steps = /^(?:how (?:do i|can i|to)|where (?:do i|can i)) (.+)$/i.exec(text);
  if ((community && paymentEntry(text)) || (steps && paymentEntry(steps[1])))
    return require('./assist-directory').pageDirections(
      question,
      user,
      features,
      'supplier payment entry'
    );
  const how =
    /^(?:how (?:do i|can i|to)|where (?:do i|can i)) (?:check|see|find|view) (?:(?:a|the|my|our) )?(?:supplier|vendor) (?:balances?|dues|payments)[?.!]*$/i.test(
      question.trim()
    );
  if (how) return balanceSteps(false);
}

function balanceSteps(tamil, name) {
  if (tamil)
    return (
      (name
        ? 'Purchases பகுதியில் “' + name + '” கொள்முதலைத் திறக்கவும்.'
        : 'Purchases பகுதியில் கொள்முதலைத் திறந்து Supplier invoices and payments என்பதைத் தேர்ந்தெடுக்கவும்.') +
      '\nமொத்த பாக்கிக்கு Supplier balance, ஒவ்வொரு பில்லுக்கும் Outstanding பார்க்கவும்.'
    );
  return (
    (name
      ? 'In Purchases, open an order for “' + name + '”.'
      : 'In Purchases, open the order and expand Supplier invoices and payments.') +
    '\nCheck Supplier balance for the total and Outstanding for each bill.'
  );
}

// Community can explain how to inspect a supplier without reading any bills.
async function manualBalance(req, question) {
  const target = balanceTarget(question);
  if (target?.follow) {
    if (!req.body.conversation_id) return;
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    if (prior?.manual_supplier_branch !== String(req.tenantContext.branchId)) return;
  } else if (!target && !matches(question)) return;
  const name = target?.name;
  if (name && !/^[\p{L}\p{M}\d .&’'_-]+$/u.test(name)) return;
  if (!name && /\p{Script=Devanagari}/u.test(question))
    return 'Purchases में ऑर्डर खोलें और Supplier invoices and payments चुनें।\nकुल बकाया के लिए Supplier balance और हर बिल के लिए Outstanding देखें।';
  return balanceSteps(/\p{Script=Tamil}/u.test(question), name);
}

async function chatTarget(req, question) {
  const target = balanceTarget(question);
  if (!target || (!target.relative && !target.follow)) return target;
  const previous =
    req.body.conversation_id &&
    (await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true }));
  const branch = String(req.tenantContext.branchId);
  if (previous?.intent === 'supplier_balances' && previous.scope?.branch_id === branch) {
    if (target.follow) return target;
    if (previous.scope.supplier)
      return { name: previous.scope.supplier, priorKey: previous.scope.supplier_key };
  }
  if (target.follow) return;
  const source = previous?.supplier_balance_source;
  if (previous?.intent === 'purchase_return_review' && source?.branch === branch && source.name)
    return { name: source.name, priorKey: source.key, receipt: source.receipt };
  return { clarify: true };
}

// Match a stored supplier label exactly. Never blend two supplier accounts
// with the same label or silently pick the first record.
async function identify(db, scope, target) {
  if (!target.name) return;
  const cursor = db
    .collection('receivings')
    .find(
      { ...scope, supplier_name: target.name },
      { projection: { supplier_id: 1, supplier_name: 1 } }
    )
    .collation({ locale: 'en', strength: 2 })
    .maxTimeMS(15000);
  let selected,
    found = !target.receipt;
  for await (const doc of cursor) {
    const key = String(doc.supplier_id || '');
    if (selected && (!key || selected.key !== key)) return { ambiguous: true };
    if (target.receipt === String(doc._id)) found = true;
    selected = { key, name: doc.supplier_name, receipt: String(doc._id) };
  }
  if (found && selected && (target.priorKey === undefined || selected.key === target.priorKey))
    return selected;
}

function paymentRequest(question, allowPosition = false) {
  const text = question
    .trim()
    .replace(/[.!?]$/, '')
    .replace(/\s+/g, ' ');
  if (paymentEntry(text)) return {};
  // Anchor the target to an explicit purchase. An invoice by itself can
  // equally refer to a customer collection. Never interpret "pay" as "paid".
  const reference = /,? (?:ref(?:erence)?|transaction id)(?:[:#] ?| )([\w/-]{1,120})$/i.exec(text);
  const body = reference ? text.slice(0, reference.index) : text;
  const invoice =
    /^(?:purchase(?: invoice| bill)?|receiving|(?:supplier|vendor) (?:invoice|bill)) #?([\w/-]{1,80})$/i;
  const record =
    /^(?:please )?(?:record|log|add|enter|save) (?:a )?(?:(?:supplier|vendor|purchase) )?payment(?: (?:of )?(.+))?$/i;
  const paid = /^(?:(?:i|we) )?(?:already )?paid (.+)$/i;
  const parts = /^(.*?) (?:for|on|against|towards?) (.+)$/i.exec(body);
  const relative =
    allowPosition &&
    parts &&
    /^(?:it|(?:this|that) (?:one|bill|purchase|invoice)|(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d{1,2}(?:st|nd|rd|th)) (?:one|bill|purchase|invoice))$/i.exec(
      parts[2]
    );
  let bill, input;
  if (parts && (relative || invoice.test(parts[2]))) {
    const command = record.exec(parts[1]) || paid.exec(parts[1]);
    if (!command) return;
    bill = parts[2];
    input = command[1];
  } else {
    // A colon or a comma followed by a space separates the invoice
    // from the payment. Commas within the amount belong to the number.
    const first = /^(?:for )?([^,:]+)(?:: ?|, )(.+)$/i.exec(body);
    if (!first) return;
    const log =
      /^(?:please )?(?:record|log|add|enter|save) (?:a )?(?:(?:supplier|vendor|purchase) )?payment (?:for|on|against) (.+)$/i.exec(
        first[1]
      );
    bill = log ? log[1] : first[1];
    input = log ? first[2] : paid.exec(first[2])?.[1];
    if (!input) return;
  }
  const target = invoice.exec(bill);
  if (!target && !relative) return;
  const result = reference ? { reference: reference[1] } : {};
  if (relative) {
    const word = relative[1]?.toLowerCase();
    result.position = !word
      ? null
      : /^\d/.test(word)
        ? parseInt(word, 10)
        : 'first second third fourth fifth sixth seventh eighth ninth tenth'
            .split(' ')
            .indexOf(word) + 1;
  } else result.invoice = target[1];
  if (!input) return result;
  const amount = /^(?:(₹|rs\.?|[a-z]{3}) *)?([\d,]{1,19}(?:\.\d{1,4})?)(?: ([a-z]{3}))?$/i.exec(
    input
  );
  if (!amount || (amount[1] && amount[3])) return;
  const code = amount[1] || amount[3];
  if (code) result.currency = /^(?:₹|rs\.?)$/i.test(code) ? 'INR' : code.toUpperCase();
  const whole = amount[2].split('.')[0];
  if (
    whole.includes(',') &&
    !/^\d{1,3}(?:,\d{3})+$/.test(whole) &&
    !(result.currency === 'INR' && /^\d{1,2}(?:,\d{2})+,\d{3}$/.test(whole))
  )
    return;
  result.amount = amount[2].replace(/,/g, '');
  if (result.amount.split('.')[0].length > 13) return;
  return result;
}

// An absent settlement is unknown. A payment method by itself never proves payment.
function reconcile(doc, currency) {
  if (doc.stock_movement_pending) return null;
  const minor = (value) => {
    if (value == null) return null;
    if (
      !['string', 'number'].includes(typeof value) ||
      !/^\d+(?:\.\d+)?$/.test(String(value).trim())
    )
      throw new Error('Invalid amount');
    const amount = money.toMinor(value, currency);
    if (money.fromMinor(amount, currency) !== Number(value)) throw new Error('Invalid precision');
    return amount;
  };
  if (
    doc.invoice_total_mismatch ||
    (doc.payment_history != null && !Array.isArray(doc.payment_history)) ||
    [doc.currencyCode, doc.currency_code].some(
      (code) => code != null && code !== '' && code !== currency.currencyCode
    ) ||
    [doc.currencyDigits, doc.currency_digits].some(
      (n) => n != null && n !== currency.currencyDigits
    )
  )
    return null;
  const status = String(doc.payment_status || '').toLowerCase();
  const returns = doc.items_return || [];
  const total = minor(doc.total_amount ?? doc.total);
  const charges = minor(doc.additional_charges_total) ?? 0;
  const lines = minor(doc.items_total);
  const original = total ?? (lines !== null && !returns.length ? lines + charges : null);
  if (
    !Number.isSafeInteger(original) ||
    (!returns.length && lines !== null && original !== lines + charges)
  )
    return null;
  let credit = 0;
  for (const event of returns) {
    const used = minor(event?.returnArray?.applied_to_balance);
    if (used === null) return null;
    credit += used;
  }
  if (doc.receiving_status === 'PartialReturn' && !returns.length) return null;
  const balance = minor(doc.balance),
    due = minor(doc.due_amount);
  if (balance !== null && due !== null && balance !== due) return null;
  const recorded = balance ?? due;
  const paid =
    minor(doc.paid_amount) ??
    (recorded !== null
      ? original - credit - recorded
      : status === 'paid'
        ? original
        : status === 'pending'
          ? 0
          : null);
  if (!Number.isSafeInteger(paid) || paid < 0 || credit > original || paid > original - credit)
    return null;
  const remaining = original - credit - paid;
  if ((recorded !== null && remaining !== recorded) || (status === 'paid' && remaining !== 0))
    return null;
  if (doc.payment_history?.length && minor(doc.payment_history.at(-1).paid) !== paid) return null;
  return { original, paid, credit, remaining };
}

// Recheck record visibility, not the old amount. Settling an invoice later
// does not invalidate a snapshot the operator still has permission to see.
async function savedAccess(req, prefs, chats) {
  const reports = new Map(),
    ids = new Set(),
    legacy = [];
  if (!req.assistAccess.cloud || !canRead(req, prefs)) return () => false;
  for (const chat of chats)
    for (const { role, payload } of chat.messages || []) {
      if (
        role !== 'assistant' ||
        !['supplier_balances', 'purchase_totals'].includes(payload?.intent) ||
        payload.scope?.branch_id !== String(req.tenantContext.branchId)
      )
        continue;
      if (payload.presentations !== undefined && !Array.isArray(payload.presentations)) continue;
      const views = [payload.presentation, ...(payload.presentations || [])].filter(Boolean);
      if (
        views.some(
          (view) =>
            !Array.isArray(view.rows) ||
            !Array.isArray(view.orderIds) ||
            view.rows.length !== view.orderIds.length
        )
      )
        continue;
      // Older truncated lists and messages without a table do not identify
      // all contributing purchases. Only accept an unchanged source report.
      if (
        payload.balance_refs === null ||
        (payload.balance_refs === undefined &&
          (!views.length || views.some((view) => view.rows.length >= 50)))
      ) {
        if (payload.scope.signature) legacy.push(payload);
        continue;
      }
      if (payload.balance_refs !== undefined && !Array.isArray(payload.balance_refs)) continue;
      const refs = new Set([
        ...views.flatMap((view) => view.orderIds),
        ...(payload.balance_refs || []),
      ]);
      if (payload.scope.selected) refs.add(payload.scope.selected);
      if ([...refs].some((id) => typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))) continue;
      reports.set(payload, refs);
      for (const id of refs) ids.add(id);
    }
  if (legacy.length) {
    const { signature } = await read(req, prefs);
    for (const payload of legacy)
      if (payload.scope.signature === signature) reports.set(payload, new Set());
  }
  const visible = new Set();
  if (ids.size) {
    const cursor = req.db
      .collection('receivings')
      .find(
        {
          ...(await paymentScope(req.tenantContext)),
          _id: { $in: Array.from(ids, (id) => new ObjectId(id)) },
        },
        { projection: { _id: 1 } }
      )
      .maxTimeMS(15000);
    for await (const doc of cursor) visible.add(String(doc._id));
  }
  return (payload) =>
    reports.has(payload) && [...reports.get(payload)].every((id) => visible.has(id));
}

async function read(req, prefs, ageSummary = false, target) {
  if (!canRead(req, prefs))
    throw Object.assign(new Error('Receiving and financial access are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const db = await Base.getDb();
  const branch = await db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const timezone = branchTimezone(branch);
  const scope = await paymentScope(req.tenantContext);
  const supplier = target && (await identify(db, scope, target));
  if (target && !supplier?.name) return { unresolved: true, ambiguous: supplier?.ambiguous };
  const cursor = db
    .collection('receivings')
    .find(scope, {
      projection: {
        ...Object.fromEntries(reviewFields.map((key) => [key, 1])),
        total: 1,
        payment_due_date: 1,
      },
    })
    .sort({ payment_due_date: 1, _id: 1 })
    .maxTimeMS(15000);
  const ageing = [];
  const rows = [],
    ids = [],
    eligible = [],
    fingerprints = [],
    unknown = [],
    reviewIds = [],
    totals = new Map(),
    numbers = new Map();
  for await (const doc of cursor) {
    const policy = money.snapshot(doc);
    const label = policy.currencyCode || policy.currencySymbol || 'Unspecified';
    const group = JSON.stringify([label, policy.currencyDigits]);
    const id = String(doc._id);
    const info = [String(doc.receiving_id || id), String(doc.supplier_name || 'Unassigned'), label];
    const number = info[0].toLowerCase();
    numbers.set(number, (numbers.get(number) || 0) + 1);
    if (
      supplier &&
      (supplier.key ? String(doc.supplier_id) !== supplier.key : id !== supplier.receipt)
    )
      continue;
    let value;
    try {
      value = reconcile(doc, policy);
    } catch {
      value = null;
    }
    if (!value) {
      unknown.push([
        ...info,
        doc.stock_movement_pending
          ? 'Unfinished stock movement'
          : doc.invoice_total_mismatch
            ? 'Invoice mismatch'
            : 'Check payment or credit',
      ]);
      reviewIds.push(id);
      continue;
    }
    if (!value.remaining) continue;
    if (ageSummary) {
      ageing.push({ label, policy, amount: value.remaining, due: doc.payment_due_date });
      continue;
    }
    const sum = (totals.get(group)?.amount || 0) + value.remaining;
    if (!Number.isSafeInteger(sum))
      throw Object.assign(new Error('Balance exceeds supported precision.'), { statusCode: 422 });
    totals.set(group, { label, amount: sum, policy });
    const format = (n) => money.fromMinor(n, policy).toFixed(policy.currencyDigits);
    const due = doc.payment_due_date
      ? moment.tz(doc.payment_due_date, moment.ISO_8601, true, timezone)
      : null;
    rows.push([
      ...info,
      format(value.original),
      format(value.paid),
      format(value.credit),
      format(value.remaining),
      due?.isValid() ? due.format('YYYY-MM-DD') : 'Unscheduled',
    ]);
    ids.push(id);
    eligible.push(canSettle(doc, policy));
    fingerprints.push(fingerprint(doc));
  }
  if (ageSummary)
    return { ageing, timezone, uncertain: unknown.length, outlet: branch.branch_name };
  // Include settled invoices in the uniqueness check, even though they
  // do not appear in the list of outstanding balances.
  const unique = rows.map((row) => numbers.get(row[0].toLowerCase()) === 1);
  for (let i = 0; i < rows.length; i++) {
    if (!unique[i]) eligible[i] = false;
  }
  const stats = Array.from(totals.values(), ({ label, amount, policy }) => [
    'Due · ' + label,
    money.fromMinor(amount, policy).toFixed(policy.currencyDigits),
  ]);
  const signature = crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        rows,
        ids,
        unknown,
        reviewIds,
        fingerprints,
        eligible,
        ...(supplier ? [supplier.key, supplier.name] : []),
      ])
    )
    .digest('hex');
  return {
    supplier,
    rows,
    ids,
    unknown,
    reviewIds,
    stats,
    signature,
    timezone,
    eligible,
    fingerprints,
    unique,
  };
}

async function chatPayment(req, question) {
  const payment = paymentRequest(question, Boolean(req.body.conversation_id));
  if (!payment || !Object.hasOwn(payment, 'position')) return payment;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    prior?.intent !== 'supplier_balances' ||
    prior.scope?.on_account ||
    prior.scope?.branch_id !== platform.scope(req).branch_id
  )
    return;
  // A second table contains unverified purchases. A bare ordinal cannot
  // tell us which table the operator is reading.
  const displayed = prior.presentations?.length > 1 ? undefined : prior.presentation?.orderIds;
  const position = payment.position ?? (displayed?.length === 1 ? 1 : 0);
  return {
    ...payment,
    priorSignature: prior.scope.signature,
    ...(prior.scope.supplier && {
      target: { name: prior.scope.supplier, priorKey: prior.scope.supplier_key },
    }),
    selectedId: Array.isArray(displayed) && position > 0 ? displayed[position - 1] : undefined,
  };
}

// Original receipt terms survive settlement. A remaining balance alone
// cannot tell us whether a supplier extended credit at purchase time.
async function onAccount(req, question, prefs, choice) {
  if (!canRead(req, prefs)) fail('Receiving and financial access are required.', 403);
  const { licenseId, branchId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch) fail('Choose an available outlet.', 403);
  const timezone = branchTimezone(branch);
  const calendar = require('./ask-posnic.service');
  const period = choice?.period || calendar.periodFrom(question);
  const { start_date, end_date } = calendar.dateRange(period, timezone);
  const docs = await req.db
    .collection('receivings')
    .find(
      {
        ...(await paymentScope(req.tenantContext)),
        payment_mode: /^on account$/i,
        date: { $gte: new Date(start_date), $lte: new Date(end_date) },
      },
      { projection: { date: 1, receiving_id: 1, supplier_name: 1 } }
    )
    .sort({ date: -1, _id: -1 })
    .limit(51)
    .maxTimeMS(15000)
    .toArray();
  const shown = docs.slice(0, 50);
  const label = (d) => moment(d).tz(timezone).format('YYYY-MM-DD');
  const dates =
    label(start_date) === label(end_date)
      ? 'on ' + label(start_date)
      : 'from ' + label(start_date) + ' through ' + label(end_date);
  const answer =
    (docs.length > 50
      ? 'Latest 50 purchases'
      : docs.length + (docs.length === 1 ? ' purchase' : ' purchases')) +
    ' on account ' +
    dates +
    '.';
  const data = {
    intent: 'supplier_balances',
    mode: 'direct',
    answer,
    summary: answer,
    period,
    credit_choice: { kind: 'supplier', branch: String(branchId), period },
    scope: { branch_id: String(branchId), timezone, on_account: true },
    presentation: {
      version: 1,
      title: 'Purchases on account',
      layout: 'priceComparison',
      paginate: true,
      columns: ['Purchase', 'Supplier', 'Date'],
      rows: shown.map((r) => [
        String(r.receiving_id || r._id),
        String(r.supplier_name || 'Unassigned'),
        label(r.date),
      ]),
      orderIds: shown.map((r) => String(r._id)),
      note: 'Includes purchases marked On account even if later paid. Open a purchase to review payments.',
    },
  };
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', { ...data, balance_refs: [] });
  return data;
}

async function fromChat(req, question, prefs, payment, target = payment?.target) {
  if (payment) await authorize(req);
  const report = await read(req, prefs, false, target?.all ? undefined : target);
  if (report.unresolved) {
    const answer = report.ambiguous
      ? 'More than one supplier record uses that name. Check the purchase in Purchases.'
      : target.clarify
        ? 'Which supplier do you mean?'
        : 'I couldn’t verify that supplier at this outlet. Check the name in Purchases.';
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = { intent: 'clarification', answer, conversation_id };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  const { rows, ids, unknown, reviewIds, stats, signature, timezone, eligible, unique, supplier } =
    report;
  const totals = stats.map(([label, value]) => label.slice('Due · '.length) + ' ' + value);
  const summary =
    !supplier && /\p{Script=Devanagari}/u.test(question)
      ? (totals.length ? 'कुल बकाया ' + totals.join(' · ') : 'कोई बकाया राशि सत्यापित नहीं हुई।') +
        (unknown.length
          ? '\nजाँच के लिए अलग रखे गए बिल: ' + unknown.length + '। ये कुल में शामिल नहीं हैं।'
          : '')
      : /\p{Script=Tamil}/u.test(question)
        ? (supplier ? supplier.name + ' · ' : '') +
          (totals.length
            ? 'செலுத்த வேண்டிய தொகை: ' + totals.join(' · ')
            : 'உறுதிப்படுத்தப்பட்ட பாக்கி எதுவும் இல்லை.') +
          (unknown.length
            ? '\nசரிபார்க்க வேண்டிய பில்கள் ' +
              unknown.length +
              '. இவை மொத்தத்தில் சேர்க்கப்படவில்லை.'
            : '')
        : supplier
          ? supplier.name +
            ' · ' +
            (totals.length ? 'Due ' + totals.join(' · ') : 'No confirmed amount due.') +
            (unknown.length ? '\n' + unknown.length + ' excluded pending verification.' : '')
          : (rows.length
              ? 'Due ' +
                totals.join(' · ') +
                '\n' +
                rows.length +
                (rows.length === 1 ? ' unpaid purchase.' : ' unpaid purchases.')
              : 'No confirmed outstanding supplier balances.') +
            (unknown.length ? ' ' + unknown.length + ' excluded pending verification.' : '');
  const view = {
    version: 1,
    title: supplier ? 'Payments due · ' + supplier.name : 'Supplier payments due',
    columns,
    rows: rows.slice(0, 50),
    orderIds: ids.slice(0, 50),
    stats,
    paginate: true,
    layout: 'priceComparison',
    note:
      'Open a purchase to review its payment record. Balances include recorded credits.' +
      (rows.length > 50 ? ' Showing the first 50. Download the full CSV for all balances.' : ''),
  };
  const data = {
    intent: 'supplier_balances',
    answer: summary,
    summary,
    link: '#/receivings',
    presentation: view,
    scope: {
      branch_id: String(req.tenantContext.branchId),
      signature,
      timezone,
      ...(supplier && { supplier: supplier.name, supplier_key: supplier.key }),
    },
  };
  if (unknown.length)
    data.presentations = [
      view,
      {
        version: 1,
        title: 'Needs verification',
        columns: ['Purchase', 'Supplier', 'Currency', 'Reason'],
        rows: unknown.slice(0, 50),
        orderIds: reviewIds.slice(0, 50),
        paginate: true,
        note:
          'These purchases are excluded from the amount due.' +
          (unknown.length > 50 ? ' Showing the first 50.' : ''),
      },
    ];
  // Keep off-page contributors on the server. Bound the extra size per
  // message and use the report signature for exceptionally large lists.
  let extraIds =
    ids.length + reviewIds.length > 1000 ? null : [...ids.slice(50), ...reviewIds.slice(50)];
  if (
    supplier &&
    extraIds &&
    !ids.includes(supplier.receipt) &&
    !reviewIds.includes(supplier.receipt)
  )
    extraIds.push(supplier.receipt);
  let reviewOnly = false;
  let paymentPrompt;
  // A list can change between turns. Never apply an old position to a new
  // list, even if the new invoice has the same number or amount.
  if (payment && Object.hasOwn(payment, 'position')) {
    const index = ids.indexOf(payment.selectedId);
    if (payment.priorSignature !== signature || index < 0) {
      data.answer = data.summary =
        (payment.priorSignature !== signature
          ? 'Supplier balances have changed. '
          : 'I couldn’t identify one purchase from that selection. ') +
        'Check the updated list and specify the purchase number. No payment was recorded.';
      reviewOnly = true;
    } else {
      payment = { ...payment, invoice: rows[index][0] };
    }
  }
  if (payment?.invoice) {
    const indexes = rows.flatMap((row, i) =>
      row[0].toLowerCase() === payment.invoice.toLowerCase() ? [i] : []
    );
    const [index] = indexes;
    extraIds = indexes.length === 1 ? [ids[index]] : [];
    const collision = unknown.some((row) => row[0].toLowerCase() === payment.invoice.toLowerCase());
    if (
      indexes.length === 1 &&
      !collision &&
      unique[index] &&
      !eligible[index] &&
      Number(rows[index][5]) > 0
    ) {
      const [invoice, , currency, , , credit, due] = rows[index];
      data.answer = data.summary =
        'Purchase ' +
        invoice +
        ' has a return credit of ' +
        currency +
        ' ' +
        credit +
        '. The remaining balance is ' +
        currency +
        ' ' +
        due +
        '. Check the return and payment records in Purchases before recording another payment. No payment was recorded.';
      view.rows = [rows[index]];
      view.orderIds = [ids[index]];
      view.note = 'Open the purchase number to review the return and payment history.';
      delete view.stats;
      data.scope.selected = ids[index];
      // This is a single read-only result. Never reuse another row’s payment controls.
      reviewOnly = true;
    } else if (indexes.length !== 1 || collision || !eligible[index]) {
      data.answer = data.summary =
        'I couldn’t verify a single eligible outstanding purchase with that number. Check it in Purchases.';
      delete data.presentation;
    } else if (payment.currency && payment.currency !== rows[index][2]) {
      data.answer = data.summary =
        'Purchase ' +
        rows[index][0] +
        ' is in ' +
        rows[index][2] +
        '. Check the invoice currency before recording a payment. Nothing was recorded.';
      delete data.presentation;
    } else if (
      payment.amount &&
      (!Number(payment.amount) ||
        Number(payment.amount) > Number(rows[index][6]) ||
        (payment.amount.split('.')[1] || '').length > (rows[index][6].split('.')[1] || '').length)
    ) {
      data.answer = data.summary =
        'The amount due on ' +
        rows[index][0] +
        ' is ' +
        rows[index][2] +
        ' ' +
        rows[index][6] +
        '. Enter a positive payment within that balance using the invoice precision. Nothing was recorded.';
      delete data.presentation;
    } else {
      paymentPrompt =
        (Number(rows[index][5]) > 0
          ? 'After the return credit of ' +
            rows[index][2] +
            ' ' +
            rows[index][5] +
            ', the remaining balance is ' +
            rows[index][2] +
            ' ' +
            rows[index][6] +
            '. '
          : '') +
        'Review the selected purchase. This records a payment already made and does not transfer money.';
      view.rows = [rows[index]];
      view.orderIds = [ids[index]];
      data.answer = data.summary =
        'Saved purchase review. Open the purchase to check its current balance.';
      view.note = 'Open the purchase number to review its payment history.';
      delete view.stats;
      data.scope.selected = ids[index];
    }
    delete data.presentations;
  } else if (payment && !reviewOnly) {
    if (rows.length) {
      if (eligible.slice(0, view.rows.length).some(Boolean))
        paymentPrompt =
          'Choose Record payment on the purchase you paid. Review the reference and amount before confirming.';
      else
        data.answer = data.summary =
          'No purchase shown is eligible for payment in AI Assist. Open a purchase number to review its balance. No payment was recorded.';
    }
  }
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', {
    ...data,
    balance_refs: extraIds,
  });
  // Never persist actionable controls. A reopened conversation is a historical snapshot.
  if (
    data.presentation &&
    !reviewOnly &&
    mayRecord(req, prefs) &&
    (await require('./ai-assist-access').get(req)) !== 'read'
  ) {
    const presentation = data.scope.selected
      ? {
          ...view,
          note: 'Enter the new payment and its reference, then review the remaining balance.',
          paymentRows: [true],
          openPayment: true,
          amount: payment.amount,
          reference: payment.reference,
        }
      : { ...view, paymentRows: eligible.slice(0, 50) };
    return {
      ...data,
      ...(paymentPrompt && { answer: paymentPrompt, summary: paymentPrompt }),
      presentation,
      ...(data.presentations && { presentations: [presentation, data.presentations[1]] }),
    };
  }
  return data;
}

function requestedSupplier(req) {
  const name = req.body.supplier;
  if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 120))
    fail('Choose a supplier again.');
  return name ? { name } : undefined;
}

async function exportRows(req, res) {
  if (req.body.report_branch !== String(req.tenantContext.branchId))
    throw Object.assign(new Error('Open the report in the current outlet.'), { statusCode: 403 });
  const data = await read(req, await platform.getPreferences(req), false, requestedSupplier(req));
  if (data.unresolved || data.signature !== req.body.signature)
    throw Object.assign(new Error('Supplier balances changed. Refresh the report.'), {
      statusCode: 409,
    });
  return res.json({ type: 'success', data: { columns, rows: data.rows } });
}

function mayRecord(req, prefs) {
  return (
    canRead(req, prefs) &&
    prefs.allowed_actions?.includes('supplier_payment') &&
    platform.capabilityAllowed(prefs, 'actions', req.user) &&
    require('../controllers/receivings.controller').checkPermission('receiving', 'write', req.user)
  );
}

// A legacy credit may be visible in reports without enough detail to settle.
// Require the posted return lines, balance split and merchandise total to agree.
function creditedTotal(doc, policy) {
  if (
    doc.receiving_status !== 'PartialReturn' ||
    doc.stock_movement_pending ||
    !Array.isArray(doc.items_return) ||
    !doc.items_return.length
  )
    return null;
  const minor = (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const units = money.toMinor(value, policy);
    return Number.isSafeInteger(units) && money.fromMinor(units, policy) === value ? units : null;
  };
  try {
    const value = reconcile(doc, policy);
    if (
      !value ||
      !value.credit ||
      minor(doc.paid_amount) !== value.paid ||
      minor(doc.balance) !== value.remaining ||
      minor(doc.due_amount) !== value.remaining ||
      minor(doc.items_return_total) !== value.credit
    )
      return null;
    const merchandise = minor(doc.items_total);
    const charges = minor(doc.additional_charges_total ?? 0);
    const net = value.original - value.credit;
    if (!merchandise || charges === null || merchandise + charges !== net) return null;
    const ids = new Set();
    for (const { returnArray: event } of doc.items_return) {
      const id = String(event.returnObjId);
      if (
        !ObjectId.isValid(id) ||
        ids.has(id) ||
        event.excess_credit !== 0 ||
        !Array.isArray(event.returnValue) ||
        !event.returnValue.length
      )
        return null;
      ids.add(id);
      let sum = 0;
      for (const line of event.returnValue) {
        const amount = minor(line.total_amount);
        if (!amount) return null;
        sum += amount;
      }
      if (sum !== minor(event.applied_to_balance)) return null;
    }
    return money.fromMinor(net, policy);
  } catch {
    return null;
  }
}

function canSettle(doc, policy) {
  if (doc.stock_movement_pending) return false;
  if (doc.receiving_status === 'PartialReturn') return creditedTotal(doc, policy) !== null;
  return (
    ['Open', 'Received', 'Partial'].includes(doc.receiving_status) &&
    !doc.items_return?.length &&
    typeof doc.total_amount === 'number'
  );
}

async function authorize(req) {
  await require('./ai-assist-access').requireMode(req, 'write');
  const prefs = await platform.getPreferences(req);
  if (!mayRecord(req, prefs))
    fail('Enable supplier payment approval and check your receiving permissions.', 403);
  return prefs;
}

// Use the same fields for list signatures, the atomic write guard and
// post-payment verification. Only settlement fields may change on approval.
const identityFields = [
  'receiving_id',
  'supplier_id',
  'supplier_name',
  'total_amount',
  'items_total',
  'additional_charges_total',
  'currencyCode',
  'currencyDigits',
  'currencySymbol',
  'currency_code',
  'currency_digits',
  'currency_symbol',
  'receiving_status',
  'items_return',
  'items_return_total',
  'stock_movement_pending',
  'invoice_total_mismatch',
  'status',
  'is_deleted',
  'deleted',
  'training',
  'is_training',
];
const reviewFields = [
  ...identityFields,
  'paid_amount',
  'balance',
  'due_amount',
  'payment_status',
  'updated_date',
  'payment_history',
];
const digest = (values) => crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex');
const fingerprint = (doc) => digest(reviewFields.map((k) => doc[k]));
const paymentIdentity = (doc, revision) =>
  digest([...identityFields.map((k) => doc[k]), (doc.payment_history || []).slice(0, revision)]);
const approvalFilter = (doc) =>
  Object.fromEntries(reviewFields.map((key) => [key, doc[key] ?? null]));

async function review(req, res) {
  res.set('Cache-Control', 'private, no-store');
  const prefs = await authorize(req);
  const verifyAccess = require('./ai-assist-verified-read').beforeWrite(req, prefs);
  const { id, amount, reference, signature } = req.body;
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{24}$/i.test(id) ||
    typeof amount !== 'string' ||
    !/^\d{1,13}(?:\.\d{1,4})?$/.test(amount) ||
    typeof reference !== 'string' ||
    !reference.trim() ||
    reference.length > 120 ||
    reference.split('').some((char) => char.charCodeAt(0) < 32)
  )
    fail('Enter a positive payment amount and its reference.');
  const doc = await (await Base.getDb()).collection('receivings').findOne({
    _id: new ObjectId(id),
    ...(await paymentScope(req.tenantContext)),
  });
  const current = await read(req, prefs, false, requestedSupplier(req));
  if (current.unresolved) fail('Refresh supplier balances and select the purchase again.', 409);
  const index = current.ids.indexOf(id);
  if (
    !doc ||
    signature !== current.signature ||
    index < 0 ||
    !current.eligible[index] ||
    current.fingerprints[index] !== fingerprint(doc)
  )
    fail('Refresh supplier balances and select the purchase again.', 409);
  const policy = money.snapshot(doc),
    value = reconcile(doc, policy);
  if ((amount.split('.')[1] || '').length > policy.currencyDigits)
    fail('Check the currency precision.');
  let delta;
  try {
    delta = money.toMinor(amount, policy);
  } catch {
    fail('Enter an amount within the supported invoice precision.');
  }
  if (
    !value ||
    delta <= 0 ||
    delta > value.remaining ||
    money.fromMinor(delta, policy) !== Number(amount)
  )
    fail('Enter an amount within the outstanding balance using the invoice currency precision.');
  const history = doc.payment_history || [];
  if (history.some((entry) => entry.reference === reference.trim()))
    fail('That payment reference is already recorded.', 409);
  const paid = money.fromMinor(value.paid + delta, policy);
  const due = money.fromMinor(value.remaining - delta, policy);
  if (
    money.toMinor(paid, policy) !== value.paid + delta ||
    money.toMinor(due, policy) !== value.remaining - delta
  )
    fail('Check the payment and balance precision before recording this amount.');
  // The purchase and the refreshed balance report both require current access.
  await verifyAccess();
  const token = jwt.sign(
    {
      ...platform.scope(req),
      id,
      paid,
      reference: reference.trim(),
      revision: history.length,
      jti: crypto.randomUUID(),
      due,
      previous: doc.paid_amount ?? null,
      currency: current.rows[index][2],
      digits: policy.currencyDigits,
      identity: paymentIdentity(doc, history.length),
      fingerprint: fingerprint(doc),
    },
    secret(),
    { algorithm: 'HS256', audience, expiresIn: '5m' }
  );
  const format = (n) => money.fromMinor(n, policy).toFixed(policy.currencyDigits);
  return res.json({
    type: 'success',
    data: {
      token,
      invoice: current.rows[index][0],
      supplier: current.rows[index][1],
      currency: current.rows[index][2],
      previous: format(value.paid),
      amount: format(delta),
      paid: format(value.paid + delta),
      due: format(value.remaining - delta),
      reference: reference.trim(),
    },
  });
}

async function checkedReview(req) {
  const prefs = await authorize(req);
  let claim;
  try {
    claim = jwt.verify(req.body.token, secret(), { algorithms: ['HS256'], audience });
  } catch {
    fail('Review this supplier payment again.');
  }
  if (Object.entries(platform.scope(req)).some(([key, value]) => value !== claim[key]))
    fail('Use the original operator and outlet to confirm this payment.', 403);
  if (!claim.jti) fail('Review this supplier payment again.', 409);
  return { claim, verifyAccess: require('./ai-assist-verified-read').beforeWrite(req, prefs) };
}

// A payment reference can be typed on another till. Only the original event,
// with matching amounts and operator, proves this particular approval settled.
function settled(invoice, claim) {
  if (!approvalDeadline.current(claim)) return false;
  if (
    !invoice ||
    invoice.is_deleted ||
    invoice.deleted ||
    invoice.training ||
    invoice.is_training ||
    ['cancelled', 'draft', 'void'].includes(invoice.status)
  )
    return false;
  const history = invoice.payment_history,
    policy = money.snapshot(invoice);
  if (
    !canSettle(invoice, policy) ||
    !Array.isArray(history) ||
    history.length !== claim.revision + 1 ||
    (policy.currencyCode || policy.currencySymbol || 'Unspecified') !== claim.currency ||
    policy.currencyDigits !== claim.digits ||
    paymentIdentity(invoice, claim.revision) !== claim.identity
  )
    return false;
  const entry = history[claim.revision];
  if (
    !entry ||
    entry.assist_payment !== claim.jti ||
    String(entry.user_id) !== claim.user_id ||
    entry.reference !== claim.reference ||
    entry.previous_paid !== claim.previous ||
    entry.paid !== claim.paid ||
    entry.due !== claim.due ||
    invoice.paid_amount !== claim.paid ||
    invoice.due_amount !== claim.due ||
    invoice.balance !== claim.due ||
    invoice.payment_status !== (claim.due === 0 ? 'paid' : 'partial')
  )
    return false;
  try {
    const value = reconcile(invoice, policy);
    return (
      !!value &&
      value.remaining === money.toMinor(claim.due, policy) &&
      value.paid === money.toMinor(claim.paid, policy)
    );
  } catch {
    return false;
  }
}

async function status(req, res) {
  const { claim, verifyAccess } = await checkedReview(req);
  const invoice = await (await Base.getDb()).collection('receivings').findOne({
    _id: new ObjectId(claim.id),
    ...(await paymentScope(req.tenantContext)),
  });
  await verifyAccess();
  if (!settled(invoice, claim))
    fail('Check the supplier payment in Purchases before recording another payment.', 409);
  return res.json({ type: 'success', data: { verified: true, paid: claim.paid, due: claim.due } });
}

async function confirm(req, res) {
  const { claim, verifyAccess } = await checkedReview(req);
  req.params.id = claim.id;
  req.assistSupplierPayment = {
    verifyAccess,
    fingerprint: claim.fingerprint,
    verify: fingerprint,
    creditedTotal: (doc) => creditedTotal(doc, money.snapshot(doc)),
    expectedDue: claim.due,
    approvalFilter: (invoice) => ({
      ...approvalFilter(invoice),
      ...approvalDeadline.filter(claim),
    }),
    eventId: claim.jti,
    settled: (invoice) => settled(invoice, claim),
  };
  req.body = { paid: claim.paid, reference: claim.reference, revision: claim.revision };
  return require('../controllers/receivings.controller').recordPaidTotal(req, res);
}

module.exports = {
  chatTarget,
  manualBalance,
  creditPurchases,
  creditChoice,
  onAccount,
  guidance,
  savedAccess,
  reconcile,
  read,
  paymentRequest,
  chatPayment,
  matches,
  fromChat,
  exportRows,
  canRead,
  review,
  confirm,
  status,
};
