'use strict';
const money = require('../utils/currency');
const platform = require('./ask-posnic-platform.service');
const { priceBasket } = require('./ai-assist-cash-sales');
const { computeLineTax } = require('./tax-engine');

function included(text) {
  // Normalize a gross amount before product lookup. The existing calculator
  // still checks outlet currency, precision and the applicable rate.
  const amount =
    /^what if (₹|rs\.?|inr)?\s*(\d{1,10}(?:\.\d{1,4})?) (?:already )?includes (?:(\d{1,3}(?:\.\d{1,2})?)\s*% )?(?:tax|gst|vat)$/i.exec(
      text
    );
  const m =
    amount ||
    /^how much (?:is )?(?:tax|gst|vat) (?:is )?(?:included )?in (₹|rs\.?|inr)?\s*(\d{1,10}(?:\.\d{1,4})?)(?: (?:including|incl\.?) (?:tax|gst|vat))?(?: (?:at|with) (\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)(?: (?:gst|tax|vat))?)?$/i.exec(
      text
    );
  if (!m) return;
  return {
    mode: 'gross',
    amount: m[2],
    currency: m[1] ? 'INR' : undefined,
    rate: m[3] === undefined ? undefined : Number(m[3]),
  };
}
const help = (answer) => ({ intent: 'price_estimate_help', answer });

async function request(req, text) {
  const gross = included(text);
  if (gross) return { prompt: 'How much for it including tax', scenario: gross };
  const choice =
    /^(?:compare )?(?:(\d{1,3}(?:\.\d{1,2})?)% )?(?:as )?(tax|gst|vat|discount)$/i.exec(text);
  const reply = /^(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)(?: (?:tax|gst|vat))?$/i.exec(text);
  if (!req.assistAccess.cloud || !req.body.conversation_id || (!choice && !reply)) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const pending = previous?.basket_context;
  if (
    previous?.intent !== 'price_estimate_help' ||
    pending?.branch !== String(req.tenantContext.branchId)
  )
    return;
  if (reply && pending.gross && Number(reply[1]) <= 100)
    return {
      prompt: 'How much for it including tax',
      scenario: { ...pending.gross, rate: Number(reply[1]) },
    };
  if (!choice || !pending.percentage) return;
  const { id, qty, rate } = pending.percentage;
  if (
    !/^[a-f0-9]{24}$/.test(id) ||
    !Number.isFinite(qty) ||
    qty <= 0 ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > 100 ||
    (choice[1] && Number(choice[1]) !== rate)
  )
    return;
  return {
    resume: { kind: 'price', lines: qty + ' x @item:' + id },
    scenario: { mode: choice[2].toLowerCase() === 'discount' ? 'discount' : 'rate', rate },
  };
}

function split(branch, scenario, line) {
  // The amount is already gross. Use line tax only, without applying a
  // checkout discount or rounding the whole bill to a cash denomination.
  const { currency } = priceBasket(branch, []);
  const label = currency.currencyCode || branch.currency || '';
  if (scenario.currency && label !== scenario.currency)
    return help('Use an amount in the current outlet currency.');
  const gross = Number(scenario.amount);
  if (money.fromMinor(money.toMinor(gross, currency), currency) !== gross)
    return help('Use the number of decimal places supported by this outlet.');
  const rate = scenario.rate ?? line?.tax_value;
  if (rate !== undefined && rate > 100) return help('Use a tax rate between 0% and 100%.');
  if (rate === undefined)
    return {
      ...help(
        'What tax rate is included in ' + label + ' ' + scenario.amount + '? Enter a percentage.'
      ),
      awaitRate: true,
    };
  const { taxForItem } = computeLineTax({
    currencyFactor: currency.factor,
    itemAmount: gross,
    sellingPrice: gross,
    itemQuantity: 1,
    itemTax: rate,
    taxType: 'inclusive',
  });
  const format = (minor) =>
    [label, money.fromMinor(minor, currency).toFixed(currency.currencyDigits)]
      .filter(Boolean)
      .join(' ');
  const total = money.toMinor(gross, currency),
    tax = money.toMinor(taxForItem, currency);
  const source = scenario.rate === undefined ? line.item_name + ' · ' : '';
  const answer =
    source +
    'At ' +
    rate +
    '%, ' +
    format(total) +
    ' includes ' +
    format(tax) +
    ' tax.\nBefore tax ' +
    format(total - tax) +
    '.';
  return {
    intent: 'price_estimate',
    answer,
    summary: answer,
    presentation: {
      version: 1,
      title: 'Included tax',
      layout: 'basketCheck',
      columns: ['Rate', 'Before tax', 'Tax', 'Total'],
      rows: [[rate + '%', format(total - tax), format(tax), format(total)]],
      stats: [],
    },
  };
}

function percentage(branch, line, scenario, current, format) {
  const { rate } = scenario;
  const lines = Array.isArray(line) ? line : [line];
  const item = lines.length > 1 ? lines.length + ' lines' : line.qty + ' × ' + line.item_name;
  if (scenario.mode === 'percent') {
    return {
      ...help(item + ' · Does ' + rate + '% mean tax or a discount?'),
      suggestions: ['Compare ' + rate + '% as tax', 'Compare ' + rate + '% as discount'],
    };
  }
  const { header } = priceBasket(branch, lines, rate);
  const total = format(header.salesTotalForDoc);
  const saved = format(header.salesExtraDiscount);
  const answer =
    item +
    ' · ' +
    rate +
    '% off would total ' +
    total +
    '.\nDiscount ' +
    saved +
    '. Nothing changed.';
  return {
    intent: 'price_estimate',
    answer,
    summary: answer,
    presentation: {
      version: 1,
      title: 'Bill discount preview',
      layout: 'basketCheck',
      columns: ['Price', 'Discount', 'Rounding', 'Total'],
      rows: [
        [
          'Current',
          format(0),
          format(current.header.roundOffForDoc),
          format(current.header.salesTotalForDoc),
        ],
        [rate + '% off', saved, format(header.roundOffForDoc), total],
      ],
      stats: [],
      note: 'Bill discount calculated after item tax.',
    },
  };
}
module.exports = { request, split, percentage };
