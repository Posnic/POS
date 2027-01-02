'use strict';

const { policy, toMinor, fromMinor } = require('../utils/currency');
const platform = require('./ask-posnic-platform.service');
const dashboard = require('../controllers/dashboard.controller');

function allowed(req, preferences) {
  return (
    req.assistAccess?.cloud &&
    platform.capabilityAllowed(preferences, 'insights', req.user) &&
    req.user.access?.sales?.session_filter !== true &&
    dashboard.canSeeFinancials(req.user) &&
    req.user.access?.report?.read === true &&
    req.user.access.sales?.read !== false &&
    dashboard.checkPermission('report', 'read', req.user) &&
    require('./ai-assist-operator').allowed(req.user, 'sales', 'read')
  );
}

function matches(question) {
  return (
    /\b(?:settlements?|bank (?:statements?|deposits?)|processor payouts?)\b/i.test(question) &&
    /\b(?:reconcil\w*|match\w*|mismatch\w*|discrepanc\w*|compare|check|verify|differences?|audit)\b/i.test(
      question
    ) &&
    !/\b(?:settle|pay|post|record|approve|send|refund|supplier|wallet)\b/i.test(question)
  );
}

function method(value) {
  const key = String(value || '')
    .toLowerCase()
    .replace(/[ -]/g, '');
  if (['creditcard', 'debitcard', 'card'].includes(key)) return 'Card';
  return key === 'upi' ? 'UPI' : null;
}

function invalid(message) {
  throw Object.assign(new Error(message), { statusCode: 422 });
}

function minor(value, currency) {
  if (
    !['number', 'string'].includes(typeof value) ||
    !/^\d{1,12}(?:\.\d{1,4})?$/.test(String(value))
  )
    throw Error('Invalid amount');
  const units = toMinor(value, currency);
  if (fromMinor(units, currency) !== Number(value)) throw Error('Precision loss');
  return units;
}

// Only compare a complete captured payment. Never infer the refund allocation
// or assign a combined multi-tender total to one processor.
function captured(sale, tender, currency) {
  if (
    sale.payment_status !== 'Paid' ||
    !['Add', 'Edit', 'KOT'].includes(sale.sale_process) ||
    sale.items_return?.length ||
    Number(sale.items_return_total || 0) !== 0 ||
    Number(sale.payment_pending || 0) !== 0 ||
    Number(sale.wallet_amount || 0) !== 0
  )
    return null;
  const paid = minor(sale.paid_amount ?? sale.sales_total, currency);
  if (paid !== minor(sale.sales_total, currency)) return null;
  let split = sale.multi_payment;
  if (typeof split === 'string' && split) split = JSON.parse(split);
  if (Array.isArray(split) && !split.length) split = null;
  if (split && (typeof split !== 'object' || Array.isArray(split))) return null;
  if (!split || !Object.keys(split).length)
    return method(sale.payment_mode) === tender ? paid : undefined;
  let total = 0,
    found;
  for (const [key, value] of Object.entries(split)) {
    const amount = minor(value, currency);
    total += amount;
    if (method(key) === tender) {
      if (found !== undefined) return null;
      found = amount;
    }
  }
  return total === paid ? found : null;
}

