'use strict';
const units = 'one two three four five six seven eight nine'.split(' ');
const small = [
  ...units,
  ...'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '),
];
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const localCounts = new Map();
for (const words of [
  'एक दो तीन चार पाँच छह सात आठ नौ दस',
  'एक दो तीन चार पांच छः सात आठ नौ दस',
  'ஒன்று இரண்டு மூன்று நான்கு ஐந்து ஆறு ஏழு எட்டு ஒன்பது பத்து',
  'ஒரு இரு',
]) {
  words.split(' ').forEach((word, index) => localCounts.set(word, index + 1));
}
// A spoken fraction needs a matching weight or volume unit. Never convert
// between units or treat a fraction of a packet as a loose product.
const measures = new Map([
  ['quarter', 0.25],
  ['a quarter', 0.25],
  ['one quarter', 0.25],
  ['पाव', 0.25],
  ['கால்', 0.25],
  ['half', 0.5],
  ['one half', 0.5],
  ['आधा', 0.5],
  ['आधी', 0.5],
  ['அரை', 0.5],
  ['three quarters', 0.75],
  ['पौना', 0.75],
  ['முக்கால்', 0.75],
  ['डेढ़', 1.5],
  ['डेढ', 1.5],
  ['ஒன்றரை', 1.5],
  ['ढाई', 2.5],
]);
const measuredLine = new RegExp(
  '^(' + [...measures.keys()].join('|') + ')\\s+(?:of\\s+)?(?:a\\s+)?((\\S+)\\s+.+)$',
  'i'
);
function measure(text) {
  const hit = measuredLine.exec(text);
  const units = hit && require('./ask-posnic-sale-draft.service').sellingUnit(hit[3]);
  if (units && ['kg', 'l'].includes(units[0]))
    return { quantity: measures.get(hit[1].toLowerCase()), query: hit[2], units };
}
const digits = '[0-9०-९௦-௯]';
const numeric = digits + '+(?:\\.' + digits + '{1,3})?';
const spokenQuantity =
  [...localCounts.keys()].join('|') +
  '|' +
  small.join('|') +
  '|(?:' +
  tens.join('|') +
  ')(?:[ -](?:' +
  units.join('|') +
  '))?';
const quantity = '(?:' + numeric + '|an?|' + spokenQuantity + ')';
// Only a complete count reply can resume the pending cash question. Keep
// units, alternatives and relative adjustments out of an absolute quantity.
const standaloneCount = new RegExp(
  '^(?:just |make it )?(' +
    numeric +
    '|' +
    spokenQuantity +
    ')(?: of (?:them|those|these))?(?: please)?$',
  'i'
);
const adjacentCount = new RegExp('(?:^|\\s)(' + quantity + ')(?:\\s*[x×])?\\s+$', 'i');
const counted = new RegExp('^(' + quantity + ')(?:\\s*([x×]))?\\s+(.+)$', 'i');
// Only explicit multiplication makes a trailing digit a quantity. Coke 300 stays intact.
const trailingCount = new RegExp(
  '^(.+?)\\s+(?:[x×]\\s*(' + numeric + '|' + spokenQuantity + ')|(' + spokenQuantity + '))$',
  'i'
);
// Avoid interpreting clothing sizes like "2XL shirt" as two L shirts.
const compact = new RegExp('^(' + numeric + ')([x×])((?!x*[ls]\\b)\\S.*)$', 'i');
function tailCount(name) {
  const hit = name.match(trailingCount);
  return hit && [hit[0], hit[1], hit[2] ?? hit[3]];
}
// A delimiter starts at the first space in a run. Keep catalog whitespace intact.
const conjunction = /(?<!\s)\s+and\s+/i;
function counterPair(text) {
  const end = /\s([1-9]\d?)$/.exec(text);
  if (!end) return null;
  const label = text.slice(0, end.index).trimEnd();
  if (!label || /[\d,]/.test(label) || counted.test(text)) return null;
  return [text, label, end[1]];
}
function normalizedNumber(value) {
  return (
    spokenNumber(value) ??
    value.replace(/[०-९௦-௯]/g, (digit) =>
      String(digit.charCodeAt(0) - (digit >= '௦' ? 0x0be6 : 0x0966))
    )
  );
}
const separator = new RegExp(
  '(?:,\\s*(?:and\\s+)?|\\s+and\\s+)(?=' + quantity + '(?:\\s*[x×])?\\s+)',
  'i'
);
const quoteSeparator = new RegExp(
  '(?:,\\s*(?:and\\s+)?|\\s+(?:and|plus)\\s+|(?<![+&])\\s*[&+]\\s*)(?=' +
    quantity +
    '(?:\\s*[x×])?\\s+)',
  'i'
);
const quoteBoundary = new RegExp('\\s+(?=(?:' + numeric + '|' + spokenQuantity + ')\\s+)', 'ig');
const basketSeparator = new RegExp(
  '(?:[,;]\\s*(?:and\\s+)?|\\s+(?:and|[+&])\\s+)(?=(?:' +
    numeric +
    '|' +
    spokenQuantity +
    ')(?:\\s*[x×])?\\s+)',
  'i'
);
const packageSize =
  /\b(\d+(?:\.\d+)?)\s*(?:-\s*)?(millilit(?:er|re)s?|ml|kilograms?|kg|grams?|g|lit(?:er|re)s?|l)\b/i;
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
  if (localCounts.has(key)) return localCounts.get(key);
  const index = small.indexOf(key);
  if (index >= 0) return index + 1;
  const parts = key.split(/[ -]/);
  const decade = tens.indexOf(parts[0]);
  if (decade < 0 || parts.length > 2) return undefined;
  const unit = parts.length === 1 ? 0 : units.indexOf(parts[1]) + 1;
  if (parts.length === 2 && !unit) return undefined;
  return (decade + 2) * 10 + unit;
}

