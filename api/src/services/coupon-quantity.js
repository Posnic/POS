'use strict';

// Count sold units, never inventory conversions. A case cannot qualify a single.
function describe(rule) {
  if (!rule || !Number.isSafeInteger(rule.minimum) || rule.minimum < 1 || rule.minimum > 100000)
    return null;
  if (
    rule.kind === 'selection' &&
    Array.isArray(rule.items) &&
    rule.items.length &&
    rule.items.length <= 500 &&
    rule.items.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) &&
    Number.isFinite(rule.percent) &&
    rule.percent > 0 &&
    rule.percent <= 100
  )
    return rule.percent + '% off ' + rule.items.length + ' selected products';
  if (
    rule.kind === 'free' &&
    Number.isSafeInteger(rule.free) &&
    rule.free >= 1 &&
    rule.free <= 100000
  )
    return 'Buy ' + rule.minimum + ', get ' + rule.free + ' free';
  if (
    rule.kind === 'percent' &&
    Number.isFinite(rule.percent) &&
    rule.percent > 0 &&
    rule.percent <= 100
  )
    return rule.percent + '% off ' + rule.minimum + ' or more';
  return null;
}

function quote(rule, lines, weights) {
  const refused = {
    valid: false,
    discount: 0,
    error: 'Check the qualifying product, selling unit and quantity.',
  };
  if (!describe(rule) || !Array.isArray(lines) || !lines.length || lines.length > 2000)
    return refused;
  const selection = rule.kind === 'selection' ? new Set(rule.items) : null;
  let selectedCents = 0n;
  const groups = new Map();
  for (const line of lines) {
    if (
      !line ||
      !line.id ||
      !Number.isFinite(line.total) ||
      line.total < 0 ||
      !Number.isFinite(line.qty) ||
      line.qty <= 0
    )
      return refused;
    if (selection) {
      if (!selection.has(String(line.id))) continue;
      const cents = Math.round(line.total * 100);
      if (!Number.isSafeInteger(cents) || Math.abs(line.total - cents / 100) > 1e-8) return refused;
      weights?.set(line, line.total);
      selectedCents += BigInt(cents);
      continue;
    }
    if (rule.item && String(line.id) !== rule.item) continue;
    if (!Number.isSafeInteger(line.qty)) continue;
    const key = JSON.stringify([String(line.id), String(line.unit || '')]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }
  if (selection) {
    const bps = Math.round(rule.percent * 100);
    const cents = Number((selectedCents * BigInt(bps) + 5000n) / 10000n);
    if (!Number.isSafeInteger(cents) || cents <= 0) return refused;
    return { valid: true, discount: cents / 100, freeUnits: 0, capped: false };
  }
  let discount = 0,
    freeUnits = 0;
  for (const group of groups.values()) {
    const count = group.reduce((n, line) => n + line.qty, 0);
    if (!Number.isSafeInteger(count)) return refused;
    if (count < rule.minimum) continue;
    if (rule.kind === 'percent') {
      if (weights) for (const line of group) weights.set(line, line.total);
      discount += (group.reduce((n, line) => n + line.total, 0) * rule.percent) / 100;
    } else {
      let remaining = Math.floor(count / (rule.minimum + rule.free)) * rule.free;
      freeUnits += remaining;
      for (const line of group.sort((a, b) => a.total / a.qty - b.total / b.qty)) {
        if (!remaining) break;
        const used = Math.min(remaining, line.qty);
        const value = (line.total * used) / line.qty;
        weights?.set(line, value);
        discount += value;
        remaining -= used;
      }
    }
  }
  const cents = Math.round((discount + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return refused;
  return { valid: true, discount: cents / 100, freeUnits, capped: false };
}

// Reuse qualification and cheapest-unit selection from the server quote.
// A line that did not earn a discount must never absorb one on return.
function discountWeights(rule, lines) {
  const weights = new Map();
  if (!quote(rule, lines, weights).valid) throw new Error('Coupon must be reviewed');
  return lines.map((line) => weights.get(line) || 0);
}
module.exports = { describe, quote, discountWeights };
