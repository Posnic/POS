'use strict';

const crypto = require('node:crypto');
const moment = require('moment-timezone');
const { ObjectId } = require('mongodb');
const platform = require('./ask-posnic-platform.service');
const { policy, toMinor, fromMinor } = require('../utils/currency');
const ExpenseService = require('./expense.service');

const fail = (statusCode, message) => {
  throw Object.assign(new Error(message), { statusCode });
};
const expense = () => require('../controllers/expenses.controller');
function permitted(req, prefs) {
  return (
    req.assistAccess.cloud &&
    !/^(?:false|0|off|disabled|no)$/i.test(
      String(req.assistFeatureValues?.module_cashbook_enable)
    ) &&
    prefs.allowed_actions?.includes('expense_create') &&
    platform.capabilityAllowed(prefs, 'actions', req.user) &&
    req.user.access?.expense?.write !== false &&
    req.user.access?.expense?.read !== false &&
    expense().checkPermission('expense', 'create', req.user) &&
    expense().checkPermission('expense', 'read', req.user)
  );
}
const cost =
  '(?<category>(?:(?:shop|office) +)?(?:rent|fuel|petrol|diesel|electricity|internet|courier|cleaning|parking|transport|tea|(?:electricity|water|phone|internet) +bill))';
const amount =
  '(?:(?:(?<prefix>₹|inr|rs\\.?) *)?(?<number>\\d+(?:,\\d{3})*(?:\\.\\d{1,4})?) *(?<suffix>rs\\.?|inr|rupees?)?)';
