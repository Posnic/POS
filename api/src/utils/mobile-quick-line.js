'use strict';
const { createHash } = require('node:crypto');

function key(journal, value) {
  return createHash('sha256')
    .update(journal + ':' + value)
    .digest('hex')
    .slice(0, 24);
}

// Older Live-Order bills stripped the transient item ObjectId. Match only a
// unique paid name and unit price, never a position in the remaining bill.
function legacyKey(journal, name, price) {
  return key('legacy:' + journal, JSON.stringify([name, price]));
}

function identify(journal, lines) {
  return lines.map((line) => {
    if (line.item_status !== 'instant' || line.item_id || line.line_id || line.item) return line;
    return {
      ...line,
      line_id: legacyKey(journal, line.item_name, Math.round(line.item_price * 100)),
    };
  });
}

function receiptKeys(journal, lines, remaining) {
  const keys = new Set(remaining.map((line) => line.line_id));
  const legacy = new Map();
  for (const line of lines) {
    if (line.itemId) continue;
    const id = legacyKey(journal, line.name, line.price);
    legacy.set(id, (legacy.get(id) || 0) + 1);
  }
  return lines.map((line) => {
    if (line.itemId)
      return line.modifiers || line.savings || line.details ? line.id : String(line.itemId);
    const id = legacyKey(journal, line.name, line.price);
    return keys.has(id) && legacy.get(id) === 1 ? id : key(journal, line.id);
  });
}

module.exports = { key, identify, receiptKeys };
