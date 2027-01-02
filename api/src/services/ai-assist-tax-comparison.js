'use strict';

const clarification = require('./ai-assist-quote-clarification');
const money = require('../utils/currency');
const { priceBasket } = require('./ai-assist-cash-sales');

// Only explicit questions are simulations. Imperative edits must still use
// the catalog approval flow. Never pass an override into a checkout draft.
function parse(input, allowChoice = false) {
  const text = input
    .replace(/\s+/g, ' ')
    .replace(/^please /i, '')
    .replace(/ instead$/i, '')
    .replace(
      /^(?:what|how much) if (?:i|we) (?:give|apply|offer) (?:a )?(\d{1,3}(?:\.\d{1,2})?\s*(?:%|percent) (?:discount|off))$/i,
      'How much with $1'
    );
  if (
    /\b(?:sales?|bills?|orders?|receipts?|invoices?|purchases?|revenue|profit|collected|refunds?|yesterday|today|week|month|year|branch(?:es)?|outlets?|customers?|payments?|supplier|expenses?|transactions?)\b/i.test(
      text
    )
  )
    return;
  const hypothetical =
    /^what if (?:the price (?:of|for) (.+?) )?(?:already )?includes (?:tax|gst|vat)$/i.exec(text);
  const condition =
    /^(?:what if (?:the |its )?(?:tax|gst|vat)(?: rate)? (?:is|was|were)|how much if (?:i|we) change (?:its |the )?(?:tax|gst|vat)(?: rate)? to) (.+)$/i.exec(
      text
    );
  const price =
    /^(?:how much(?: (?:is|are|for) (.+?)| would (.+?) be)?|what would (.+?) cost|what would the price be|what(?:'s| is) (?:the |its )?price(?: (?:of|for) (.+?))?) (before|without|excluding|with|at|plus) (.+)$/i.exec(
      text
    );
  if (hypothetical)
    return {
      prompt: 'How much for ' + (hypothetical[1] || 'it') + ' including tax',
      scenario: { mode: 'inclusive' },
    };
  if (!condition && !price) return;
  const term = condition?.[1] || price[6];
  let scenario;
  if (price && /^(before|without|excluding)$/i.test(price[5])) {
    if (!/^(?:tax|gst|vat)$/i.test(term)) return;
    scenario = { mode: 'net' };
  } else if (condition && /^included$/i.test(term)) {
    scenario = { mode: 'inclusive' };
  } else {
    const rate = /^(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)(?: (gst|tax|vat|discount|off))?$/i.exec(
      term
    );
    if (!rate || Number(rate[1]) > 100) return;
    const discount = /^(?:discount|off)$/i.test(rate[2]);
    if (discount && condition) return;
    const mode = discount ? 'discount' : condition || rate[2] ? 'rate' : 'percent';
    if (!allowChoice && mode !== 'rate') return;
    scenario = { mode, rate: Number(rate[1]) };
  }
  // An unspecified bill discount applies to all quoted lines. Singular
  // references still require a selection when several products were quoted.
  let target = price?.slice(1, 5).find(Boolean) || (scenario.mode === 'discount' ? 'them' : 'it');
  if (/^(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(target))
    target += ' of them';
  return { prompt: 'How much for ' + target + ' including tax', scenario };
}

function suggestion(scenario, target) {
  if (scenario.mode === 'percent') return 'How much for ' + target + ' at ' + scenario.rate + '%?';
  if (scenario.mode === 'discount')
    return 'How much for ' + target + ' with ' + scenario.rate + '% off?';
  if (scenario.mode === 'inclusive') return 'What if the price of ' + target + ' includes tax?';
  return (
    'How much for ' +
    target +
    (scenario.mode === 'net' ? ' before tax' : ' with ' + scenario.rate + '% tax') +
    '?'
  );
}
function report(branch, lines, scenario, format, current) {
  const line = lines[0];
  if (lines.length > 1 && scenario.mode === 'discount')
    return clarification.percentage(branch, lines, scenario, current, format);
  if (lines.length !== 1)
    return {
      intent: 'price_estimate_help',
      answer: 'Which product should I compare? Give one name or SKU.',
    };

  if (scenario.mode === 'gross') return clarification.split(branch, scenario, line);
  if (['percent', 'discount'].includes(scenario.mode))
    return clarification.percentage(branch, line, scenario, current, format);
  const item = line.qty + ' × ' + line.item_name;
  const net = ({ tax, amount, currency }) =>
    format(
      money.fromMinor(money.toMinor(amount, currency) - money.toMinor(tax, currency), currency)
    );
  const row = (label, quote) => [
    label,
    net(quote),
    format(quote.tax),
    format(quote.header.salesTotalForDoc),
  ];
  const actual = row('Current ' + line.tax_value + '%', current);
  const rows = [actual];
  let answer =
    item + ' · ' + actual[1] + ' before tax.\nTax ' + actual[2] + ' · Total ' + actual[3] + '.';
  let rounded = current.header.roundOffForDoc;
  let title = 'Price before tax';
  if (scenario.mode !== 'net') {
    const rate = scenario.mode === 'rate' ? scenario.rate : line.tax_value;
    const type = scenario.mode === 'inclusive' ? 'inclusive' : line.tax_type;
    if (rate > 0 && !['inclusive', 'exclusive'].includes(type))
      return {
        intent: 'price_estimate_help',
        answer: 'Should the price include tax or have tax added on top?',
      };
    const alternative = priceBasket(branch, [{ ...line, tax_value: rate, tax_type: type }]);
    const label = rate + '% ' + (type === 'exclusive' ? 'added' : 'included');
    const result = row(label, alternative);
    rounded ||= alternative.header.roundOffForDoc;
    rows.push(result);
    answer = item + ' · ' + label + ' · ' + result[3] + '\nNow ' + actual[3] + '. Nothing changed.';
    title = 'Tax comparison';
  }
  return {
    intent: 'price_estimate',
    answer,
    summary: answer,
    presentation: {
      version: 1,
      title,
      layout: 'basketCheck',
      columns: ['Price', 'Before tax', 'Tax', 'Total'],
      rows,
      stats: [],
      ...(rounded ? { note: 'Totals include outlet rounding.' } : {}),
    },
  };
}
module.exports = { parse, report, suggestion };
