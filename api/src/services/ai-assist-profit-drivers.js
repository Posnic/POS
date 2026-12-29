'use strict';

const { toMinor, fromMinor } = require('../utils/currency');

function supported(text) {
  return !/\b(?:products?|items?|skus?|suppliers?|employees?|cashiers?|categories|customers?|branches|outlets|margins?|forecast\w*|predict\w*|next|schedule|send|email|edit|delete|refund|cancel|pay|record|create|tips?|how to|how can i)\b/i.test(
    text
  );
}

function matches(text) {
  return (
    supported(text) &&
    /\b(?:profits?|profitability|bottom line|earnings)\b/i.test(text) &&
    /\b(?:why|how (?:did|has|have|come)|explain|investigate|analyse|analyze|what (?:caused|drove|changed|happened))\b/i.test(
      text
    ) &&
    /\b(?:increas\w*|decreas\w*|declin\w*|dropp?\w*|chang\w*|shrank|shrink\w*|fall\w*|fell|rose|ris\w*|lower|higher|less|more|up|down|worse|better|grew|growing|lost|loss)\b/i.test(
      text
    )
  );
}

// All values originate in the same P&L aggregates as the financial summary.
// Revenue is already net of returns and excludes tax. Neither is deducted twice.
function explain(previous, current, gross) {
  const currency = current.currency;
  const digits = currency.currencyDigits;
  const reject = () => {
    throw Object.assign(
      new Error('Profit changes could not be reconciled. Check the financial report.'),
      { statusCode: 409 }
    );
  };
  const minor = (value) => {
    if (!Number.isFinite(value)) reject();
    let units;
    try {
      units = toMinor(value, currency);
    } catch {
      reject();
    }
    if (!Number.isSafeInteger(units) || fromMinor(units, currency) !== value) reject();
    return units;
  };
  const amount = (value) => {
    if (!Number.isSafeInteger(value)) reject();
    const displayed = fromMinor(value, currency);
    if (minor(displayed) !== value) reject();
    return displayed;
  };
  const fmt = (value) => amount(value).toFixed(digits);
  const metric = gross ? 'gross_profit' : 'net_profit';
  const name = gross ? 'Gross profit' : 'Net profit';
  const included = !gross && current.pl_includes_cashbook;
  const components = [
    ['Sales before tax', 'revenue', 1],
    ['Cost of goods sold', 'cogs', -1],
  ];
  if (!gross && (previous.damage_loss || current.damage_loss))
    components.push(['Damaged returns', 'damage_loss', -1]);
  if (included) components.push(['Operating expenses', 'expenses', -1]);
  // Checking the change alone would allow equal errors in both balances.
  for (const period of [previous, current]) {
    const expected = components.reduce(
      (sum, [, key, sign]) => sum + BigInt(minor(period[key])) * BigInt(sign),
      0n
    );
    if (expected !== BigInt(minor(period[metric]))) reject();
  }
  const rows = components.map(([label, key, sign]) => {
    const before = minor(previous[key]),
      after = minor(current[key]);
    return [label, amount(before), amount(after), amount((after - before) * sign)];
  });
  const before = minor(previous[metric]),
    after = minor(current[metric]),
    delta = after - before;
  if (
    !Number.isSafeInteger(delta) ||
    rows.reduce((sum, row) => sum + BigInt(minor(row[3])), 0n) !== BigInt(delta)
  )
    reject();
  const movement = (value, plural = false) =>
    value === 0
      ? (plural ? 'were' : 'was') + ' unchanged'
      : (value > 0 ? 'rose by ' : 'fell by ') + fmt(Math.abs(value));
  const sentence = name + ' ' + movement(delta) + ' (' + fmt(before) + ' to ' + fmt(after) + ').';
  const impacts = rows.map((r) => minor(r[3]));
  // The reconciliation lists profit impacts. A rising cost has a negative
  // impact on profit, but the amount spent must be shown as an increase.
  const costChange = Number(impacts.slice(1).reduce((sum, v) => sum - BigInt(v), 0n));
  const changed = rows.slice(1).filter((row) => row[3] !== 0);
  const label =
    changed.length === 1
      ? changed[0][0]
      : components.length > 2
        ? 'Combined costs'
        : 'Cost of goods sold';
  const sales = 'Sales before tax ' + movement(impacts[0], true) + '.';
  const costs = label + ' ' + movement(costChange, label !== 'Cost of goods sold') + '.';
  const details = [];
  if (changed.length > 1) {
    for (const [component, , , impact] of changed) {
      const change = -minor(impact);
      details.push(component + ' ' + (change > 0 ? '+' : '') + fmt(change));
    }
  }
  if (!included)
    details.push(
      gross
        ? 'Gross profit excludes operating expenses.'
        : 'This outlet excludes Cash Book expenses from net profit.'
    );
  if (!previous.bills || !current.bills)
    details.push(
      !previous.bills && !current.bills
        ? 'Neither period has recorded sales.'
        : 'No sales were recorded in the ' + (!previous.bills ? 'previous' : 'current') + ' period.'
    );
  const stats = [
    ['Previous ' + name.toLowerCase(), fmt(before)],
    ['Current ' + name.toLowerCase(), fmt(after)],
    ['Change', fmt(delta)],
  ];
  if (previous.revenue > 0 && current.revenue > 0) {
    // Round in basis points. Binary floating point can round 1.005% down.
    const margin = (row) => {
      const revenue = BigInt(minor(row.revenue)),
        profit = minor(row[metric]);
      const points = (BigInt(Math.abs(profit)) * 10000n + revenue / 2n) / revenue;
      return (
        (profit < 0 && points ? '-' : '') +
        String(points / 100n) +
        '.' +
        String(points % 100n).padStart(2, '0') +
        '%'
      );
    };
    stats.push([gross ? 'Gross margin' : 'Net margin', margin(previous) + ' → ' + margin(current)]);
  }
  const views = [
    {
      version: 1,
      title: 'Impact on ' + name.toLowerCase(),
      stats,
      chartColumn: 1,
      columns: ['Component', 'Profit impact (outlet currency)'],
      rows: rows.map((r) => [r[0], r[3]]),
      note: 'Positive bars increased profit. Negative bars reduced it. Sales exclude tax and already reflect returns.',
    },
    {
      version: 1,
      title: 'Reconciliation',
      layout: 'profitReconciliation',
      groupColumns: [1, 2],
      currencyDigits: digits,
      currency: currency.currencyCode || currency.currencySymbol || 'Outlet currency',
      columns: ['Component', 'Previous', 'Current', 'Impact'],
      rows: [...rows, [name, amount(before), amount(after), amount(delta)]],
    },
  ];
  return {
    answer: [sentence, sales + ' ' + costs, details.join(' · ')].filter(Boolean).join('\n'),
    source: 'Profit change by component',
    metrics: [],
    presentations: views,
  };
}
module.exports = { matches, supported, explain };
