'use strict';

function unitCost(text) {
  const match =
    /^(?:(?:unit cost|cost|price)\s*(?:is\s*)?)?(?:rs\.?|inr|₹|\$)?\s*(\d{1,8}(?:\.\d{1,2})?)(?:\s*(?:each|per unit|rs|inr))?$/i.exec(
      text.trim()
    );
  return match ? Number(match[1]) : null;
}

function purchaseLine(text) {
  const match =
    /^(?:(?:please|can you|could you)\s+)*(?:(?:make|create|prepare|record)\s+(?:a\s+|an\s+)?purchase(?: order)?(?:\s+(?:for|of))?|buy|purchase)\s+(.+?)\s*[?!]?$/i.exec(
      text.trim()
    );
  if (
    !match ||
    /\b(?:report|history|low stock|reorder|all items|orders?|last month|pdf|document|file|attachment|spreadsheet|csv)\b/i.test(
      match[1]
    )
  )
    return null;
  const line =
    /^(?:(one|two|three|four|five|\d+(?:\.\d{1,3})?)\s+(?:x\s+)?)?(.+?)(?:\s+@\s*(\d{1,8}(?:\.\d{1,2})?))?$/i.exec(
      match[1]
    );
  if (!line) return null;
  const words = ['one', 'two', 'three', 'four', 'five'];
  const qty = line[1] ? words.indexOf(line[1].toLowerCase()) + 1 || Number(line[1]) : 1;
  return qty > 0 ? { qty, item: line[2], cost: line[3] ? Number(line[3]) : null } : null;
}

function expiryFilter(text) {
  if (
    !/\b(expiring|expired|expiry|expires?)\b/i.test(text) ||
    !/\b(items?|products?|inventory|stock|skus?)\b/i.test(text) ||
    /\b(?:set|update|edit|delete|how to|how do|change|disable|enable)\b/i.test(text)
  )
    return null;
  const days = /\b(\d+)\s+days?\b/i.exec(text);
  if (days && Number(days[1]) > 365) return null;
  if (/\bexpired\b/i.test(text)) return { status: 'expired', period: 'all' };
  return {
    status: 'upcoming',
    period: /\bthis week\b/i.test(text) ? 'week' : 'window',
    days: /\btoday\b/i.test(text) ? 0 : Number(days?.[1] ?? 30),
  };
}

module.exports = { unitCost, purchaseLine, expiryFilter };
