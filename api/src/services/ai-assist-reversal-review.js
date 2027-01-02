'use strict';

const moment = require('moment-timezone');
const supports = (intent) =>
  ['reversal_review', 'refund_patterns', 'cancellation_patterns'].includes(intent);
const needsInvoices = (intent) =>
  intent === 'cancellation_patterns' || intent === 'reversal_review';
function allowed(req, intent) {
  const reports = require('./ai-assist-invoice-list');
  return (
    req.user.access?.sales?.session_filter !== true &&
    (needsInvoices(intent) ? reports.canReadInvoices(req) : reports.canRead(req))
  );
}

function intentFrom(text) {
  if (
    !/\b(?:suspicious|unusual|repeated|repeat|excessive|patterns?|anomal\w*|irregular|frequent|clusters?)\b/i.test(
      text
    ) ||
    /\b(?:issue|process|perform|approve|execute|cancel|void|create|apply|how to)\b/i.test(text)
  )
    return;
  const refunds = /\b(?:refunds?|sales? returns?)\b/i.test(text);
  const cancellations =
    /\binvoices?\b/i.test(text) && /\b(?:cancell?ations?|cancell?ed|voids?|voided)\b/i.test(text);
  if (cancellations) return refunds ? 'reversal_review' : 'cancellation_patterns';
  if (refunds) return 'refund_patterns';
}

