'use strict';

// A provider proposes a report, never the identity of a business record.
// Bind a complete operator phrase before the report resolves it in this outlet.
const windowSuffix =
  / (?:(?:over|during|for|in) (?:the )?)?((?:last|past) (?:six|6) months|today|yesterday|(?:this|last) (?:week|month|year))$/i;
const unsupported =
  /\b(?:overdue|late|tomorrow|before|after|except|excluding|between|above|below|under|record|transfer|pay|send|yesterday|today|last|month|week|year|since|until|branch|outlet|category|discount|grouped)\b/i;
const normalize = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();

function validate(question, plan, field, properties) {
  const product = field === 'product';
  const text = question
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ');
  const suffix = text.match(windowSuffix);
  const period = suffix
    ? normalize(suffix[1]).endsWith('months')
      ? 'last six months'
      : normalize(suffix[1])
    : null;
  if (!product && (suffix || plan.period)) return;
  if (period && plan.period && plan.period !== period) return;
  const stem = suffix ? text.slice(0, suffix.index) : text;
  const value = plan[field];
  const subject = product
    ? /\b(?:for|on|of|sku|product|item) (.+)$/i
    : /\b(?:with|for|to|from) (.+)$/i;
  const match = subject.exec(stem);
  if (value === undefined) {
    // With no filter, accept only broad requests. An unexplained token
    // could be the name or SKU the provider dropped.
    const general =
      /^(?:a|all|any|are|at|be|been|best|bill|bills|buying|by|can|change|changes|charged|charging|cheapest|compare|comparison|cost|costs|credit|current|currently|did|do|does|due|dues|each|find|get|give|have|has|how|i|in|increase|increases|invoice|invoices|is|list|lowest|me|most|much|my|open|our|outstanding|owe|owed|payable|payables|pending|please|price|prices|pricing|purchase|purchases|remain|remaining|report|show|still|supplier|suppliers|terms|the|their|total|unpaid|unsettled|us|vendor|vendors|we|what|which|who|you|balance|balances)$/i;
    if (!stem.split(' ').every((word) => general.test(word))) return;
    return period ? { period } : {};
  }
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > properties[field].maxLength ||
    !match
  )
    return;
  const name = match[1].replace(product ? /^(?:sku|item|product) /i : /^(?:supplier|vendor) /i, '');
  const prefix = stem.slice(0, match.index);
  if (
    normalize(value) !== normalize(name) ||
    unsupported.test(prefix) ||
    /\b(?:from|only|named|excluding|except|between|above|below|over|under|since|until|during|plus|and|or)\b/i.test(
      name
    )
  )
    return;
  if (product && /\b(?:from|with|to)\b/i.test(prefix)) return;
  if (
    !product &&
    !/\b(?:owed?|due|unpaid|outstanding|balance|bills?|invoices?|payable|unsettled)\b/i.test(stem)
  )
    return;
  return product ? { product: normalize(name), period } : { supplier: name };
}

module.exports = { validate };
