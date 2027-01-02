'use strict';

const { decimal, format } = require('./ai-assist-stock-value');
const { policy } = require('../utils/currency');
const { reportQuantity } = require('./ai-assist-largest-bill');
const { expiryFilter } = require('./ai-assist-inventory-chat');
const intent = 'expiry_pricing';
const advice =
  /\b(?:discounts?|mark[ -]?downs?|mark down|lower (?:our |the )?prices?|price cuts?|reduce (?:our |the )?prices?|money off|offers?|clearance|promotions?)\b/i;
const dated = /\b(?:expir(?:e[ds]?|y|ing|ation)|best[ -]before|use[ -]by|sell[ -]by|shelf life)\b/i;
// First recognize the entire percentage expression, including invalid values.
const floorPattern = /(\d+(?:[.,]\d+)?)\s*(?:%|percent)\s*(?:gross |profit )?margin\b/i;
const followFloor =
  /^(?:(?:what about|how about|try|keep|use|at|a|with) )*[\d.,+\-−\u2013\u2014\s]+(?:(?:to|e)\s*[\d.]+ *)?(?:%|percent) (?:gross |profit )?margin[?.!]*$/i;

function request(text, prior, period, branchId) {
  // Coupon dates describe the offer itself, independently of stock shelf life.
  if (
    /\b(?:coupons?|vouchers?|promo codes?)\b/i.test(text) ||
    /\b(?:expired|expiring|lapsed)\s+(?:offers?|discounts?|promotions?)\b/i.test(text) ||
    /\b(?:offers?|discounts?|promotions?)\s+(?:that\s+)?(?:expire[ds]?|expiring)\b/i.test(text)
  )
    return;
  const same =
    prior?.scope?.branch_id === String(branchId) &&
    [intent, 'expiry_report'].includes(prior?.intent);
  const floor = floorPattern.exec(text);
  const repeat =
    same &&
    ((period && prior.intent === intent) ||
      (prior.intent === intent && floor && followFloor.test(text.trim())) ||
      (advice.test(text) && /\b(them|these|those|this stock|these items)\b/i.test(text)));
  if (!repeat && !(advice.test(text) && dated.test(text))) return;
  if (
    floor &&
    (!/^\d{1,2}(?:\.\d{1,2})?$/.test(floor[1]) ||
      /(?:[\d+\-−\u2013\u2014/]|[\d.]\s*to|\d[.,])\s*$/i.test(text.slice(0, floor.index)) ||
      /[\p{L}_.,]$/u.test(text.slice(0, floor.index)))
  )
    return { problem: 'Enter one margin between 0.01% and 99.99%, for example 25.5% margin.' };
  const bps = floor ? Math.round(Number(floor[1]) * 100) : (repeat && prior.margin_bps) || 2500;
  if (
    !bps ||
    /%|\b(?:percent|except|excluding|only|categories|category|brand|sku|branches|outlets|expired|yesterday|last|past|ago|previous|overdue)\b/i.test(
      text.replace(floor?.[0] || '', '')
    ) ||
    /\b(?:set|apply|create|change|save|activate|update|launch|schedule|enable)\b/i.test(text)
  )
    return {
      problem:
        'I can suggest markdowns for upcoming stock without changing prices. Choose a future window and a minimum gross margin, for example “Suggest discounts for products expiring in 14 days with a 25% margin”.',
    };
  let query = period || (repeat && !dated.test(text) && prior.expiry_query);
  if (!query) {
    let normalized = text;
    const duration =
      /\b(?:next|in|within|under|less than)\s+(?:the )?(?:next )?([a-z0-9-]+(?: [a-z]+)?)\s+days?\b/i.exec(
        text
      );
    if (duration) {
      const days = reportQuantity(duration[1]);
      if (!Number.isInteger(days) || days < 1 || days > 365)
        return { problem: 'Choose an expiry window of 1 to 365 days.' };
      const horizon = days - Number(/^(?:under|less than) /i.test(duration[0]));
      if (!horizon)
        return {
          problem:
            'For products expiring today, review their condition before considering an offer.',
        };
      normalized = text.replace(duration[0], horizon + ' days');
    }
    if (/\b\d+\s+(?:weeks?|months?|years?)\b|\b20\d\d\b|\d[.,]\d+ days?/i.test(normalized))
      return {
        problem: 'Choose an expiry window in days, this week, next week, this month or next month.',
      };
    query = expiryFilter('items expiring ' + normalized);
  }
  if (!query || query.status === 'expired')
    return { problem: 'Choose an upcoming expiry window of 1 to 365 days.' };
  return { query, bps };
}

const netPrice = require('./ai-assist-net-price');

