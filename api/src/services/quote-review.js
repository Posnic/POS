'use strict';

const moment = require('moment-timezone');
const fingerprint = require('../utils/order-request-fingerprint');
const Quote = require('../repositories/quote.repository');

// Quote validity is a date, inclusive through the branch's last business day.
// Bind the pricing choice too, so a review cannot cross midnight silently.
function honour(doc, zone, now) {
  if (!doc.valid_until) return true;
  return (
    moment.utc(doc.valid_until).format('YYYY-MM-DD') >= moment.tz(now, zone).format('YYYY-MM-DD')
  );
}

function revision(doc, zone, now = new Date()) {
  return fingerprint({
    quotation: JSON.parse(JSON.stringify(doc)),
    honour: honour(doc, zone, now),
  });
}

// A historical price needs both its original unit and decimal precision.
// Neither today's outlet settings nor a symbol alone establishes those.
function matchesCurrency(doc, policy) {
  return (
    typeof doc?.currencyCode === 'string' &&
    /^[A-Z]{3}$/.test(doc.currencyCode) &&
    doc.currencyCode === policy?.currencyCode &&
    Number.isInteger(doc.currencyDigits) &&
    doc.currencyDigits >= 0 &&
    doc.currencyDigits <= 4 &&
    doc.currencyDigits === policy.currencyDigits
  );
}

function available(doc, access) {
  return (
    access?.convert &&
    matchesCurrency(doc, { currencyCode: access.currencyCode, currencyDigits: access.digits }) &&
    access.buyers &&
    !doc.sale_pending &&
    !doc.invoice_id &&
    !doc.converted_sale_id &&
    ['draft', 'open', 'sent', 'accepted'].includes(doc.status) &&
    doc.updated_date instanceof Date &&
    (!doc.valid_until || moment.utc(doc.valid_until).isValid()) &&
    (doc.customer_id || !doc.customer_name?.trim()) &&
    doc.total > 0 &&
    doc.items?.length &&
    doc.items.length <= 100 &&
    new Set(doc.items.map((l) => String(l.item_id))).size === doc.items.length &&
    doc.items.every(
      (l) =>
        l.kind !== 'custom' &&
        /^[a-f0-9]{24}$/.test(String(l.item_id)) &&
        Number.isSafeInteger(l.qty) &&
        l.qty > 0 &&
        Number.isFinite(l.unit_price) &&
        Number.isFinite(l.line_total)
    )
  );
}

async function prepare(scope, access, ref) {
  if (
    !access?.convert ||
    !access.buyers ||
    typeof ref?.id !== 'string' ||
    !/^[a-f0-9]{24}$/.test(ref.id) ||
    typeof ref.revision !== 'string'
  )
    return null;
  // Use the same filter as the visible document, including demo data.
  const result = await new Quote().listQuotes({ quoteId: ref.id, limit: 1 }, scope);
  const doc = result.status && result.data[0];
  const now = new Date();
  if (!doc || !available(doc, access) || revision(doc, access.zone, now) !== ref.revision)
    return null;
  const promised = honour(doc, access.zone, now);
  const items = doc.items.map((line) => ({
    item_id: String(line.item_id),
    item_quantity: line.qty,
    ...(promised && {
      sale_inline_item_price: line.unit_price,
      sale_inline_discount_value:
        line.discount?.type === 'amount' ? line.discount.computed / line.qty : 0,
      sale_inline_discount_pervalue: line.discount?.type === 'percent' ? line.discount.value : 0,
    }),
  }));
  // Repricing an expired quote drops the old concession and its internal explanation.
  const reason =
    promised &&
    (doc.discount?.computed > 0 || doc.items.some((line) => line.discount?.computed > 0)) &&
    typeof doc.counter_discount_note === 'string' &&
    doc.counter_discount_note.trim();
  const adjustments = promised ? doc.charges || [] : [];
  const rounding = adjustments.find((c) => c.source === 'rounding');
  if (rounding && (!doc.counter_revision || adjustments.at(-1) !== rounding)) return null;
  const charges = adjustments
    .filter((c) => c !== rounding)
    .map((c) => ({
      name: c.name,
      amount: c.sign * c.computed,
      taxed: false,
      source: 'quote',
    }));
  if (charges.some((c) => !(c.amount > 0))) return null;
  return {
    doc,
    rounding: rounding ? rounding.sign * rounding.computed : 0,
    draft: {
      source_quote_id: ref.id,
      source_quote_revision: ref.revision,
      quote_price_honoured: promised,
      customer_id: String(doc.customer_id || ''),
      extra_discount: promised ? doc.discount?.computed || 0 : 0,
      extra_discount_type: 'price',
      ...(reason ? { discount_description: reason } : {}),
      dine_type: '',
      items,
      ...(charges.length ? { charges } : {}),
    },
  };
}

function decision(pricing) {
  return fingerprint({
    items: pricing.items,
    total: pricing.header.salesTotalForDoc,
    discount: pricing.header.salesExtraDiscount,
    tax: pricing.tax,
    rounding: pricing.header.roundOffForDoc || 0,
    charges: pricing.charges || [],
  });
}

// Only new counter documents carry this snapshot. Do not infer a past
// selling unit from a legacy document's current catalogue record.
function matchesUnits(doc, lines) {
  const units = doc.counter_units;
  if (units === undefined) return true;
  return (
    Array.isArray(units) &&
    units.length === lines.length &&
    lines.every(
      (line, i) =>
        units[i]?.item_id === String(line.itemId) &&
        typeof line.unit === 'string' &&
        line.unit &&
        units[i].unit === line.unit
    )
  );
}

function matches({ doc, draft, rounding = 0 }, pricing) {
  if (!matchesUnits(doc, pricing.items)) return false;
  if (!(pricing.header.salesTotalForDoc > 0) || pricing.items.length !== doc.items.length)
    return false;
  const expected = draft.charges || [];
  const actual = pricing.charges || [];
  if (
    actual.length !== expected.length ||
    actual.some(
      (c, i) =>
        c.name !== expected[i].name ||
        c.amount !== expected[i].amount ||
        c.taxed ||
        c.tax_amount ||
        c.source !== 'quote'
    )
  )
    return false;
  if (
    draft.quote_price_honoured &&
    (pricing.header.salesTotalForDoc !== doc.total ||
      (pricing.header.roundOffForDoc || 0) !== rounding ||
      (doc.tax_total != null &&
        require('./document-math').round2(pricing.tax || 0) !== doc.tax_total) ||
      (pricing.header.salesExtraDiscount || 0) !== (doc.discount?.computed || 0))
  )
    return false;
  return pricing.items.every((item, i) => {
    const line = doc.items[i];
    return (
      item.itemId === String(line.item_id) &&
      item.quantity === line.qty &&
      (!draft.quote_price_honoured ||
        (item.unitPrice === line.unit_price &&
          item.total === line.line_total &&
          (item.taxAmount || 0) === (line.tax_amount || 0) &&
          (item.taxRate || 0) === (line.tax_value || 0) &&
          (!item.taxRate || item.taxType === line.tax_type)))
    );
  });
}

module.exports = { revision, matchesCurrency, available, prepare, decision, matches, matchesUnits };
