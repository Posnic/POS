'use strict';

const { toMinor } = require('../utils/currency');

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

// Amounts remain signed integer minor units until display or persistence.
function tally(session, money) {
  const amount = (value) => {
    if (!['number', 'string'].includes(typeof value)) throw Error('Invalid amount');
    return toMinor(value, money);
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
      const key = tender(entry.register_paymentmode);
      if (['multi', 'multipayment', 'split'].includes(key)) throw Error('Missing split');
      add(key, amount(entry.register_amount));
    }
  }
  add('cash', amount(session.opening_float ?? 0));
  for (const move of session.cashInOutDetail || []) {
    add('cash', amount(move.cashin_amount ?? 0));
    add('cash', -amount(move.cashout_amount ?? 0));
  }
  return totals;
}

module.exports = { tender, tally };
