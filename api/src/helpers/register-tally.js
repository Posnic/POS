'use strict';

const { toMinor, fromMinor, snapshot } = require('../utils/currency');

function tender(value) {
  const label = String(value || '')
    .trim()
    .toLowerCase();
  const key = label.replace(/[ -]/g, '');
  if (!key) throw Error('Missing tender');
  if (['creditcard', 'debitcard'].includes(key)) return 'card';
  // Preserve custom tender labels in the manual register's payment rows.
  return ['cash', 'card', 'upi', 'multi', 'multipayment', 'split'].includes(key) ? key : label;
}

// Historical postings can omit a unit. Never let conflicting aliases
// override the explicit unit on the original receipt.
function matchesReceiptUnit(row, money) {
  return (
    [row.currencyCode, row.currency_code].every(
      (code) => code == null || code === money.currencyCode
    ) &&
    [row.currencyDigits, row.currency_digits].every(
      (digits) => digits == null || digits === money.currencyDigits
    )
  );
}

// Amounts remain signed integer minor units until display or persistence.
function tally(session, money, { exact = false } = {}) {
  const amount = (value) => {
    if (!['number', 'string'].includes(typeof value)) throw Error('Invalid amount');
    const units = toMinor(value, money);
    // Receipt reconciliation needs agreement before rounding, including
    // decimal strings whose last digits would disappear in Number().
    if (exact) {
      if (typeof value === 'string') {
        const decimal = /^[+-]?\d+(?:\.(\d+))?$/.exec(value.trim());
        if (!decimal || /[1-9]/.test((decimal[1] || '').slice(money.currencyDigits)))
          throw Error('Invalid receipt precision');
      }
      if (fromMinor(units, money) !== Number(value)) throw Error('Invalid receipt amount');
    }
    return units;
  };
  const totals = new Map();
  function add(key, value) {
    const sum = (totals.get(key) || 0) + value;
    if (!Number.isSafeInteger(sum)) throw Error('Overflow');
    totals.set(key, sum);
  }
  for (const entry of session.register_sales || []) {
    let split = entry.multi_payment;
    if (typeof split === 'string' && split) split = JSON.parse(split);
    if (entry.currencyCode && money.currencyCode && entry.currencyCode !== money.currencyCode)
      throw Error('Currency mismatch');
    if (entry.currencyDigits != null && entry.currencyDigits !== money.currencyDigits)
      throw Error('Precision mismatch');
    if (Array.isArray(split) && !split.length) split = null;
    if (split && (typeof split !== 'object' || Array.isArray(split))) throw Error('Invalid split');
    if (split && Object.keys(split).length) {
      let sum = 0n;
      for (const [method, value] of Object.entries(split)) {
        const units = amount(value);
        sum += BigInt(units);
        add(tender(method), units);
      }
      if (entry.register_amount != null && sum !== BigInt(amount(entry.register_amount)))
        throw Error('Split mismatch');
    } else {
      const key = tender(entry.register_paymentmode || entry.payment_mode);
      if (['multi', 'multipayment', 'split'].includes(key)) throw Error('Missing split');
      add(key, amount(entry.register_amount));
    }
    // Fully unpaid orders already post their whole amount as Pending.
    // Partial sales post just the received tender and a separate balance.
    if (entry.register_pending != null) {
      const remaining = amount(entry.register_pending);
      if (remaining < 0) throw Error('Invalid pending balance');
      if (remaining > 0) add('pending', remaining);
    }
  }
  for (const receipt of session.invoice_collections || [])
    add(tender(receipt.method), amount(receipt.amount));
  add('cash', amount(session.opening_float ?? 0));
  for (const move of movements(session)) {
    add('cash', amount(move.cashin_amount ?? 0));
    add('cash', -amount(move.cashout_amount ?? 0));
  }
  return totals;
}

