'use strict';

const money = require('../utils/currency');
const { reportableSales } = require('../helpers/reportable-sales');
const suppliers = require('./ai-assist-supplier-balances');
const spending = require('./ai-assist-spending');

function allowed(req, prefs) {
  return (
    req.user?.access?.sales?.read === true &&
    req.user.access.receiving?.read !== false &&
    spending.allowed(req) &&
    suppliers.canRead(req, prefs)
  );
}

function check(ok) {
  if (!ok) throw new RangeError('Unreconciled settlement');
}

// Rebuild the original paid amount from the balance transitions. Only commit
// the entries to the statement after the entire history has reconciled.
function movements(source, doc, currency) {
  function minor(value) {
    check(
      ['string', 'number'].includes(typeof value) && /^\d+(\.\d+)?$/.test(String(value).trim())
    );
    const n = money.toMinor(value, currency);
    check(Number.isSafeInteger(n) && money.fromMinor(n, currency) === Number(value));
    return n;
  }
  check(doc.date instanceof Date && Number.isFinite(+doc.date));
  if (source === 'expenses') {
    const kind = String(doc.type || 'debit').toLowerCase();
    check(['credit', 'debit'].includes(kind));
    return [[doc.date, kind === 'credit' ? 2 : 3, minor(doc.amount)]];
  }
  check(
    (doc.items_return == null || (Array.isArray(doc.items_return) && !doc.items_return.length)) &&
      !['PartialReturn', 'FullReturn'].includes(doc.sale_process || doc.receiving_status)
  );
  const entries = [];
  let last = doc.date;
  const seen = new Set();
  function record(date, index, value) {
    check(date instanceof Date && date >= last && value >= 0);
    last = date;
    entries.push([date, index, value]);
  }
  if (source === 'sales') {
    check(!doc.invoice_payment_pending);
    const total = minor(doc.sales_total);
    const status = String(doc.payment_status).toLowerCase();
    check(['paid', 'unpaid', 'partialy paid', 'partially paid'].includes(status));
    const due =
      status === 'paid'
        ? 0
        : status === 'unpaid'
          ? total
          : doc.payment_pending != null
            ? minor(doc.payment_pending)
            : total - minor(doc.partial_balance);
    check(
      due >= 0 &&
        due <= total &&
        (doc.payment_pending == null || minor(doc.payment_pending) === due)
    );
    const receipts = doc.invoice_payment_receipts ?? [];
    check(Array.isArray(receipts));
    const opening = receipts.length ? minor(receipts[0]?.previous) : due;
    check(opening <= total);
    let balance = opening;
    for (const event of receipts) {
      check(event?.requestId && !seen.has(event.requestId) && minor(event.previous) === balance);
      seen.add(event.requestId);
      const amount = minor(event.amount);
      balance -= amount;
      check(balance === minor(event.balance));
      record(event.date, 0, amount);
    }
    // Invoice collections can also increment wallet_amount. Do not add it
    // again, or infer an external collection from a wallet redemption.
    const wallet = minor(doc.wallet_amount ?? 0);
    check(balance === due && (!wallet || wallet === opening - due));
    entries.push([doc.date, 0, total - opening]);
  } else {
    const history = doc.payment_history ?? [];
    check(Array.isArray(history) && history.every((entry) => entry));
    const bill = suppliers.reconcile(doc, currency);
    check(bill);
    let paid = history.length ? minor(history[0]?.previous_paid) : bill.paid;
    entries.push([doc.date, 1, paid]);
    for (const event of history) {
      check(minor(event?.previous_paid) === paid);
      const next = minor(event.paid);
      record(event.at, 1, next - paid);
      paid = next;
    }
    check(paid === bill.paid);
  }
  return entries;
}