function recordedValue(doc, amount) {
  const { currencyCode, currencyDigits } = require('../utils/currency').snapshot(doc);
  if (
    !currencyCode ||
    !Number.isFinite(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(Math.round(amount * 10 ** currencyDigits)) ||
    Number(amount.toFixed(currencyDigits)) !== amount
  )
    return 'Unavailable';
  return currencyCode + ' ' + amount.toFixed(currencyDigits);
}

async function operators(req, events) {
  const { ObjectId } = require('mongodb');
  const ids = [
    ...new Set(events.map((e) => String(e.actor)).filter((id) => /^[a-f\d]{24}$/i.test(id))),
  ];
  if (!ids.length || !require('./ai-assist-employees').canCompare(req)) return new Map();
  const filter = require('./ai-assist-largest-bill').employeeFilter(req.tenantContext);
  const users = await req.db
    .collection('users')
    .find(
      {
        ...filter,
        _id: { $in: ids.map((id) => new ObjectId(id)) },
        deleted: { $ne: true },
        is_deleted: { $ne: true },
      },
      { projection: { username: 1 } }
    )
    .toArray();
  return new Map(
    users
      .filter((u) => typeof u.username === 'string' && u.username.trim())
      .map((u) => [String(u._id), u.username.trim()])
  );
}

async function read(req, model, range, period, intent, { interactive = false } = {}) {
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const branch = await req.db
    .collection('branches')
    .findOne({ _id: branch_id, license }, { projection: { branch_name: 1 } });
  if (!branch || !supports(intent) || !allowed(req, intent))
    throw Object.assign(new Error('Report unavailable.'), { statusCode: 403 });
  const timezone = model.timeZone;
  const scope = {
    branch_id: String(branch_id),
    outlet: branch.branch_name,
    timezone,
    from: range.start_date,
    to: range.end_date,
  };
  const dates = {
    ...(scope.from ? { $gte: new Date(scope.from) } : {}),
    $lte: new Date(Math.min(Date.now(), +new Date(scope.to))),
  };
  const wall = {
    license,
    branch_id,
    training: { $ne: true },
    is_training: { $ne: true },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
  };
  const events = [];
  const base = { scope, metrics: [], employee_ids: [] };
  const limit = 5000;
  if (intent !== 'refund_patterns') {
    const docs = await req.db
      .collection('invoices')
      .find(
        { ...wall, status: 'cancelled', cancelled_date: dates },
        {
          projection: {
            invoice_id: 1,
            cancelled_date: 1,
            cancelled_by: 1,
            total: 1,
            currencyCode: 1,
            currencyDigits: 1,
          },
        }
      )
      .limit(limit + 1)
      .toArray();
    for (const doc of docs)
      events.push({
        kind: 'Cancellation',
        at: doc.cancelled_date,
        actor: doc.cancelled_by,
        value: recordedValue(doc, doc.total),
        ref: String(doc.invoice_id || doc._id),
      });
  }
  if (intent !== 'cancellation_patterns') {
    const field = 'items_return.returnArray.returnDate';
    const returns = await req.db
      .collection('sales')
      .aggregate([
        { $match: { ...wall, refund_reconciliation_pending: { $exists: false }, [field]: dates } },
        { $unwind: '$items_return' },
        { $match: { [field]: dates } },
        {
          $project: {
            sales_id: 1,
            at: '$' + field,
            id: '$items_return.returnArray.returnId',
            key: '$items_return.returnArray.returnObjId',
            ...(interactive
              ? {
                  currencyCode: 1,
                  currencyDigits: 1,
                  amount: '$items_return.returnArray.itemsTotalAmount',
                  transactions: {
                    $filter: {
                      input: {
                        $cond: [
                          { $isArray: '$return_refund_transactions' },
                          '$return_refund_transactions',
                          [],
                        ],
                      },
                      as: 'tx',
                      cond: {
                        $eq: ['$$tx.return_obj_id', '$items_return.returnArray.returnObjId'],
                      },
                    },
                  },
                }
              : {}),
          },
        },
        { $limit: limit + 1 },
      ])
      .toArray();
    if (returns.length > limit)
      return { ...base, answer: 'Too many returns to review. Choose a shorter period.' };
    const seen = new Map();
    for (const doc of returns) {
      if (!doc.id || !(doc.at instanceof Date)) continue;
      const key = String(doc._id) + '/' + String(doc.key || doc.id);
      const prior = seen.get(key);
      if (prior) {
        if (prior.amount !== doc.amount || prior.id !== doc.id || +prior.at !== +doc.at) {
          prior.actor = null;
          prior.value = 'Unavailable';
        }
        continue;
      }
      // A seller may have no involvement in processing a later return.
      const tx = doc.key && doc.transactions?.length === 1 && doc.transactions[0];
      const matched = tx && tx.return_id === doc.id && tx.amount === doc.amount;
      const event = {
        kind: 'Return',
        receipt: String(doc._id),
        at: doc.at,
        ref: String(doc.sales_id || doc._id) + ' / ' + doc.id,
        amount: doc.amount,
        id: doc.id,
        actor: matched ? tx.created_by : null,
        value: matched ? recordedValue(doc, doc.amount) : 'Unavailable',
      };
      seen.set(key, event);
      events.push(event);
    }
  }
  if (events.length > limit)
    return { ...base, answer: 'Too many events to review. Choose a shorter period.' };
  const counts = new Map();
  for (const event of events) {
    event.local = moment(event.at).tz(timezone).format('YYYY-MM-DD HH:mm');
    event.group = event.kind + event.local.slice(0, 10);
    for (const key of [event.group, event.receipt].filter(Boolean))
      counts.set(key, (counts.get(key) || 0) + 1);
  }
  // A cashier can cancel invoices on separate days. Keep staff comparisons
  // out of scheduled digests and never infer the actor from the original seller.
  const names = interactive ? await operators(req, events) : new Map();
  const cancellations = new Map();
  for (const event of events) {
    const id = String(event.actor);
    if (event.kind !== 'Cancellation' || !names.has(id)) continue;
    if (!cancellations.has(id)) cancellations.set(id, new Set());
    cancellations.get(id).add(event.ref);
  }
  const flagged = [];
  for (const event of events.sort((a, b) => b.at - a.at || a.ref.localeCompare(b.ref))) {
    const reasons = [];
    if (counts.get(event.group) > 1) reasons.push(counts.get(event.group) + ' same day');
    if (counts.get(event.receipt) > 1) reasons.push(counts.get(event.receipt) + ' on receipt');
    const bills = event.kind === 'Cancellation' && cancellations.get(String(event.actor));
    if (bills && bills.size > 1) reasons.push(bills.size + ' invoices by this operator');
    if (reasons.length) flagged.push({ ...event, signal: reasons.join(' · ') });
  }
  if (flagged.length > 500)
    return { ...base, answer: 'More than 500 flagged events. Choose a shorter period.' };
  const visible = new Set(flagged.map((e) => String(e.actor)).filter((id) => names.has(id)));
  const rows = flagged.map((e) => [
    e.local,
    e.kind,
    e.ref,
    e.signal,
    ...(interactive ? [names.get(String(e.actor)) || 'Unavailable', e.value] : []),
  ]);
  return {
    ...base,
    employee_ids: [...visible],
    answer:
      rows.length +
      ' of ' +
      events.length +
      ' recorded events flagged for review at ' +
      branch.branch_name +
      '.',
    presentation: {
      version: 1,
      title: 'Reversal review · ' + String(period).replace(/_/g, ' '),
      layout: 'visitHistory',
      paginate: true,
      columns: [
        'Local time',
        'Event',
        'Reference',
        'Signal',
        ...(interactive ? ['Processed by', 'Recorded value'] : []),
      ],
      rows,
      note:
        'Flags two or more events of one type per outlet day or multiple returns on one receipt. Returns do not confirm cash payout. Pending reconciliation is excluded. These signals do not establish wrongdoing.' +
        (cancellations.size && [...cancellations.values()].some((bills) => bills.size > 1)
          ? ' Operator counts use distinct cancelled invoice references across this period.'
          : '') +
        (interactive
          ? ' Values show the recorded return amount or cancelled draft total. A cancelled draft is not a loss.'
          : ''),
    },
  };
}
const monitors = Object.entries({
  refund_patterns: 'Unusual returns',
  cancellation_patterns: 'Repeated invoice cancellations',
  reversal_review: 'Returns and invoice cancellations',
}).map(([intent, label]) => [
  intent,
  {
    label,
    conditional: true,
    privateReversals: true,
    matches: (text) => intentFrom(text) === intent,
    summary:
      'Only email my account when two events of the same type occur on one outlet day or a receipt has multiple returns within the period.',
  },
]);

async function prepare(db, user, branch, schedule, range, period, assistFeatureValues) {
  const context = {
    db,
    user,
    assistFeatureValues,
    tenantContext: { branchId: branch._id, licenseId: branch.license },
  };
  const bounds = { start_date: range.starting_date, end_date: range.ending_date };
  const result = await read(
    context,
    { timeZone: schedule.timezone },
    bounds,
    period,
    schedule.report
  );
  if (!result.presentation) throw new Error(result.answer);
  return {
    quiet: !result.presentation.rows.length,
    branch,
    range,
    period,
    tables: [result.presentation],
    source: 'Outlet records',
    answer:
      result.answer +
      ' ' +
      result.presentation.note +
      ' Check each reference against the original bill and payment history before taking action.',
  };
}

module.exports = { read, supports, needsInvoices, allowed, intentFrom, monitors, prepare };
