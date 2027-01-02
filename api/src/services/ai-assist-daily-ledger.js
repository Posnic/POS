'use strict';
const moment = require('moment-timezone');
const { policy } = require('../utils/currency');
const { decimal, format } = require('./ai-assist-stock-value');

function dailyWindow(model, range) {
  const zone = model.timeZone;
  if (!model.branchId || !model.licenseId || !moment.tz.zone(zone))
    throw Error('Missing outlet context.');
  const start = new Date(range.start_date),
    end = new Date(Math.min(+new Date(range.end_date), Date.now()));
  const day = moment(start).tz(zone).startOf('day');
  if (
    range.start_date == null ||
    !Number.isFinite(+start) ||
    !Number.isFinite(+end) ||
    end < start ||
    moment(end).tz(zone).diff(day, 'days') >= 93
  )
    return { error: 'Choose a period of up to 93 days ending today or earlier.' };
  const totals = new Map();
  for (; day.valueOf() <= +end; day.add(1, 'day'))
    totals.set(day.format('YYYY-MM-DD'), { amount: 0n, count: 0 });
  return { start, end, zone, totals };
}

// Reject fractional minor units rather than rounding an inconsistent snapshot.
function units(value, digits) {
  const fixed = decimal(value, digits);
  if (!fixed || fixed.units < 0n) return null;
  return (fixed.units * 10n ** BigInt(digits)) / fixed.divisor;
}

const currencyProjection = Object.freeze({
  currency: 1,
  currencyCode: 1,
  currencyDigits: 1,
  currency_code: 1,
  currency_digits: 1,
  currency_text: 1,
  currency_type: 1,
});
function recordedCurrency(sale, branch) {
  const home = policy(branch);
  const saved = policy(sale);
  const code = saved.currencyCode || home.currencyCode;
  if (
    !code ||
    [sale.currencyCode, sale.currency_code].some((v) => v != null && v !== code) ||
    [sale.currencyDigits, sale.currency_digits].some((v) => v != null && v !== saved.currencyDigits)
  )
    return null;
  return policy({
    currencyCode: code,
    currencyDigits:
      sale.currencyDigits ??
      sale.currency_digits ??
      (code === home.currencyCode ? home.currencyDigits : undefined),
  });
}

function series(totals, digits) {
  return Array.from(totals, ([date, row]) => [date, Number(format(row.amount, digits)), row.count]);
}

module.exports = { currencyProjection, dailyWindow, units, recordedCurrency, series };