async function chatLines(
  req,
  text,
  {
    deferChoices = false,
    forSale = false,
    channel,
    lookupItem,
    quoteOnly = false,
    shortPlurals = false,
    defaultQty = 1,
  } = {}
) {
  const dashboard = require('../controllers/dashboard.controller');
  const drafts = require('./ask-posnic-sale-draft.service');
  const { activeCatalog, sellableCatalog, catalogMatches } = require('./ask-posnic-catalog');

  let model, items;
  const cache = new Map();
  async function lookup(query) {
    if (query.length > 200) return null;
    if (lookupItem) return lookupItem(query);
    if (cache.has(query)) return cache.get(query);
    model ??= await dashboard.ensureContext(req);
    items ??= await model.getCollection('items');
    let item;
    try {
      item = await drafts.matchItem(model, items, query, { allowMissing: true, forSale, channel });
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
        '\\s*(?:-\\s*)?(?:' +
        alternatives +
        ')' +
        literal(query.slice(size.index + size[0].length)) +
        '$';
      const rows = await catalogMatches(
        items.find(
          model.getContextMatch({
            ...(forSale ? sellableCatalog(channel) : activeCatalog()),
            is_deleted: { $ne: true },
            name: { $regex: pattern, $options: 'i' },
          }),
          { projection: { channel_hours: 1, name: 1, itemid: 1, sku: 1, barcode_id: 1 } }
        ),
        4,
        channel,
        model.timeZone
      );
      if (rows.length > 1) throw Object.assign(drafts.chooseItem(query, rows), { statusCode: 400 });
      item = rows[0];
    }
    cache.set(query, item);
    return item;
  }
  // A spoken plural may differ from the catalog label. Never singularize
  // codes, resolve package conversions, or displace an exact/ambiguous match.
  async function countedProduct(query, qty) {
    if (packageSize.test(query)) return lookup(query);
    if (
      !forSale ||
      channel !== 'pos' ||
      Number(qty) <= 1 ||
      (!/^[a-z][a-z -]*[a-z]{3}s$/i.test(query) && !(shortPlurals && /^[a-z]{3}s$/i.test(query))) ||
      /(?:ss|us)$/i.test(query) ||
      (!quoteOnly && /is$/i.test(query))
    )
      return;
    if (await lookup(query)) return;
    const candidates = [query.slice(0, -1)];
    if (/(?:ches|shes|xes|zes|sses)$/i.test(query)) candidates.push(query.slice(0, -2));
    if (/[^aeiou]ies$/i.test(query)) candidates.push(query.slice(0, -3) + 'y');
    const matches = [];
    for (const name of candidates) {
      const item = await lookup(name);
      if (item && !item.name) return; // Deferred choice or unresolved variant.
      if (item && item.name.toLowerCase() === name.toLowerCase()) matches.push(item);
    }
    if (matches.length === 1) return matches[0];
  }
  const lines = [];
  async function catalogLine(text) {
    const count = text.match(counted) || text.match(compact);
    const tail = tailCount(text);
    return (
      (await lookup(text)) ||
      (tail && (await lookup(tail[1]))) ||
      (count && (await lookup(count[3])))
    );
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
  // Spoken orders may omit the pause between products. Only split a
  // complete, unique catalog interpretation. Numeric sizes stay in names.
  async function spokenBasket(row) {
    const first = counted.exec(row);
    if (!first || row.length > 200 || /,|\s+and\s+/i.test(row)) return;
    const starts = [0];
    const boundary = quoteOnly
      ? quoteBoundary
      : new RegExp('\\s+(?=(?:' + spokenQuantity + ')\\s+)', 'ig');
    for (const hit of row.matchAll(boundary)) {
      if (hit.index > row.length - first[3].length) starts.push(hit.index + hit[0].length);
    }
    if (starts.length < 2 || starts.length > 5 || (await catalogLine(row))) return;
    const ways = new Map([[starts.length, [[]]]]);
    for (let i = starts.length - 1; i >= 0; i--) {
      const paths = [];
      for (let j = starts.length; j > i && paths.length < 2; j--) {
        const rest = ways.get(j);
        if (!rest.length) continue;
        const part = row.slice(starts[i], starts[j]).trim();
        const count = counted.exec(part);
        if (!count || (await lookup(part))) continue;
        const product = await lookup(count[3]);
        if (!product?.name || product.name.toLowerCase() !== count[3].toLowerCase()) continue;
        for (const suffix of rest) paths.push([part, ...suffix]);
      }
      ways.set(i, paths);
    }
    const matches = ways.get(0);
    if (matches.length === 1) return matches[0];
  }
  for (const input of text.trim().split(/\r?\n/)) {
    const row = input.trim();
    if (!row) continue;
    let parts = row.split(quoteOnly ? quoteSeparator : separator);
    if (forSale && channel === 'pos' && parts.length === 1 && !lines.length)
      parts = (await spokenBasket(row)) ?? parts;
    if (forSale && channel === 'pos' && !lookupItem && parts.length > 1 && parts.length <= 30) {
      // Check for catalog names containing numbers and conjunctions before
      // interpreting them as quantities. Cache only proven misses for this order.
      const count = row.match(counted) || row.match(compact);
      const probes = [row, count?.[3], ...parts].filter(
        (q) => q && !packageSize.test(q) && !cache.has(q)
      );
      model ??= await dashboard.ensureContext(req);
      items ??= await model.getCollection('items');
      const missing = await drafts.batchExact(model, items, probes, channel, true);
      for (const query of missing.keys()) cache.set(query, null);
    }
    // A named dish can itself contain a conjunction and a number.
    if (parts.length > 1 && (await catalogLine(row))) parts = [row];
    if (lines.length + parts.length > 30)
      throw Object.assign(new Error('Enter up to 30 item lines.'), { statusCode: 400 });
    const expanded = [];
    for (const part of parts) {
      if ((!part.includes(',') && !conjunction.test(part)) || (await catalogLine(part))) {
        expanded.push(part);
        continue;
      }
      // A comma marks an item boundary. Keep numeric punctuation inside a catalog name.
      const commaParts = part.split(/,(?!\d)\s*(?:and\s+)?/i);
      for (const group of commaParts) {
        const candidates = group.split(conjunction);
        if (candidates.length === 1 || (commaParts.length > 1 && (await catalogLine(group))))
          expanded.push(group);
        else if (candidates.length === 2) expanded.push(...candidates);
        else expanded.push(...(await groupUncountedItems(candidates)));
      }
    }
    parts = expanded;
    // Only repeated name-count pairs indicate counter shorthand. A lone
    // trailing number stays in the name. Exact numbered products still win.
    const paired =
      forSale &&
      channel === 'pos' &&
      parts.length > 1 &&
      parts.every(counterPair);
    if (lines.length + parts.length > 30)
      throw Object.assign(new Error('Enter up to 30 item lines.'), { statusCode: 400 });
    for (const part of parts) {
      const name = part.trim(),
        match = name.match(counted) || name.match(compact);
      const tail = tailCount(name) || (paired && counterPair(name));
      const measured = forSale && channel === 'pos' && measure(name);
      const exact = (measured || match || tail) && (await lookup(name));
      if (measured && !exact) {
        // An exact name or code for the shorter phrase can identify a
        // different package. Do not apply a fractional count to that item.
        const item = await lookup(measured.query);
        if (item && !measured.units.includes(String(item.unit).trim().toLowerCase()))
          throw Object.assign(
            new Error('Check the selling unit and enter the exact SKU and quantity.'),
            { statusCode: 400 }
          );
        lines.push(measured.quantity + ' x ' + (item ? String(item._id) : measured.query));
        continue;
      }
      // A quantity after a numbered product ("7 Up six") belongs to the whole name.
      const suffix =
        tail && !exact && !match?.[2] && (!match || (await lookup(tail[1]))) ? tail : null;
      const hasCount = match && !suffix && !exact;
      const query = hasCount ? match[3] : suffix ? suffix[1] : name;
      const qty = hasCount
        ? /^an?$/i.test(match[1])
          ? 1
          : normalizedNumber(match[1])
        : suffix
          ? normalizedNumber(suffix[2])
          : defaultQty;
      const matched = await countedProduct(query, qty);
      lines.push(qty + ' x ' + (matched ? String(matched._id) : query));
    }
  }
  return lines.join('\n');
}
// Restrict edits to a complete quantity instruction. A numbered product
// remains part of the target, and "by" is distinct from an absolute count.
const adjustmentCount = new RegExp('^(?:' + numeric + '|' + spokenQuantity + ')$', 'i');
const makeCount = new RegExp(
  '^(?:make\\s+(.+?)\\s+|(?:set|change|update)\\s+(it|that|this|(?:the )?(?:qty|quantity))\\s+to\\s+)(' +
    numeric +
    '|' +
    spokenQuantity +
    ')$',
  'i'
);
function cartQuantity(question) {
  const text = question
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/^(?:(?:actually|please)[, ]+|(?:can|could) you )+/i, '')
    .replace(/(?:\s+(?:instead|please))+$/i, '');
  let target,
    raw,
    direction = 0;
  const explicit =
    /^(?:change|set|update|make)\s+(?:(?:the )?(?:quantity|qty)(?: of| for)?\s+(.+?)|(.+?)\s+(?:quantity|qty))\s+to\s+(.+)$/i.exec(
      text
    );
  const relative =
    /^(increase|raise|decrease|reduce|lower)\s+(?:(?:the )?(?:quantity|qty) (?:of |for )?)?(.+?)(?:\s+(?:quantity|qty))?\s+by\s+(.+)$/i.exec(
      text
    );
  const implicit = /^(?:add |remove )?(.+?)\s+(more|less|fewer)(?:\s+(?:of )?(.+))?$/i.exec(text);
  const make = makeCount.exec(text);
  if (explicit) {
    target = explicit[1] || explicit[2];
    raw = explicit[3];
  } else if (relative) {
    if (/\b(?:price|cost|discount|tax|stock|balance|salary|rate|amount)\b|[%₹$]/i.test(text))
      return null;
    direction = /^(increase|raise)$/i.test(relative[1]) ? 1 : -1;
    target = relative[2];
    raw = relative[3];
  } else if (implicit && adjustmentCount.test(implicit[1])) {
    if (/^remove /i.test(text) || (/^add /i.test(text) && !/^more$/i.test(implicit[2])))
      return null;
    direction = /^more$/i.test(implicit[2]) ? 1 : -1;
    target = implicit[3] || 'it';
    raw = implicit[1];
  } else if (
    make &&
    !/\b(?:bill|sale|purchase|invoice|payment|price|discount|stock|tax|order|quote|receipt)\b/i.test(
      make[1] || make[2]
    )
  ) {
    target = make[1] || make[2];
    raw = make[3];
  } else return null;
  return {
    text: target.trim(),
    direction,
    count: adjustmentCount.test(raw) ? Number(normalizedNumber(raw)) : null,
  };
}