const statements = [
  new RegExp('^(?:i )?(?:paid|spent) ' + amount + ' (?:for|on) ' + cost + '$', 'i'),
  new RegExp('^(?:i )?paid ' + cost + ' ' + amount + '$', 'i'),
  new RegExp('^' + amount + ' ' + cost + ' expense$', 'i'),
];
// Keep the amount (including its currency) and the complete category intact.
// Only collapse a dictated restart when the two amounts are identical.
function expenseEntry(question) {
  const text = question
    .trim()
    .replace(/[.!।]$/, '')
    .replace(/^(?:please|could you|can you)\s+/i, '');
  // A payment can also settle an invoice or buy inventory. Only infer a
  // Cash Book entry for a standalone operating cost, with no extra details.
  const statement = text.replace(/\s+/g, ' ');
  // A speaker's trailing "yes" is part of the request, never an approval.
  const dictated =
    /^(?:ok(?:ay)?[,\s]+)?(?:(?:can|could|would) you )?(?:record|log|enter|add|book|post) (.{1,60}?) rupees? (?:to|in) (?:the )?expenses,? for (.{1,80}?)(?:, yes)?$/i.exec(
      statement
    );
  const localRupees =
    /^(?:कृपया )?(.{1,80}?) के लिए ([०-९\d]+(?:\.[०-९\d]{1,2})?) रुप(?:ये|ए|या) (?:खर्चों|खर्च)(?: की (?:पुस्त|पुस्तक|किताब))? में (?:दर्ज करें|जोड़ें|लिखें|डाल दो)$/u.exec(
      statement
    ) ||
    /^(.{1,80}?)(?:-| )?க்காக ([௦-௯\d]+(?:\.[௦-௯\d]{1,2})?) ரூபாய் (?:செலவுகளில்|செலவில்|செலவாக) (?:சேர்க்கவும்|சேர்க்க|பதிவு செய்யவும்|பதிவு செய்)$/u.exec(
      statement
    );
  if (localRupees) {
    const [, category, raw] = localRupees;
    if (
      /(?:^| )(?:आज|नहीं|मत|कल|और|या|पिछले|हर|खरीद|वापसी|उधार|सप्लायर|இன்று|நேற்று|நாளை|மற்றும்|அல்லது|வேண்டாம்|கடன்|திரும்ப|கொள்முதல்|சப்ளையர்|ஒவ்வொரு)(?: |$)/u.test(
        category
      )
    )
      return 'Record expense';
    const amount = raw.replace(/[०-९௦-௯]/gu, (d) =>
      String(d.charCodeAt(0) - (d >= '௦' ? 0x0be6 : 0x0966))
    );
    return 'Record INR ' + amount + ' for ' + category + ' expense';
  }
  for (const pattern of statements) {
    const match = pattern.exec(statement);
    if (!match) continue;
    const { category, number, prefix, suffix } = match.groups;
    if (!(prefix && suffix))
      return (
        'Record ' + (prefix || suffix ? 'INR ' : '') + number + ' for ' + category + ' expense'
      );
  }
  // Only normalize a complete, positive rupee amount. The existing parser
  // still validates the outlet currency, category, precision and permissions.
  const rupees =
    dictated ||
    /^(?:record|log|enter|add|book|post|create)\s+(.{1,60}?)\s+rupees?\s+(?:as|for|on)\s+(?:an? )?(.+?)\s+(cost|expense)$/i.exec(
      text
    );
  if (
    rupees &&
    !/\b(?:not|no|except|purchase|buying|supplier|unit|product|item|stock)\b/i.test(rupees[2])
  ) {
    const words = /^([a-z]+(?:[ -][a-z]+)??)(?: (hundred|thousand))?$/i.exec(rupees[1]);
    let amount = rupees[1];
    if (words) {
      const count = require('./ai-assist-order-lines').spokenNumber(words[1]);
      if (!count) return 'Record expense';
      amount = String(count * (words[2]?.toLowerCase() === 'thousand' ? 1000 : words[2] ? 100 : 1));
    }
    if (!/^\d+(?:,\d{3})*(?:\.\d{1,2})?$/.test(amount)) return 'Record expense';
    return 'Record INR ' + amount + ' for ' + rupees[2] + ' expense';
  }
  if (dictated) return 'Record expense';
  const entry =
    /^(?:record|log|enter|add|book|post|create)\s+(.+?)\s+as\s+(?:an?\s+)?expense\s+for\s+(.+?)(?:\s+in\s+(?:the\s+)?(?:ledger|cash book))?$/i.exec(
      text
    );
  if (entry) return 'Record ' + entry[1] + ' for ' + entry[2] + ' expense';
  const spoken = text.replace(
    /^I (?:need|want) to\s*(?:[\u2014,-]\s*(?:uh|um)\s*[\u2014,-]\s*)?/i,
    ''
  );
  const spent =
    /^(?:(?:put in|enter|record|log)\s+(.+?)[,\u2014]\s*(?:wait\s+)?(?:no|sorry|actually)\s*[\u2014,-]\s*)?(?:record|log|enter|book)\s+(.+?)\s+spent\s+on\s+(.+?)\s+in\s+(?:expenses|cash book)$/i.exec(
      spoken
    );
  if (spent)
    return !spent[1] || spent[1] === spent[2]
      ? 'Record ' + spent[2] + ' for ' + spent[3] + ' expense'
      : 'Record expense';
  const local =
    /^(.+?)\s+(?:ke liye|के लिए)\s+(.+?)\s+(?:expense book|cash book|खर्च)\s+(?:mein daal do|me dalo|दर्ज करें|में डाल दो)$/iu.exec(
      text
    ) ||
    /^(.+?)(?:-|\s)(?:க்காக|க்கான)\s+(?:செலவில்|செலவாக)\s+(.+?)\s+பதிவு\s+(?:செய்யவும்|செய்|செய்யுங்கள்)$/u.exec(
      text
    );
  if (local) {
    if (
      /(?:^|\s)(?:kal|aur|nahi|mat|या|और|नहीं|कल|நேற்று|நாளை|மற்றும்|வேண்டாம்)(?:\s|$)/iu.test(text)
    )
      return 'Record expense';
    return 'Record ' + local[2] + ' for ' + local[1] + ' expense';
  }
  return question;
}
function matches(question) {
  question = expenseEntry(question);
  return (
    /^(?:please\s+)?(?:record|log|enter|add|book|post|create)\b/i.test(question) &&
    /\b(?:expense|money out)\b/i.test(question)
  );
}
function parse(question, money) {
  const text = expenseEntry(question)
    .replace(/[.!?]$/, '')
    .replace(/^(?:please\s+)?(?:record|log|enter|add|book|post|create)\s+/i, '')
    .replace(/\s+today$/i, '')
    .replace(/^(?:an? )?(?:expense|money out)(?: of)?\s+/i, '');
  const match =
    /^(?:(₹|INR|Rs\.?|USD|EUR|GBP|KWD|AED)\s*)?(\d+(?:,\d{3})*(?:\.\d{1,4})?)\s+(?:(?:as|for|on)\s+)?(?:an? )?(.+?)$/i.exec(
      text
    ) ||
    /^(.+?)(?: expense)?\s+(?:of |for )?(?:(₹|INR|Rs\.?|USD|EUR|GBP|KWD|AED)\s*)?(\d+(?:,\d{3})*(?:\.\d{1,4})?)$/i.exec(
      text
    );
  if (!match) return;
  const first = /^\d/.test(match[2] || '');
  const category = (first ? match[3] : match[1]).replace(/\s+(?:expense|money out)$/i, '').trim();
  const raw = (first ? match[2] : match[3]).replace(/,/g, '');
  const prefix = first ? match[1] : match[2];
  if (
    prefix &&
    (/^(?:₹|rs\.?)$/i.test(prefix) ? 'INR' : prefix.toUpperCase()) !== money.currencyCode
  )
    return;
  if (
    !/^[\p{L}][\p{L}\p{M} '-]{0,79}$/u.test(category) ||
    /\b(?:yesterday|tomorrow|last|next|weekly|monthly|every|recurring|and|to|from|not|without|expense|refund|today|credit|supplier|for|on|as|cash|card|upi|branch|outlet)\b/i.test(
      category
    ) ||
    raw.length > 15 ||
    Number(raw) <= 0 ||
    (raw.split('.')[1] || '').length > money.currencyDigits
  )
    return;
  let units;
  try {
    units = toMinor(raw, money);
  } catch {
    return;
  }
  if (fromMinor(units, money) !== Number(raw)) return;
  return { category, units };
}

async function outlet(req) {
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  const money = policy(branch || {});
  if (!branch || !money.currencyCode) fail(409, 'Check the outlet currency before posting.');
  const zone =
    branch.time_zone ||
    req.user.settings?.time_zone ||
    req.tenantContext.timeZone ||
    'Asia/Kolkata';
  return { money, name: branch.branch_name, day: moment.tz(zone).format('YYYY-MM-DD') };
}

function postingPreview({ currencyCode, currencyDigits, day, name, category, units }) {
  const value = fromMinor(units, { currencyCode, currencyDigits }).toFixed(currencyDigits);
  return {
    version: 1,
    layout: 'visitHistory',
    title: 'Money out · ' + name,
    stats: [
      ['Expense', category],
      ['Amount', currencyCode + ' ' + value],
    ],
    columns: ['Posting date', 'Account'],
    rows: [[day, 'Cash Book']],
    note: 'Records a debit only. No money is sent and the register balance stays unchanged. Repeat approvals count once per day. Log a second identical expense in Cash Book.',
  };
}

async function propose(req, question, prefs, command = question) {
  await require('./ai-assist-access').requireMode(req, 'write');
  if (!permitted(req, prefs))
    return {
      intent: 'expense_help',
      answer:
        'Ask an owner to enable approved Cash Book expenses under AI Assist → Access & actions and check your expense permissions.',
    };
  const { money, name, day } = await outlet(req);
  const draft = parse(command, money);
  if (!draft)
    return {
      intent: 'expense_help',
      answer:
        'Enter one expense for today in ' +
        money.currencyCode +
        ' with its category and amount. For example, “Record 250 for electricity expense”.',
    };
  const scope = platform.scope(req);
  const { currencyCode, currencyDigits } = money;
  const review = {
    ...scope,
    ...draft,
    currencyCode,
    currencyDigits,
    day,
    name,
    state: 'pending',
    expires: new Date(Date.now() + 600000),
  };
  await req.db
    .collection('assist_expense_reviews')
    .createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const { insertedId } = await req.db.collection('assist_expense_reviews').insertOne(review);
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = {
    intent: 'expense_action',
    answer: 'Review this Cash Book expense. Nothing has been posted yet.',
    scope,
    conversation_id,
    presentation: postingPreview(review),
  };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    answer: 'Expense review requested. Check Cash Book for the current status.',
  });
  return { ...data, expense_review: String(insertedId) };
}

