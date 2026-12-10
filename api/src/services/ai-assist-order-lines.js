'use strict';
const dashboard = require('../controllers/dashboard.controller');
const drafts = require('./ask-posnic-sale-draft.service');
const { activeCatalog } = require('./ask-posnic-catalog');

const units = 'one two three four five six seven eight nine'.split(' ');
const small = [
  ...units,
  ...'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '),
];
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const spokenQuantity =
  small.join('|') + '|(?:' + tens.join('|') + ')(?:[ -](?:' + units.join('|') + '))?';
const quantity = '(?:\\d+(?:\\.\\d{1,3})?|an?|' + spokenQuantity + ')';
const counted = new RegExp('^(' + quantity + ')(?:\\s*([x×]))?\\s+(.+)$', 'i');
const trailingCount = new RegExp('^(.+?)\\s+(' + spokenQuantity + ')$', 'i');
const separator = new RegExp(
  '(?:,\\s*(?:and\\s+)?|\\s+and\\s+)(?=' + quantity + '(?:\\s*[x×])?\\s+)',
  'i'
);
const packageSize =
  /\b(\d+(?:\.\d+)?)\s*-?\s*(millilit(?:er|re)s?|ml|kilograms?|kg|grams?|g|lit(?:er|re)s?|l)\b/i;
const unitNames = {
  m: 'ml|millilit(?:er|re)s?',
  k: 'kg|kilograms?',
  g: 'g|grams?',
  l: 'l|lit(?:er|re)s?',
};
function literal(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function spokenNumber(value) {
  const key = value.toLowerCase();
  const index = small.indexOf(key);
  if (index >= 0) return index + 1;
  const parts = key.split(/[ -]/);
  const decade = tens.indexOf(parts[0]);
  if (decade < 0 || parts.length > 2) return undefined;
  const unit = parts.length === 1 ? 0 : units.indexOf(parts[1]) + 1;
  if (parts.length === 2 && !unit) return undefined;
  return (decade + 2) * 10 + unit;
}

async function chatLines(req, text, { deferChoices = false } = {}) {
  let model, items;
  const cache = new Map();
  async function lookup(query) {
    if (query.length > 200) return null;
    if (cache.has(query)) return cache.get(query);
    model ??= await dashboard.ensureContext(req);
    items ??= await model.getCollection('items');
    let item;
    try {
      item = await drafts.matchItem(model, items, query, { allowMissing: true });
    } catch (error) {
      if (deferChoices && error.itemChoices) return { _id: query };
      throw Object.assign(error, { statusCode: 400 });
    }
    const size = query.match(packageSize);
    if (!item && size) {
      const unit = size[2].toLowerCase();
      const alternatives = unitNames[unit[0]];
      const pattern =
        '^' +
        literal(query.slice(0, size.index)) +
        literal(size[1]) +
        '\\s*-?\\s*(?:' +
        alternatives +
        ')' +
        literal(query.slice(size.index + size[0].length)) +
        '$';
      const rows = await items
        .find(
          model.getContextMatch({
            ...activeCatalog(),
            is_deleted: { $ne: true },
            name: { $regex: pattern, $options: 'i' },
          }),
          { projection: { name: 1, itemid: 1, sku: 1, barcode_id: 1 } }
        )
        .limit(4)
        .toArray();
      if (rows.length > 1) throw Object.assign(drafts.chooseItem(query, rows), { statusCode: 400 });
      item = rows[0];
    }
    cache.set(query, item);
    return item;
  }
  const lines = [];
  async function catalogLine(text) {
    const count = text.match(counted);
    return (await lookup(text)) || (count && (await lookup(count[3])));
  }
  async function groupUncountedItems(names) {
    // Bound catalog reads for free-form speech. Explicit quantities or commas handle longer orders.
    const clarification = () =>
      Object.assign(
        new Error('Use a comma between items, or give the quantity before each item.'),
        { statusCode: 400 }
      );
    if (names.length > 6) throw clarification();
    const ways = new Map([[names.length, [[]]]]);
    for (let from = names.length - 1; from >= 0; from--) {
      const choices = [];
      for (let to = from + 1; to <= names.length && choices.length < 2; to++) {
        const rest = ways.get(to);
        if (!rest.length) continue;
        const name = names.slice(from, to).join(' and ');
        if (await catalogLine(name)) for (const tail of rest) choices.push([name, ...tail]);
      }
      ways.set(from, choices.slice(0, 2));
    }
    const matches = ways.get(0);
    if (matches.length !== 1) throw clarification();
    return matches[0];
  }
  for (const input of text.trim().split(/\r?\n/)) {
    const row = input.trim();
    if (!row) continue;
    let parts = row.split(separator);
    // A named dish can itself contain a conjunction and a number.
    if (parts.length > 1 && (await catalogLine(row))) parts = [row];
    if (lines.length + parts.length > 30)
      throw Object.assign(new Error('Enter up to 30 item lines.'), { statusCode: 400 });
    const expanded = [];
    for (const part of parts) {
      if (!/,|\s+and\s+/i.test(part) || (await catalogLine(part))) {
        expanded.push(part);
        continue;
      }
      // A comma marks an item boundary. Keep numeric punctuation inside a catalog name.
      const commaParts = part.split(/,(?!\d)\s*(?:and\s+)?/i);
      for (const group of commaParts) {
        const candidates = group.split(/\s+and\s+/i);
        if (candidates.length === 1 || (commaParts.length > 1 && (await catalogLine(group))))
          expanded.push(group);
        else if (candidates.length === 2) expanded.push(...candidates);
        else expanded.push(...(await groupUncountedItems(candidates)));
      }
    }
    parts = expanded;
    if (lines.length + parts.length > 30)
      throw Object.assign(new Error('Enter up to 30 item lines.'), { statusCode: 400 });
    for (const part of parts) {
      const name = part.trim(),
        match = name.match(counted);
      const hasCount = match && (match[2] || !(await lookup(name)));
      const tail = !hasCount && name.match(trailingCount);
      const suffix = tail && !(await lookup(name)) ? tail : null;
      const query = hasCount ? match[3] : suffix ? suffix[1] : name;
      const matched = packageSize.test(query) ? await lookup(query) : null;
      const qty = hasCount
        ? /^an?$/i.test(match[1])
          ? 1
          : (spokenNumber(match[1]) ?? match[1])
        : suffix
          ? spokenNumber(suffix[2])
          : 1;
      lines.push(qty + ' x ' + (matched ? String(matched._id) : query));
    }
  }
  return lines.join('\n');
}
module.exports = {
  chatLines,
  spokenNumber,
  startsWithQuantity: (text) => counted.test(text.split(/\r?\n/, 1)[0].trim()),
};