// The detail report and reprint share the close snapshot. Historical shifts
// without tender snapshots retain their stored cash figures when available.
function reconciliation(session) {
  const money = snapshot(session);
  const units = (value) => toMinor(value, money);
  const major = (value) => fromMinor(value, money);
  const totals = Array.isArray(session.closing_tenders)
    ? new Map(session.closing_tenders.map((row) => [tender(row.method), units(row.amount)]))
    : tally(session, money);
  if (session.closing_expected != null) totals.set('cash', units(session.closing_expected));
  const counts = new Map();
  for (const row of session.countedAmount || []) {
    if (row.value != null) counts.set(tender(row.paymenttype), units(row.value));
  }
  if (session.closing_counted !== undefined) {
    if (session.closing_counted === null) counts.delete('cash');
    else counts.set('cash', units(session.closing_counted));
  }
  const pending = totals.get('pending') || 0;
  totals.delete('pending');
  const rows = [];
  for (const method of new Set([...totals.keys(), ...counts.keys()])) {
    const expected = totals.get(method) || 0;
    const counted = counts.get(method);
    rows.push({
      method,
      expected: major(expected),
      counted: counted == null ? null : major(counted),
      difference: counted == null ? null : major(counted - expected),
    });
  }
  const moves = movements(session);
  const cashIn = moves.reduce((sum, move) => sum + units(move.cashin_amount ?? 0), 0);
  const cashOut = moves.reduce((sum, move) => sum + units(move.cashout_amount ?? 0), 0);
  const net =
    [...totals.values()].reduce((sum, amount) => sum + amount, 0) -
    units(session.opening_float ?? 0) -
    cashIn +
    cashOut;
  const collections = (session.invoice_collections || []).reduce(
    (sum, row) => sum + units(row.amount),
    0
  );
  const sales = session.register_sales || [];
  const prior = sales.reduce((sum, sale) => sum + units(sale.prior_register_total ?? 0), 0);
  const refunds = sales.reduce((sum, sale) => sum + units(sale.registerItems_return_total ?? 0), 0);
  return {
    rows,
    digits: money.currencyDigits,
    cashIn: major(cashIn),
    cashOut: major(cashOut),
    net: major(net),
    received: major(net + refunds),
    refunds: major(refunds),
    total: major(net + pending - collections - prior),
    ...(prior ? { previouslyBilled: major(prior) } : {}),
    ...(collections ? { collections: major(collections) } : {}),
    transactions: sales.length,
  };
}

function movements(session) {
  // A detailed journal supersedes the old aggregate fields, including when empty.
  if (session.cashInOutDetail != null) return session.cashInOutDetail;
  if (session.cashin_amount == null && session.cashout_amount == null) return [];
  return [
    {
      legacy_summary: true,
      cashin_amount: session.cashin_amount ?? 0,
      cashout_amount: session.cashout_amount ?? 0,
    },
  ];
}

// Each close contributes its own cash snapshot. Never allocate a split invoice
// twice or turn a shift without a count into a zero count in a range report.
function rangeSummary(sessions) {
  if (!sessions.length) return { common_details: {}, cash_details: [], sale_details: [] };
  const money = snapshot(sessions[0]);
  const units = (value) => toMinor(value, money);
  const major = (value) => fromMinor(value, money);
  let expected = 0,
    counted = 0,
    opening = 0,
    cashIn = 0,
    cashOut = 0,
    collections = 0,
    billed = 0,
    transactions = 0,
    refunds = 0;
  // An earlier shift keeps its original pending line for reprints. In
  // a range containing both shifts, count only the remaining balance.
  const settled = new Set();
  for (const session of sessions) {
    for (const entry of session.register_sales || []) {
      const id = entry.sales_id || entry.sale_id;
      if (id && entry.prior_register_total != null) settled.add(String(id));
    }
  }
  const amounts = new Map();
  const add = (method, value) => amounts.set(method, (amounts.get(method) ?? 0) + value);
  for (const session of sessions) {
    const currency = snapshot(session);
    if (
      currency.currencyDigits !== money.currencyDigits ||
      currency.currencyCode !== money.currencyCode
    )
      throw Error('Currency mismatch');
    const summary = reconciliation(session);
    const cash = summary.rows.find((row) => row.method === 'cash');
    expected += units(cash.expected);
    if (cash.counted == null) counted = null;
    else if (counted !== null) counted += units(cash.counted);
    opening += units(session.opening_float);
    cashIn += units(summary.cashIn);
    cashOut += units(summary.cashOut);
    refunds += units(summary.refunds);
    transactions += summary.transactions;
    for (const row of summary.rows) add(row.method, units(row.expected));
    collections += units(summary.collections || 0);
    billed += units(summary.total);
    let pending =
      units(summary.total) -
      units(summary.net) +
      units(summary.collections || 0) +
      units(summary.previouslyBilled || 0);
    if (settled.size) {
      for (const row of session.register_sales || []) {
        if (
          row.register_paymentmode === 'Pending' &&
          settled.has(String(row.sales_id || row.sale_id))
        )
          pending -= units(row.register_amount);
      }
    }
    add('pending', pending);
  }
  add('cash', -opening - cashIn + cashOut);
  const labels = { cash: 'Cash', card: 'CreditCard', cheque: 'Cheque', pending: 'Pending' };
  return {
    common_details: {
      billedTotal: major(billed),
      opening_float: major(opening),
      expected_cash: major(expected),
      counted_amount: counted === null ? null : major(counted),
      difference: counted === null ? null : major(counted - expected),
      ...(collections ? { collections: major(collections) } : {}),
      transactions,
      refunds: major(refunds),
      digits: money.currencyDigits,
    },
    cash_details: [{ cashin_amount: major(cashIn), cashout_amount: major(cashOut) }],
    sale_details: Array.from(amounts, ([method, value]) => ({
      payment_mode: Object.hasOwn(labels, method) ? labels[method] : method,
      sale_total: major(value),
    })),
  };
}

module.exports = { matchesReceiptUnit, tender, tally, movements, reconciliation, rangeSummary };