// Compare net checkout proceeds after rounding the offer and included tax.
function evaluate(row, currency, bps, table) {
  const { currencyCode: code, currencyDigits: digits } = currency;
  const unit = 10n ** BigInt(digits);
  const p = row.pricing;
  const label =
    String(row.name || 'Unnamed product') +
    (row.sku && row.sku !== row.name ? ' · ' + row.sku : '');
  const result = (reason, rate = '—', price = '—') => [
    label,
    row.expiryDate,
    row.quantity,
    rate,
    price,
    reason,
  ];
  if (row.daysRemaining <= 0) return result('Hold for expiry review');
  if (!Number.isFinite(row.quantity) || row.quantity <= 0) return result('Check stock');
  if ([true, 'true', 1, '1'].includes(p.open_price)) return result('Variable price');
  if (!code || (p.currencyCode && p.currencyCode !== code)) return result('Check currency');
  if (
    [p.discount_percentage, p.discount_amount].some(
      (v) => v != null && v !== '' && decimal(v, 6)?.units !== 0n
    )
  )
    return result('Review existing discount');
  const cost = decimal(
    [p.company_price, p.cost_price, p.purchase_price].find(
      (v) => v != null && !(typeof v === 'string' && !v.trim())
    ),
    10
  );
  const price = decimal(p.selling_price, digits);
  const tax = netPrice.basis(p, code, table);
  if (!cost || cost.units <= 0n) return result('Check unit cost');
  if (
    !price ||
    price.units <= 0n ||
    (price.units * unit) / price.divisor > BigInt(Number.MAX_SAFE_INTEGER)
  )
    return result('Check price');
  if (tax.issue) return result(tax.issue);
  const base = (price.units * unit) / price.divisor;
  const divisor = cost.divisor * BigInt(10000 - bps);
  const minimum = (cost.units * unit * 10000n + divisor - 1n) / divisor;
  const limit =
    row.daysRemaining <= 3 ? 20 : row.daysRemaining <= 7 ? 15 : row.daysRemaining <= 14 ? 10 : 5;
  for (let percent = limit; percent >= 1; percent--) {
    const offer = base - (base * BigInt(percent) + 50n) / 100n;
    const proceeds = netPrice.net(offer, Number(unit), tax);
    if (proceeds === null || proceeds < minimum || offer >= base) continue;
    if (require('../utils/selling-price-hold').active(p, Number(format(offer, digits))))
      return result('Price hold');
    return result(
      percent === limit ? 'Review offer' : 'Limited by margin',
      percent + '%',
      format(offer, digits)
    );
  }
  return result('Keep price · margin floor');
}

async function answer(req, options) {
  if (options.problem) return { intent: 'clarification', answer: options.problem };
  const report = await require('./item-expiry-reminders').pricingReport({
    ...req,
    query: options.query,
  });
  const { currency, timezone, today, through } = report;
  const table = report.rows.some((r) => r.pricing?.tax_id)
    ? await netPrice.taxTable(req.db, req.tenantContext)
    : null;
  const rows = report.rows.map((row) => evaluate(row, currency, options.bps, table));
  const count = rows.filter((row) => row[3] !== '—').length;
  const from = report.from || today;
  const summary = rows.length
    ? 'Review ' + count + ' of ' + rows.length + ' products for a markdown. No prices changed.'
    : 'No eligible stock with recorded expiry dates from ' +
      from +
      ' through ' +
      through +
      '. No prices changed.';
  return {
    intent,
    answer: summary,
    summary,
    expiry_query: options.query,
    margin_bps: options.bps,
    scope: { ...require('./ask-posnic-platform.service').scope(req), from, through, timezone },
    link: '#/expiryreport/range/' + from + '/' + through,
    ...(rows.length
      ? {
          presentation: {
            version: 1,
            title: 'Near-expiry pricing',
            layout: 'visitHistory',
            paginate: true,
            stats: [
              ['Margin floor', options.bps / 100 + '%'],
              ['Proposals', count],
              ['Held for review', rows.length - count],
            ],
            columns: [
              'Product',
              'Expiry',
              'Stock',
              'Discount',
              'Unit price (' + (currency.currencyCode || 'local') + ')',
              'Review',
            ],
            rows,
            note:
              (report.total > rows.length
                ? 'Showing the earliest ' + rows.length + ' of ' + report.total + ' products. '
                : '') +
              'Suggested caps by days left: 20% through day 3, 15% through day 7, 10% through day 14, then 5%. Gross margin excludes tax. Check lot dates, condition and other offers before changing prices.',
          },
        }
      : {}),
  };
}
function discovery(text) {
  return (
    /\b(?:going out of date|out of date|short[ -]dated|spoil\w*|perish\w*|shelf life|sell[ -]by|best[ -]before|use[ -]by)\b/i.test(
      text
    ) &&
    /\b(?:cheap\w*|sell|selling|charge|pricing|price\w*|reduce|reduction\w*|clear\w*|offer\w*)\b/i.test(
      text
    ) &&
    !/\b(?:apply|set|update|delete|change|create|save|activate|launch|schedule|edit)\b/i.test(text)
  );
}
module.exports = { discovery, request, answer, advice, floorPattern, intent, evaluate };
