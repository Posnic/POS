'use strict';

function shortBill(text) {
  return (
    /^(?:(?:please|pls|(?:can|could) (?:you|u))\s+)?(?:bill(?: me)?(?: for)?|(?:i )?need a bill for|(?:make|create|prepare) (?:a )?bill)\s+(.+?)(?: (?:please|pls))?[?.!]?$/i.exec(
      text
    ) || /^(.+?) (?:bill|bill please|bill pls)[.!]?$/i.exec(text)
  );
}

// This parser only extracts a requested basket. Catalog lookup, pricing,
// permissions and payment remain in the existing POS workflows.
function linesFromQuestion(question, { shortOnly = false } = {}) {
  const text = String(question || '').trim();
  const match =
    text.match(
      /^(?:please\s+)?(?:create|make|prepare|start)\s+(?:(?:a|an|one|new)\s+)?(?:sale|bill|invoice|receipt)\s+(?:with|for|of)\s+(.+)$/i
    ) || text.match(/^(?:please\s+)?sell\s+(.+)$/i);
  if (match && shortOnly) return null;
  const short = !match && shortBill(text);
  if (!match && !short) return null;
  const basket = (match || short)[1]
    .replace(/\s+(?:and\s+)?print(?:\s+(?:the\s+)?receipt)?[.!]?$/i, '')
    .replace(/[.!]$/, '');
  const receipt = /\breceipt\s+(?:with|for|of)\s+/i.test(text);
  if (
    (receipt || short) &&
    /\b(?:refunds?|returns?|payments?|paid|last|previous|latest|yesterday|today|sales?|invoices?|bills?|receipts?|orders?|transactions?|copies|copy|duplicates?|prior|past|existing|printing|printed|numbers?|reference|customer|years?|minutes?|dollars?|rupees?|days?|hours?|weeks?|months?|discount|cash|card|upi|reprint|void|cancel)\b|[#₹$]/i.test(
      basket
    )
  )
    return null;
  // A bare bill number may refer to an existing receipt. Only infer a new
  // checkout from distinct, counted lines without a payment or report request.
  if (
    short &&
    /\b(?:or|then|pay|credit|split|charge|send|print|email|download|check|list|search|compare|price|cost|total|tax|gst|refund|show|find|status|details|report|summary|due|pending|balance|draft|change|update|remove|delete|edit|how|what|when|where|quote|quotation)\b|[%?]/i.test(
      short[1]
    )
  )
    return null;
  const parts = require('./ai-assist-order-lines').splitCountedBasket(basket);
  if (
    !parts.length ||
    (short && (parts.length < 2 || parts.some((row) => !/\p{L}/u.test(row?.name || '')))) ||
    parts.length > 30 ||
    parts.some((row) => !row || !row.name || row.name.length > 200)
  )
    return null;
  return parts.map((row) => row.qty + ' x ' + row.name).join('\n');
}

function needsItemSeparator(question) {
  const request = shortBill(question.trim());
  if (!request) return false;
  const lines = require('./ai-assist-order-lines');
  return lines.splitCountedBasket(request[1]).length === 1 && lines.isCountedQuote(request[1]);
}

module.exports = { linesFromQuestion, needsItemSeparator };
