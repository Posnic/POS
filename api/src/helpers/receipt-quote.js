const crypto = require('crypto');

// No shared counter: offline tills follow their existing bill-number sequence.
// Persist this snapshot with the sale, so later library/settings edits cannot alter it.
function select(policy, saleNumber, existing) {
  if (existing !== undefined) return existing;
  if (!policy || policy.source === 'none') return null;
  const sequence = String(saleNumber || '').match(/(\d+)$/);
  if (policy.order !== 'fixed' && (!saleNumber || (policy.order === 'sequential' && !sequence)))
    return null;
  // The verified download has the same verse order and text as the bundled
  // edition. Avoid loading thousands of images for text-only or unrelated sales.
  const entries =
    policy.source === 'thirukkural'
      ? require('../data/thirukkural/verses.json')
      : policy.source === 'custom' && Array.isArray(policy.quotes)
        ? policy.quotes.filter((q) => typeof q === 'string' && q.trim())
        : [];
  if (!entries.length) return null;
  if (
    policy.order === 'fixed' &&
    (!Number.isInteger(policy.selectedNumber) ||
      policy.selectedNumber < 1 ||
      policy.selectedNumber > entries.length)
  )
    return null;
  const index =
    policy.order === 'fixed'
      ? policy.selectedNumber - 1
      : policy.order === 'sequential'
        ? Number((BigInt(sequence[1]) + BigInt(entries.length) - 1n) % BigInt(entries.length))
        : crypto.createHash('sha256').update(String(saleNumber)).digest().readUInt32BE(0) %
          entries.length;
  const selected = entries[index];
  const result = { source: policy.source, version: '2026-10-19' };
  if (policy.source === 'custom') return { ...result, text: selected.trim() };
  result.text = selected.lines.join('\n');
  result.number = selected.number;
  if (policy.showQr === true) {
    result.qr = require('./thirukkural-library').entries()[index].qr;
    result.url = 'https://www.posnic.com/tools/thirukural/' + selected.number;
  }
  return result;
}

module.exports = { select };