async function decide(req, res) {
  await require('./ai-assist-access').requireMode(req, 'write');
  const prefs = await platform.getPreferences(req);
  if (!permitted(req, prefs)) fail(403, 'Expense permission is required.');
  const verifyAccess = require('./ai-assist-verified-read').beforeWrite(req, prefs);
  const { review, decision } = req.body || {};
  if (
    typeof review !== 'string' ||
    !/^[a-f\d]{24}$/.test(review) ||
    !['approve', 'cancel', 'verify', 'revise'].includes(decision)
  )
    fail(400, 'Review the expense again.');
  const scope = platform.scope(req);
  const filter = { _id: new ObjectId(review), ...scope, expires: { $gt: new Date() } };
  const reviews = req.db.collection('assist_expense_reviews');
  if (decision === 'cancel') {
    await verifyAccess();
    const result = await reviews.updateOne(
      { ...filter, state: 'pending', expires: { $gt: new Date() } },
      { $set: { state: 'cancelled' } }
    );
    if (!result.modifiedCount) fail(409, 'This review is no longer pending.');
    await platform.audit(req, 'expense_cancelled', { review });
    return res.json({ type: 'success', data: { review, cancelled: true } });
  }
  const { money, name, day } = await outlet(req);
  const eligible = {
    ...filter,
    day,
    name,
    currencyCode: money.currencyCode,
    currencyDigits: money.currencyDigits,
    state: { $in: ['pending', 'approved'] },
  };
  const pending = await reviews.findOne(eligible);
  if (!pending)
    fail(409, 'This review expired, was cancelled or the outlet changed. Check Cash Book.');
  if (!require('node:util').isDeepStrictEqual(req.body.preview, postingPreview(pending)))
    fail(409, 'The displayed expense does not match this review. Request a new preview.');
  await verifyAccess();
  if (decision === 'revise') {
    const { amount, category } = req.body;
    if (
      typeof amount !== 'string' ||
      !/^\d{1,15}(?:\.\d{1,4})?$/.test(amount) ||
      typeof category !== 'string' ||
      category.length > 80 ||
      !category.trim()
    )
      fail(400, 'Enter a category and a positive amount in ' + money.currencyCode + '.');
    const draft = parse('Record ' + amount + ' for ' + category.trim() + ' expense', money);
    if (!draft || draft.category !== category.trim())
      fail(
        400,
        'Check the expense category and the number of decimal places for ' +
          money.currencyCode +
          '.'
      );
    // Only one revision, approval or cancellation may consume this preview.
    // Keep the original expiry. A failure after supersession cannot post money.
    const previous = await reviews.findOneAndUpdate(
      {
        ...eligible,
        state: 'pending',
        expires: { $gt: new Date() },
        units: pending.units,
        category: pending.category,
      },
      { $set: { state: 'superseded' } },
      { returnDocument: 'before', includeResultMetadata: false }
    );
    if (!previous) fail(409, 'This expense is no longer awaiting review. Check Cash Book.');
    const replacement = {
      ...scope,
      ...draft,
      currencyCode: money.currencyCode,
      currencyDigits: money.currencyDigits,
      day,
      name,
      state: 'pending',
      expires: previous.expires,
    };
    const { insertedId } = await reviews.insertOne(replacement);
    await platform.audit(req, 'expense_revised', { review, replacement: String(insertedId) });
    return res.json({
      type: 'success',
      data: {
        review,
        expense_review: String(insertedId),
        presentation: postingPreview(replacement),
      },
    });
  }
  // Keep the posting bound to the checked values even across a concurrent decision.
  const verifyOnly = decision === 'verify';
  if (verifyOnly && pending.state !== 'approved')
    fail(
      409,
      'No approval found for this review. Check Cash Book before requesting a new expense.'
    );
  const row = verifyOnly
    ? pending
    : await reviews.findOneAndUpdate(
        {
          ...eligible,
          expires: { $gt: new Date() },
          units: pending.units,
          category: pending.category,
        },
        { $set: { state: 'approved' } },
        { returnDocument: 'after', includeResultMetadata: false }
      );
  if (!row) fail(409, 'This review expired, was cancelled or the outlet changed. Check Cash Book.');
  // Repeated reviews by the same operator for the same daily posting converge
  // on the same expense. A second identical expense needs manual entry.
  const key = JSON.stringify([
    scope.license,
    scope.branch_id,
    scope.user_id,
    day,
    row.currencyCode,
    row.currencyDigits,
    row.units,
    row.category.toLowerCase(),
  ]);
  const id = new ObjectId(crypto.createHash('sha256').update(key).digest('hex').slice(0, 24));
  const amount = fromMinor(row.units, money);
  const result = await new ExpenseService().createExpense(
    {
      type: 'debit',
      amount,
      category: row.category,
      description: row.category,
      branch_id: req.tenantContext.branchId,
      branch_name: name,
      created_by: req.user.username || req.user.email,
      created_by_id: new ObjectId(scope.user_id),
    },
    {
      db: req.db,
      license: req.tenantContext.licenseId,
      id,
      verifyOnly,
      currencyCode: row.currencyCode,
      currencyDigits: row.currencyDigits,
    }
  );
  if (!result.status || result.data !== String(id))
    fail(409, 'Could not verify the posting. Check Cash Book.');
  await platform.audit(req, verifyOnly ? 'expense_verified' : 'expense_approved', {
    review,
    expense_id: result.data,
    amount,
    currency: row.currencyCode,
    already: result.already,
  });
  return res.json({
    type: 'success',
    data: { review, expense_id: result.data, already: result.already, verified: verifyOnly },
  });
}

module.exports = { matches, propose, decide, permitted };
