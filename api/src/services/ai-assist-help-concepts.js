'use strict';

// Retrieval only. These terms never authorize a business operation or supply
// an answer. Require separate supporting concepts in a single approved chunk.
const { chunks, contextForChunk, normalizeQuestion } = require('./ask-posnic-retrieval');
const pages = require('./knowledge-page-map');
const concepts = {
  staff: /\b(?:cashiers?|employees?|operators?|team members?|staff|clerks?)\b/,
  permission: /\b(?:privileges?|permissions?|access rights?|role access|authori[sz]ation)\b/,
  receipt: /\b(?:till|receipts?|register|billing|checkout|pos)\b/,
  printer: /\b(?:printers?|printing|print|printed|prints)\b/,
  inventory: /\b(?:merchandise|products?|items?|inventory|goods|stock|skus?)\b/,
  replenish: /\b(?:reorder|restock|replenish|low stock|running low|shortages?|below minimum)\b/,
  refund: /\b(?:refunds?|refunded|money back|reimbursements?)\b/,
  sale: /\b(?:purchases?|bought|sold|sales?|invoices?|orders?)\b/,
  vendor: /\b(?:vendors?|suppliers?|distributors?)\b/,
  balance: /\b(?:payables?|outstanding|unpaid|dues?|balances?|owe|owed)\b/,
  customer: /\b(?:customers?|clients?|buyers?)\b/,
  loyalty: /\b(?:loyalty|rewards?|points?)\b/,
  productCode: /\b(?:barcodes?|skus?|product codes?|item codes?)\b/,
  label: /\b(?:stickers?|labels?)\b/,
  location: /\b(?:branches|branch|outlets?|locations?|stores?)\b/,
  transfer: /\b(?:transfer|move|relocate|transfers|moving)\b/,
};
const groups = [
  ['staff', 'permission'],
  ['receipt', 'printer'],
  ['inventory', 'replenish'],
  ['refund', 'sale'],
  ['vendor', 'balance'],
  ['customer', 'loyalty'],
  ['productCode', 'label'],
  ['location', 'transfer', 'inventory'],
];

const queryWords = new Set(
  (
    'i me my we our a an the is are was can could would should do does did how what why who ' +
    'where which when from to for in on at of and or give get change manage set up configure ' +
    'view see check add update edit assign enable find show please help with between has have any list need s'
  ).split(' ')
);
const qualifiers = {
  printer: ['silent', 'offline', 'jammed', 'not', 'working', 'blank', 'faded'],
  sale: ['faulty', 'defective', 'damaged', 'broken', 'wrong', 'unwanted'],
  replenish: ['low', 'minimum'],
  label: ['print', 'printing'],
};

function conceptSearch(question) {
  const query = normalizeQuestion(question);
  const groupsFound = groups.filter((group) => group.every((key) => concepts[key].test(query)));
  if (groupsFound.length !== 1) return null;
  const keys = groupsFound[0];
  // Reject extra subject matter instead of matching a longer question on
  // a pair of familiar terms. Normalize scaffolding only for this fallback.
  let rest = query;
  for (const key of keys) rest = rest.replace(new RegExp(concepts[key], 'g'), ' ');
  const allowed = keys.flatMap((key) => qualifiers[key] || []);
  if (rest.split(/\s+/).some((word) => word && !queryWords.has(word) && !allowed.includes(word)))
    return null;
  // Rank a passage as one topic only when its concepts occur together.
  const terms = new Set(
    query
      .split(/\s+/)
      .filter(
        (word) =>
          !queryWords.has(word) ||
          /^(?:change|manage|configure|view|check|add|update|edit|assign|enable|find|show|list)$/.test(
            word
          )
      )
  );
  const score = (text) => {
    let best = 0;
    for (const part of String(text)
      .normalize('NFKC')
      .toLowerCase()
      .split(/\n\s*\n/)) {
      if (!keys.every((key) => concepts[key].test(part))) continue;
      const words = new Set(normalizeQuestion(part).split(/\s+/));
      best = Math.max(best, 1 + [...terms].filter((word) => words.has(word)).length);
    }
    return best;
  };
  const search = (documents, limit) => {
    const candidates = [];
    const cap = Math.max(1, Math.min(10, limit));
    for (const doc of documents) {
      const parts = doc.chunks || chunks(doc.content);
      let best = 0,
        chunk;
      for (const [index, text] of parts.entries()) {
        const value = score(text);
        if (value > best) {
          best = value;
          chunk = index;
        }
      }
      if (!best || (candidates.length === cap && candidates[cap - 1].best >= best)) continue;
      candidates.push({ best, doc, chunk, text: parts[chunk] });
      candidates.sort((a, b) => b.best - a.best);
      if (candidates.length > cap) candidates.pop();
    }
    return candidates.map(({ doc, chunk, text }) => ({
      document_id: String(doc._id),
      revision: String(doc.revision || doc.version || 1),
      title: doc.title,
      chunk,
      text,
      context: contextForChunk(doc, chunk),
      pages: pages.forChunk(doc, chunk),
    }));
  };
  search.score = score;
  return search;
}

// Supply only term pairs actually present on both sides of a topic match.
// These are search hints, never evidence about business rules or permissions.
function relatedTerms(question, passages) {
  const query = normalizeQuestion(question);
  const hints = new Set();
  for (const keys of groups) {
    if (!keys.every((key) => concepts[key].test(query))) continue;
    for (const text of passages) {
      const passage = String(text).normalize('NFKC').toLowerCase();
      if (!keys.every((key) => concepts[key].test(passage))) continue;
      for (const key of keys) {
        const left = query.match(concepts[key])[0];
        const right = passage.match(concepts[key])[0];
        if (left !== right) hints.add(left + ' / ' + right);
      }
    }
  }
  return hints.size ? [...hints].slice(0, 8) : undefined;
}

module.exports = { conceptSearch, relatedTerms };
