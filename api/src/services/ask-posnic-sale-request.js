'use strict';

// This parser only extracts a requested basket. Catalog lookup, pricing,
// permissions and payment remain in the existing POS workflows.
function linesFromQuestion(question) {
  const text = String(question || '').trim();
  const match =
    text.match(
      /^(?:please\s+)?(?:create|make|prepare|start)\s+(?:(?:a|an|one|new)\s+)?(?:sale|bill|invoice|receipt)\s+(?:with|for|of)\s+(.+)$/i
    ) || text.match(/^(?:please\s+)?sell\s+(.+)$/i);
  if (!match) return null;
  const basket = match[1]
    .replace(/\s+(?:and\s+)?print(?:\s+(?:the\s+)?receipt)?[.!]?$/i, '')
    .replace(/[.!]$/, '');
  const receipt = /\breceipt\s+(?:with|for|of)\s+/i.test(text);
  if (
    receipt &&
    /\b(?:refunds?|returns?|payments?|paid|last|previous|latest|yesterday|today|sales?|invoices?|bills?|receipts?|orders?|transactions?|copies|copy|duplicates?|prior|past|existing|printing|printed|numbers?|reference|customer|years?|minutes?|dollars?|rupees?|days?|hours?|weeks?|months?|discount|cash|card|upi|reprint|void|cancel)\b|[#₹$]/i.test(
      basket
    )
  )
    return null;
  const parts = require('./ai-assist-order-lines').splitCountedBasket(basket);
  if (
    !parts.length ||
    parts.length > 30 ||
    parts.some((row) => !row || !row.name || row.name.length > 200)
  )
    return null;
  return parts.map((row) => row.qty + ' x ' + row.name).join('\n');
}

module.exports = { linesFromQuestion };
