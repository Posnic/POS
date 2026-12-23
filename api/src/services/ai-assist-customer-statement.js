'use strict';

const moment = require('moment-timezone');
const money = require('../utils/currency');
const receivables = require('./ai-assist-receivables');

function discovery(text) {
  return (
    /\b(?:customer|shopper|client)\b/i.test(text) &&
    (/\b(?:statements? of account|account statements?)\b/i.test(text) ||
      (/\b(?:breakdown|details|each|every|all)\b/i.test(text) &&
        /\b(?:bills?|receipts?|invoices?)\b/i.test(text) &&
        /\bpayments?\b/i.test(text) &&
        /\b(?:due|outstanding|balance|returns?)\b/i.test(text))) &&
    !/\b(?:how to|how do|send|email|supplier|vendor|bank|income|tax|record|refund|issue|cancel)\b/i.test(
      text
    )
  );
}

function parse(input, previous) {
  const text = input
    .trim()
    .replace(/[.?!]+$/, '')
    .trim();
  if (
    !/\bstatements?\b/i.test(text) ||
    /\b(?:send|email|supplier|vendor|bank|tax|profit|cash flow|income|payroll|employee)\b/i.test(
      text
    )
  )
    return;
  const window = text.match(
    /\s+(?:for )?((?:this|last|previous) (?:year|month|week)|yesterday|today|all time)$/i
  );
  const stem = text
    .slice(0, window?.index ?? text.length)
    .replace(
      /^(?:(?:please|could you|can you|show|generate|prepare|create|print|download|give|me|the|a|an)\s+)+/i,
      ''
    );
  const forward =
    /^(?:(?:customer|client|their) )?(?:account )?statements?(?: (?:for|of) (?:customer |client )?(.+))?$/i.exec(
      stem
    );
  const reverse = /^(?:customer |client )?(.+?)(?:['’]s)? (?:account )?statement$/i.exec(stem);
  if (!forward && (!reverse || !/\b(?:customer|client|account)\b|['’]s\b/i.test(stem))) return;
  let name = forward ? forward[1] : reverse[1];
  if (!name || /^(?:them|him|her|this customer|that customer)$/i.test(name)) {
    if (
      previous?.customer_id &&
      previous.scope?.branch_id &&
      /\b(?:their|them|him|her|this customer|that customer)\b/i.test(stem)
    )
      return {
        mode: 'statement',
        name: { name: previous.customer_name, id: previous.customer_id },
        branch: previous.scope.branch_id,
        window: window?.[1] || 'all time',
      };
    name = undefined;
  }
  return { mode: 'statement', name, window: window?.[1] };
}

// Snapshot of bills issued in the window, including their subsequent settlements.
// Never infer cash received on a date from a receipt's current payment status.
function amounts(sale, policy) {
  const gross = sale.sales_total ?? sale.total ?? sale.items_total;
  if (gross == null || !String(gross).trim()) return;
  const original = receivables.exactMinor(gross, policy);
  const returned = ['PartialReturn', 'FullReturn'].includes(sale.sale_process);
  if (returned && (sale.items_total == null || !String(sale.items_total).trim())) return;
  const net = returned ? receivables.exactMinor(sale.items_total, policy) : original;
  if (net < 0 || net > original || (sale.sale_process === 'FullReturn' && net !== 0)) return;
  let due;
  if (/^paid$/i.test(sale.payment_status) || sale.sale_process === 'FullReturn') {
    if (receivables.exactMinor(sale.payment_pending ?? 0, policy) !== 0) return;
    due = 0;
  } else if (/^(?:unpaid|pending|partial|partial[l]?y paid)$/i.test(sale.payment_status)) {
    due = receivables.balance(sale, policy);
    if (due === null) return;
  } else return;
  return [original, original - net, net - due, due];
}

async function read({ req, model, match, customerName, id, range, start, end, timezone, when }) {
  if (!receivables.canRead(req))
    throw Object.assign(new Error('Invoice and financial access required.'), { statusCode: 403 });
  const wall = { license: req.tenantContext.licenseId, branch_id: req.tenantContext.branchId };
  const outlet = await req.db
    .collection('branches')
    .findOne({ _id: wall.branch_id, license: wall.license });
  if (!outlet) throw Object.assign(new Error('Outlet unavailable.'), { statusCode: 403 });
  const home = money.policy(outlet);
  const scope = {
    branch_id: String(model.branchId),
    from: start?.toISOString() || null,
    to: end.toISOString(),
    timezone,
    as_of: new Date().toISOString(),
  };
  const base = {
    customer_profile: 'statement',
    customer_id: id,
    customer_name: customerName,
    scope,
    period: range.period,
    metrics: [],
  };
  const title = customerName + ' · ' + when;
  const bills = await req.db
    .collection('sales')
    .aggregate(
      [
        {
          $match: {
            ...wall,
            customer_id: match.customer_id,
            date: match.date,
            deleted: { $ne: true },
            is_deleted: { $ne: true },
            training: { $ne: true },
            is_training: { $ne: true },
            payment_status: { $not: /^(?:cancelled|voided)$/i },
            $or: [
              { sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] } },
              { sale_process: 'KOT', payment_status: 'Paid', was_kot_proceeded: true },
              { sale_process: null, source_invoice_id: { $ne: null } },
            ],
          },
        },
        { $sort: { date: 1, _id: 1 } },
        { $limit: 501 },
        {
          $project: {
            date: 1,
            sales_id: 1,
            sales_total: 1,
            total: 1,
            items_total: 1,
            partial_balance: 1,
            paid_amount: 1,
            payment_pending: 1,
            payment_status: 1,
            sale_process: 1,
            currencyCode: 1,
            currencyDigits: 1,
            invoice_payment_pending: 1,
            currency_code: 1,
            currency_digits: 1,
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
            pipeline: [{ $match: wall }, { $project: { status: 1, sale_id: 1, customer_id: 1 } }],
            as: 'invoices',
          },
        },
      ],
      { maxTimeMS: 15000 }
    )
    .toArray();
  if (!bills.length) return { ...base, answer: title + '. No recorded bills for this statement.' };
  if (bills.length > 500)
    return {
      ...base,
      answer:
        title + '. More than 500 bills. Choose a shorter period to generate a complete statement.',
    };
  const rows = [],
    groups = new Map();
  let uncertain = 0;
  for (const bill of bills) {
    const invoice = bill.invoices[0];
    if (
      receivables.reconciling(bill) ||
      (bill.source_invoice_id != null && !receivables.linkedInvoiceMatches(invoice, bill._id, id))
    ) {
      uncertain++;
      continue;
    }
    const settings = receivables.accountPolicy(bill, home);
    if (!settings) {
      uncertain++;
      continue;
    }
    const { currency, setting: policy } = settings;
    let values;
    try {
      values = amounts(bill, policy);
    } catch {
      values = null;
    }
    if (!values) {
      uncertain++;
      continue;
    }
    const format = (n) => money.fromMinor(n, policy).toFixed(policy.currencyDigits);
    const key = JSON.stringify([currency, policy.currencyDigits]);
    if (!groups.has(key)) groups.set(key, { currency, format, totals: [0, 0, 0, 0] });
    const { totals } = groups.get(key);
    values.forEach((n, i) => {
      totals[i] += n;
    });
    if (!totals.every(Number.isSafeInteger))
      return {
        ...base,
        answer: title + '. Amounts exceed the reporting limit. Choose a shorter period.',
      };
    rows.push([
      moment.tz(bill.date, timezone).format('YYYY-MM-DD'),
      String(bill.sales_id ?? bill._id),
      currency,
      ...values.map(format),
    ]);
  }
  if (uncertain)
    return {
      ...base,
      answer:
        title +
        '. Statement withheld. Check payment or return details on ' +
        uncertain +
        ' of ' +
        bills.length +
        ' bills before using these totals.',
    };
  const labels = ['Billed', 'Returned', 'Net settled', 'Due'];
  const stats = labels.map((label, i) => [
    label,
    Array.from(groups.values(), (g) => g.currency + ' ' + g.format(g.totals[i])).join(' · '),
  ]);
  return {
    ...base,
    answer: title + '. Outstanding on these bills: ' + stats[3][1] + '.',
    presentation: {
      version: 1,
      title: 'Customer statement · ' + title,
      layout: 'visitHistory',
      paginate: true,
      stats,
      columns: ['Date', 'Receipt', 'Currency', ...labels],
      rows,
      note: 'Current balances for bills issued in this period. Net settled excludes refunded amounts. Wallet credit is separate.',
    },
  };
}
module.exports = { parse, read, discovery };
