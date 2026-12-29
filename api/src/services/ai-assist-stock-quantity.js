'use strict';

// Only accept a complete present-tense inventory question. Never discard
// qualifiers such as an outlet, product, date or second operation.
const number = '-?\\d{1,9}(?:\\.\\d{1,6})?';
const range = new RegExp('^between (' + number + ') and (' + number + ')$');
const comparison = new RegExp(
  '^(less than|fewer than|below|under|at most|up to|no more than|more than|greater than|above|over|at least|exactly|equal to|<=|>=|<|>|=) ?(' +
    number +
    ')$'
);
const suffix = new RegExp('^(' + number + ') or (less|fewer|below|more|above)$');
const labels = {
  lt: 'below',
  lte: 'at most',
  gt: 'above',
  gte: 'at least',
  eq: 'exactly',
  between: 'between',
};
function parse(text) {
  const span = range.exec(text);
  if (span) return { op: 'between', value: Number(span[1]), upper: Number(span[2]) };
  const end = suffix.exec(text);
  if (end) return { op: ['more', 'above'].includes(end[2]) ? 'gte' : 'lte', value: Number(end[1]) };
  const parts = comparison.exec(text);
  if (!parts) return;
  const [, word, n] = parts;
  const op = ['less than', 'fewer than', 'below', 'under', '<'].includes(word)
    ? 'lt'
    : ['at most', 'up to', 'no more than', '<='].includes(word)
      ? 'lte'
      : ['more than', 'greater than', 'above', 'over', '>'].includes(word)
        ? 'gt'
        : ['at least', '>='].includes(word)
          ? 'gte'
          : 'eq';
  return { op, value: Number(n) };
}

function valid(query) {
  const finite = (v) => Number.isFinite(v) && Math.abs(v) < 1e9 && Number(v.toFixed(6)) === v;
  return (
    !!query &&
    typeof query.op === 'string' &&
    Object.hasOwn(labels, query.op) &&
    finite(query.value) &&
    (query.op === 'between'
      ? Object.keys(query).length === 3 && finite(query.upper) && query.upper >= query.value
      : Object.keys(query).length === 2)
  );
}

function describe(query) {
  if (!valid(query))
    throw Object.assign(new Error('Choose a valid stock quantity or range.'), { statusCode: 400 });
  const { op, value, upper } = query;
  const label = labels[op] + ' ' + value + (op === 'between' ? ' and ' + upper + ' inclusive' : '');
  const filter = op === 'between' ? { $gte: value, $lte: upper } : { ['$' + op]: value };
  return {
    filter,
    labelText: label,
    title: 'On hand · ' + label,
    description: 'stock ' + label,
    label: 'stock ' + label,
  };
}

function selection(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]$/, '')
    .trim()
    .replace(/^(?:please|can you|could you) /, '')
    .replace(/ (?:today|now|at this outlet)$/, '');
  const request =
    /^(?:(?:which|what|how many|show(?: me)?|list|find|identify) (?:all )?)(?:items|products|skus) (?:that )?(?:(?:have|with|are|whose) )?(.+)$/.exec(
      text
    );
  const body = request?.[1] || text.replace(/^(?:and |what about |how about )/, '');
  const condition = body
    .replace(/^(?:stock|inventory|quantity|qty|on hand|stock level)(?: is| of)? /, '')
    .replace(
      /(?: units?)?(?: in stock| on hand| left| available| remaining| stock| inventory)$/,
      ''
    )
    .replace(/ units?$/, '');
  if (
    !/\d|\b(?:less|below|under|at|least|more|fewer|above|over|exactly|equal|between|greater|up|no)\b/.test(
      condition
    )
  )
    return;
  const normalized = condition.replace(
    /\b[a-z]+(?:-[a-z]+)?\b/g,
    (word) => require('./ai-assist-order-lines').spokenNumber(word) ?? word
  );
  const query =
    parse(normalized) ||
    (request && condition !== body && new RegExp('^' + number + '$').test(condition)
      ? { op: 'eq', value: Number(condition) }
      : null);
  if (!query || (request && condition === body)) return;
  // Established zero, negative and depleted reports own their named filters,
  // including numeric wording such as "stock less than 0".
  if (request && require('./ai-assist-stock-snapshot').quantityReport(question)) return;
  return { query, request };
}
function explicit(question) {
  const match = selection(question);
  return match?.request ? match.query : undefined;
}
async function select(req, question, preferences) {
  const match = selection(question);
  if (!match) return;
  const { request, query } = match;
  if (!request) {
    if (!req.body?.conversation_id || preferences.store_conversations === false) return;
    const prior = await require('./ask-posnic-platform.service').previousAnswer(
      req,
      req.body.conversation_id,
      { requireLastMessage: true }
    );
    if (
      prior?.intent !== 'stock_quantity' ||
      prior.catalog_branch !== String(req.tenantContext.branchId)
    )
      return;
  }
  return query;
}
function unsupported(question) {
  const text = question.toLowerCase().replace(/\s+/g, ' ').trim();
  return (
    /^(?:which|how many|show|list|find|what)\b.*\b(?:products|items|skus)\b/.test(text) &&
    /\b(?:stock|units?|inventory|on hand)\b/.test(text) &&
    /\b(?:under|over|above|below|less than|fewer than|exactly|at least|at most|between) -?\d/.test(
      text
    ) &&
    /\b(?:yesterday|last (?:week|month|year)|another (?:branch|outlet)|other (?:branches|outlets))\b/.test(
      text
    )
  );
}
module.exports = { select, valid, describe, explicit, unsupported };