// A displayed checkout can supply quantities and exact item IDs only.
// Look up price, tax and stock again under the current operator's permissions.
function checkoutLines(req, previous) {
  const { branch_id, lines_text } = req.body.checkout_draft;
  if (
    (previous &&
      previous.intent !== 'sale_checkout_action' &&
      !(
        previous.checkout_draft_active === true &&
        (['price_estimate', 'item_availability'].includes(previous.intent) ||
          (previous.intent === 'receipt_help' &&
            (previous.customer_pricing || previous.cart_presence))) &&
        previous.scope?.branch_id === branch_id &&
        Array.isArray(previous.basket_context) &&
        previous.basket_context.map(({ qty, id }) => qty + ' x ' + id).join('\n') === lines_text
      )) ||
    branch_id !== String(req.tenantContext.branchId) ||
    typeof lines_text !== 'string' ||
    lines_text.length > 8000 ||
    !lines_text.split('\n').every((line) => /^\d+(?:\.\d+)? x [a-f\d]{24}$/i.test(line))
  )
    throw Object.assign(new Error('Review the basket again in the current outlet.'), {
      statusCode: 409,
    });
  return lines_text;
}

module.exports = {
  checkoutLines,
  cartQuantity,
  chatLines,
  isCounterBasket(text) {
    if (!text) return false;
    const parts = text.split(/,(?!\d)\s*(?:and\s+)?/i).flatMap((part) => part.split(conjunction));
    return parts.length > 1 && parts.length <= 30 && parts.every(counterPair);
  },
  isCountedQuote(text) {
    const first = counted.exec(text);
    return !!first && (quoteSeparator.test(text) || first[3].search(quoteBoundary) > 0);
  },
  spokenNumber,
  // A new receipt needs a leading quantity on every line. Unlike an edit,
  // a trailing number may be part of the product name.
  splitCountedBasket(text) {
    return text.split(basketSeparator).map((part) => {
      const row = counted.exec(part.trim());
      if (!row || /^an?$/i.test(row[1])) return null;
      const qty = Number(normalizedNumber(row[1]));
      return Number.isFinite(qty) && qty > 0 ? { qty, name: row[3].trim() } : null;
    });
  },
  adjacentCount: (prefix) => adjacentCount.exec(prefix)?.[1],
  standaloneQuantity(text) {
    const match = standaloneCount.exec(text);
    return match ? Number(normalizedNumber(match[1])) : undefined;
  },
  countedItem(text) {
    const head = text.match(counted) || text.match(compact);
    const tail = !head && tailCount(text);
    if (!head && !tail) return;
    const raw = head ? head[1] : tail[2];
    return {
      name: head ? head[3] : tail[1],
      quantity: /^an?$/i.test(raw) ? 1 : Number(normalizedNumber(raw)),
    };
  },
  hasTrailingSpokenQuantity: (text) => trailingCount.test(text.trim()),
  measure,
  measuredQuantity(text) {
    const match = /^(.+?)\s+(?:of\s+)?(?:a\s+)?(\S+)$/.exec(text);
    const quantity = match && measures.get(match[1]);
    const units = quantity && require('./ask-posnic-sale-draft.service').sellingUnit(match[2]);
    if (units && ['kg', 'l'].includes(units[0])) return { quantity, units };
  },
  startsWithQuantity: (text) => {
    const first = text.split(/\r?\n/, 1)[0].trim();
    return counted.test(first) || compact.test(first) || !!measure(first);
  },
};