async function compare(req, res) {
  if (!allowed(req, await platform.getPreferences(req)))
    return res
      .status(403)
      .json({ type: 'error', message: 'Outlet financial, sales and report access is required.' });
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const { report_branch, entries } = req.body || {};
  if (report_branch !== String(branch_id))
    return res.status(403).json({ type: 'error', message: 'Select the original outlet.' });
  if (!Array.isArray(entries) || !entries.length || entries.length > 500)
    invalid('Choose a statement with 1 to 500 settlement rows.');
  const branch = await req.db.collection('branches').findOne({ _id: branch_id, license });
  if (!branch) invalid('Outlet unavailable.');
  const currency = policy(branch);
  if (!currency.currencyCode) invalid('Set an outlet currency before comparing payments.');
  const counts = new Map();
  const input = entries.map((entry, i) => {
    if (
      !Array.isArray(entry) ||
      entry.length !== 5 ||
      !entry.every((v) => typeof v === 'string' && v.length <= 100)
    )
      invalid('Check statement row ' + (i + 2) + '.');
    const [id, raw, code, net, fee] = entry.map((v) => v.trim());
    const tender = method(raw);
    if (
      !/^[\p{L}\p{N}][\p{L}\p{N} _./:#-]{0,79}$/u.test(id) ||
      !tender ||
      code.toUpperCase() !== currency.currencyCode
    )
      invalid(
        'Check row ' +
          (i + 2) +
          '. Use a receipt number, Card or UPI and ' +
          currency.currencyCode +
          '.'
      );
    const key = id + '|' + tender;
    counts.set(key, (counts.get(key) || 0) + 1);
    try {
      const amount = minor(net, currency) + minor(fee, currency);
      if (!Number.isSafeInteger(amount)) throw Error();
      return { id, tender, key, amount };
    } catch {
      invalid(
        'Check net and fee amounts on row ' +
          (i + 2) +
          '. Use non-negative amounts in outlet precision.'
      );
    }
  });
  const sales = await req.db
    .collection('sales')
    .find(
      {
        license,
        branch_id,
        sales_id: { $in: [...new Set(input.map((r) => r.id))] },
        training: { $ne: true },
        is_training: { $ne: true },
        deleted: { $ne: true },
        is_deleted: { $ne: true },
      },
      {
        projection: {
          sales_id: 1,
          payment_status: 1,
          sale_process: 1,
          items_return: { $slice: 1 },
          items_return_total: 1,
          payment_pending: 1,
          paid_amount: 1,
          sales_total: 1,
          payment_mode: 1,
          multi_payment: 1,
          wallet_amount: 1,
          currencyCode: 1,
          currency_code: 1,
          currencyDigits: 1,
          currency: 1,
        },
      }
    )
    .limit(1001)
    .maxTimeMS(5000)
    .toArray();
  if (sales.length > 1000) invalid('Too many matching receipts. Check the receipt numbers.');
  const index = new Map();
  for (const sale of sales) index.set(sale.sales_id, index.has(sale.sales_id) ? null : sale);
  const fmt = (n) => fromMinor(n, currency).toFixed(currency.currencyDigits);
  let matched = 0,
    differences = 0;
  const rows = input.map(({ id, tender, key, amount }) => {
    const sale = index.get(id);
    const row = [id + ' · ' + tender, '—', fmt(amount)];
    if (counts.get(key) > 1) return [...row, 'Duplicate entry'];
    if (!sale) return [...row, sale === null ? 'Ambiguous receipt' : 'No receipt'];
    const metadata = policy(sale);
    if (
      (metadata.currencyCode && metadata.currencyCode !== currency.currencyCode) ||
      (sale.currencyDigits != null && sale.currencyDigits !== currency.currencyDigits)
    )
      return [...row, 'Check currency'];
    let expected;
    try {
      expected = captured(sale, tender, currency);
    } catch {
      expected = null;
    }
    if (expected === undefined) return [...row, 'Check method'];
    if (expected === null) return [...row, 'Review payment'];
    row[1] = fmt(expected);
    const delta = amount - expected;
    if (!delta) {
      matched++;
      return [...row, 'Matched'];
    }
    differences++;
    return [...row, (delta > 0 ? 'Over ' : 'Short ') + fmt(Math.abs(delta))];
  });
  await platform.audit(req, 'settlement_comparison', { rows: rows.length, matched, differences });
  return res.json({
    type: 'success',
    data: {
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      title: 'Settlement comparison · ' + currency.currencyCode,
      columns: ['Receipt / method', 'POS', 'Net + fee', 'Result'],
      rows,
      stats: [
        ['Matched', String(matched)],
        ['Differences', String(differences)],
        ['Needs review', String(rows.length - matched - differences)],
      ],
      note: 'Only uploaded receipts are checked. Deposits plus fees are compared with recorded card or UPI payments. Review refunds and unclear entries separately. No records changed.',
    },
  });
}

module.exports = { allowed, matches, compare };