async function read(req, prefs, period, range) {
  const { branchId: branch_id, licenseId: license } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branch_id, license });
  if (!branch || !allowed(req, prefs))
    throw Object.assign(new Error('Cash flow unavailable.'), { statusCode: 403 });
  const window = { $gte: new Date(range.start_date), $lte: new Date(range.end_date) };
  const scope = {
    branch_id,
    license,
    training: { $ne: true },
    is_training: { $ne: true },
    deleted: { $ne: true },
    is_deleted: { $ne: true },
  };
  const queries = {
    sales: {
      ...reportableSales(['Add', 'Edit', 'PartialReturn', 'FullReturn']),
      $or: [
        { date: window },
        { 'invoice_payment_receipts.date': window },
        { 'items_return.returnArray.returnDate': window },
      ],
    },
    receivings: {
      receiving_status: { $in: ['Received', 'Open', 'Partial', 'PartialReturn', 'FullReturn'] },
      status: { $nin: ['cancelled', 'draft', 'void'] },
      $or: [
        { date: window },
        { 'payment_history.at': window },
        { 'items_return.returnArray.returnDate': window },
      ],
    },
    expenses: { date: window },
  };
  const groups = new Map();
  let skipped = 0;
  for (const [source, filter] of Object.entries(queries)) {
    const records = req.db
      .collection(source)
      .find({ ...scope, ...filter }, { projection: { items: 0 } })
      .maxTimeMS(15000);
    for await (const doc of records) {
      const currency = money.policy(doc.currencyCode || doc.currency_code ? doc : branch);
      const code = currency.currencyCode || currency.currencySymbol || 'Outlet currency';
      const digits = currency.currencyDigits;
      const key = code + '/' + digits;
      const group = groups.get(key) || { code, digits, sums: [0n, 0n, 0n, 0n] };
      try {
        for (const [date, index, amount] of movements(source, doc, currency)) {
          if (date >= window.$gte && date <= window.$lte) group.sums[index] += BigInt(amount);
        }
        groups.set(key, group);
      } catch (error) {
        if (!(
          error instanceof RangeError ||
          error.message === 'Invalid amount' ||
          error.message === 'Invalid precision'
        ))
          throw error;
        skipped++;
      }
    }
  }
  const presentations = [],
    summaries = [],
    rows = [];
  const warning = skipped
    ? 'Excluded ' +
      skipped +
      (skipped === 1 ? ' record' : ' records') +
      ' with returns, unsettled or inconsistent payment details. Totals are partial.'
    : '';
  for (const { code, digits, sums } of groups.values()) {
    const fmt = (value) => {
      const s = String(value < 0n ? -value : value).padStart(digits + 1, '0');
      return (value < 0n ? '-' : '') + (digits ? s.slice(0, -digits) + '.' + s.slice(-digits) : s);
    };
    const [sales, suppliersPaid, credit, debit] = sums;
    const incoming = sales + credit,
      outgoing = suppliersPaid + debit;
    if (sums.some((value) => value !== 0n))
      rows.push([code, ...sums.map(fmt), fmt(incoming), fmt(outgoing), fmt(incoming - outgoing)]);
    summaries.push(code + ' ' + fmt(incoming - outgoing));
    presentations.push({
      version: 1,
      layout: 'visitHistory',
      paginate: true,
      title: 'Operating cash flow · ' + code,
      stats: [
        ['Net flow', fmt(incoming - outgoing)],
        ['Money in', fmt(incoming)],
        ['Money out', fmt(outgoing)],
      ],
      columns: ['Source', 'In', 'Out'],
      rows: [
        ['Sales collections', fmt(sales), '—'],
        ['Supplier payments', '—', fmt(suppliersPaid)],
        ['Cash Book credits', fmt(credit), '—'],
        ['Cash Book debits', '—', fmt(debit)],
      ],
      note:
        'All tenders by recorded payment date. Excludes financing and investing outside these records. Check for duplicate manual Cash Book entries. ' +
        warning,
    });
  }
  const label = period.replace(/_/g, ' ');
  return {
    answer:
      (summaries.length
        ? 'Net recorded operating flow for ' + label + ' was ' + summaries.join(', ') + '.'
        : 'No reconciled movements found for ' + label + '.') + (warning ? ' ' + warning : ''),
    ...(!skipped && rows.length && window.$lte - window.$gte <= 366 * 86400000
      ? {
          flow_export: signature(req, window.$gte, window.$lte, rows),
          flow_rows: rows,
        }
      : {}),
    ...(presentations.length === 1 ? { presentation: presentations[0] } : { presentations }),
    metrics: [],
    source: 'Sales, supplier payments and Cash Book',
  };
}
function signature(req, start, end, rows) {
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  const { licenseId, branchId, timeZone } = req.tenantContext;
  return require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([licenseId, branchId, timeZone, start, end, rows]))
    .digest('hex');
}

async function checkExport(req, res) {
  const { report_branch, from, to, check } = req.body || {};
  const platform = require('./ask-posnic-platform.service');
  const prefs = await platform.getPreferences(req);
  if (
    !req.assistAccess?.cloud ||
    report_branch !== String(req.tenantContext.branchId) ||
    !allowed(req, prefs) ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    return res
      .status(403)
      .json({ type: 'error', message: 'Cash flow access at the original outlet is required.' });
  const valid = (s) =>
    typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
  if (
    !valid(from) ||
    !valid(to) ||
    Date.parse(from) > Date.parse(to) ||
    Date.parse(to) - Date.parse(from) > 366 * 86400000 ||
    typeof check !== 'string' ||
    !/^[a-f0-9]{64}$/.test(check)
  )
    return res.status(400).json({ type: 'error', message: 'Request a new cash flow statement.' });
  const result = await read(req, prefs, 'selected dates', { start_date: from, end_date: to });
  if (result.flow_export !== check)
    return res
      .status(409)
      .json({ type: 'error', message: 'Cash flow changed. Run the report again.' });
  return res.json({ type: 'success', data: { check, rows: result.flow_rows } });
}

module.exports = { allowed, read, checkExport };
