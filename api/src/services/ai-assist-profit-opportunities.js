'use strict';

const { moduleAccessAllowed } = require('../utils/access-resolver');
const { policy } = require('../utils/currency');
const { decimal, format } = require('./ai-assist-stock-value');
const intent = 'profit_opportunities';

function allowed(user) {
  return (
    require('./ai-assist-business-review').allowed(user) &&
    user.access?.report?.read === true &&
    moduleAccessAllowed(user, 'item', 'read')
  );
}
function matches(text) {
  if (/\b(?:why|explain)\b/i.test(text)) return false;
  return (
    /\b(?:profits?|profitability|margins?|earnings|bottom line|make more money|earn more)\b/i.test(
      text
    ) &&
    /\b(?:without|no|zero|same|flat|fixed|keep|avoid|don.t|do not|at current)\b/i.test(text) &&
    /\b(?:spend\w*|expenses?|costs?|outlay|overheads?|budget|invest\w*|money)\b/i.test(text) &&
    /\b(?:improv\w*|boost\w*|increas\w*|rais\w*|lift\w*|opportunit\w*|more|grow\w*|higher|optimi[sz]\w*|maximi[sz]\w*|recommend\w*|tips?|ways?)\b/i.test(
      text
    )
  );
}
function supported(text) {
  return !/\b(?:branches|outlets|across|cashier|employees?|supplier|customers?|only|except|excluding|forecast|predict|next|apply|edit|change prices|update|send|email|schedule|automatically|all time|quarter|category|sku|named|brand|by branch|by store|by outlet)\b|[%₹$]/i.test(
    text
  );
}

// Convert Decimal128 sums to display precision without binary floating-point rounding.
function money(value, digits) {
  const d = decimal(value, 12);
  if (!d) return null;
  const abs = d.units < 0n ? -d.units : d.units;
  const rounded = (abs * 10n ** BigInt(digits) * 2n + d.divisor) / (2n * d.divisor);
  return rounded > BigInt(Number.MAX_SAFE_INTEGER)
    ? null
    : (d.units < 0n ? -1 : 1) * Number(format(rounded, digits));
}

async function rank(groups, outlet, period) {
  const currencies = new Map();
  for await (const row of groups) {
    const code = row._id.code || outlet.currencyCode;
    const digits = policy({
      currencyCode: code,
      currencyDigits:
        row.digits ?? (code === outlet.currencyCode ? outlet.currencyDigits : undefined),
    }).currencyDigits;
    if (!currencies.has(code))
      currencies.set(code, { rows: [], excluded: 0, count: 0, positive: null, digits: null });
    const group = currencies.get(code);
    const name = String(row.label || row._id.id);
    const gross = money(row.gross, digits),
      gap = money(row.gap, digits);
    if (
      !row.complete ||
      (group.digits !== null && digits !== group.digits) ||
      gross === null ||
      gap === null ||
      !Number.isFinite(Number(row.exposed))
    ) {
      group.excluded++;
      continue;
    }
    group.digits = digits;
    if (gross > 0 && (!group.positive || gross > group.positive.gross))
      group.positive = { name, gross };
    if (gap <= 0) continue;
    group.count++;
    if (group.rows.length < 500)
      group.rows.push([
        name,
        Number(row.exposed),
        row.lines,
        gross,
        gap,
        gross < 0 ? 'Check costs and price floor' : 'Review exceptions and discounts',
      ]);
  }
  const presentations = [],
    summary = [];
  for (const [currency, g] of currencies) {
    const { rows, positive, digits, excluded, count } = g;
    const moneyLabel = (n) => currency + ' ' + n.toFixed(digits);
    if (rows.length) {
      const [name, units, , , gap] = rows[0];
      summary.push(
        name +
          ' · ' +
          moneyLabel(gap) +
          ' below cost across ' +
          units +
          (units === 1 ? ' unit.' : ' units.') +
          ' Check purchase costs, price overrides and discounts.'
      );
    } else summary.push('No verified below-cost lines in ' + currency + '.');
    if (positive)
      summary.push(
        positive.name +
          ' earned ' +
          moneyLabel(positive.gross) +
          ' in gross profit. If stocked, give it a visible spot or suggest it at checkout.'
      );
    if (excluded)
      summary.push(
        excluded +
          ' product group' +
          (excluded === 1 ? ' was' : 's were') +
          ' excluded in ' +
          currency +
          ' because records were incomplete or inconsistent.'
      );
    if (rows.length)
      presentations.push({
        version: 1,
        title: 'Below-cost sales · ' + currency,
        currency,
        currencyDigits: digits,
        columns: [
          'Product',
          'Units below cost',
          'Sale lines',
          'Overall gross profit',
          'Shortfall',
          'Next step',
        ],
        rows,
        layout: 'visitHistory',
        ...(rows.length > 10 ? { paginate: true } : { chartColumn: 4 }),
        note:
          'Showing ' +
          rows.length +
          ' of ' +
          count +
          ' products. Shortfall counts only lines below cost. Overall gross profit includes profitable lines. Check any free samples or intentional clearance first.',
      });
  }
  return {
    source: 'Recorded product sales and costs',
    metrics: [],
    presentations,
    answer:
      'Profit review · ' +
      period.replace(/_/g, ' ') +
      '\n' +
      (summary.join('\n') || 'No qualifying sales were recorded.') +
      '\nAmounts exclude tax. Shortfalls are historical. Future gains depend on demand. No prices or orders changed.',
    suggestions: presentations.length ? ['Suggest prices for a 25% margin', 'Show low stock'] : [],
  };
}
module.exports = { intent, allowed, matches, supported, rank };
