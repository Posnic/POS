'use strict';

const orderLine = require('../utils/order-line');

// Only explicit whole-basket exclusions may select the complement. A failed
// match must leave the picker empty, never fall back to the entire basket.
const exclusion =
  /^(?:everything|all (?:the )?(?:remaining )?(?:items|products|goods)) (?:except|excluding) (.+)$/i;

// A request identifies a receipt, never a catalog item outside that receipt.
function parse(question) {
  const text = question
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:please|can you|could you|i want to|i need to),? )+/i, '')
    .replace(/,? please$/i, '');
  const trailing =
    /^((?:refund|return|take back) (?:everything|all (?:the )?(?:remaining )?(?:items|products|goods))) ((?:from|on) (?:(?:my|the) )?(?:last|latest|previous|most recent|this|that) (?:sale|checkout|transaction|bill|receipt|invoice)),? ((?:except|excluding) .+)$/i.exec(
      text
    );
  const normalized = trailing ? [trailing[1], trailing[3], trailing[2]].join(' ') : text;
  const m =
    /^(?:refund|return|take back|give me a refund for) (.+?) (?:from|on|off|against|for|in) (?:(?:the|my) )?(?:(last|latest|previous|most recent|this|that) (?:sale|checkout|transaction|bill|receipt|invoice)|(?:receipt|invoice|bill) #?([\w./-]*\d[\w./-]*))$/i.exec(
      normalized
    );
  // Quantity-only follow-ups can use the displayed receipt. Never pick the
  // newest sale when the conversation does not identify a single receipt.
  if (!m) {
    const short = /^(?:refund|return|take back) (.+)$/i.exec(text);
    if (
      short &&
      !/\b(?:from|on|off|against|for|in|bill|receipt|invoice|sale|transaction|last|previous|latest|this|that|it|supplier|purchase|vendor|cancel|void|not|except|excluding|instead)\b/i.test(
        short[1]
      ) &&
      (require('./ai-assist-order-lines').startsWithQuantity(short[1]) ||
        /^(?:all (?:the )?remaining|the rest of the) .+/i.test(short[1]))
    )
      return { field: 'return', requested: short[1], current: true, receiptTopic: true };
    return;
  }
  if (
    /^(?:all|everything|all (?:the )?(?:items|goods|products)|in full|a full refund)$/i.test(m[1])
  )
    return;
  if (/\b(?:supplier|purchase|vendor|cancel|void|instead|not|never|without|do not)\b/i.test(text))
    return;
  if (/\b(?:except|excluding)\b/i.test(text) && !exclusion.test(m[1])) return;
  const current = /^(this|that)$/i.test(m[2]);
  return {
    field: 'return',
    requested: m[1],
    ...(m[3]
      ? { number: m[3] }
      : current
        ? { current: true, receiptTopic: true }
        : /\bmy (?:last|latest|previous|most recent)\b/i.test(text)
          ? { mine: true }
          : {}),
  };
}

// Derive whole-receipt scope from the operator alone. Any extra clause,
// amount, condition or exclusion requires an explicit item selection.
const entireReceipt = Symbol('entire receipt');
// Keep the receipt, merchandise scope and operation bound together. A provider
// may omit any of these or mistake a request to change a sale for a lookup.
const spanishReceipt =
  /^(?:(?:la última (?:factura|venta|transacción)(?: registrada| emitida)?|el último (?:recibo(?: emitido)?|comprobante(?: de venta)?))|(?:la (?:factura|venta|transacción)|el recibo) más reciente)$/u;
const spanishReturn =
  /^¿?(?:(?:puedes|podrías) )?(?:prepar(?:a[rs]?|e)|proces(?:a[rs]?|e)|gestion(?:a[rs]?|e)|realiza[rs]?) (?:un |una |el |la )?(?:devolución (?:completa|íntegra|total)|reembolso (?:completo|íntegro|total)) (?:de|por|para) (?:todos los (?:artículos|productos) de )?(.+)$/u;
const hinglishReturn =
  /^(?:(?:arre |are )?(?:bhai|yaar),? )?(?:last|latest|previous|pichle|pichhle) (?:sales? receipt|bill|receipt|sale|invoice) (?:ke (?:saare|sare|sab|sabhi) (?:items?|products?|saa?maa?n) ka |ka )(?:full|poora|pura) (?:refund|paisa wapas|paise wapas) (?:(?:taiyaar|tayyar|taiyar|tayar|karne ka arrangement) )?(?:karo|kar do)$/u;
function localizedWholeReturn(question) {
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/^"([^"]+)"$|^“([^”]+)”$/u, '$1$2')
    .replace(/[.!?।]+$/u, '');
  if (require('./ai-assist-receipt-language').operation(text) === 'refund') return true;
  const spanish = spanishReturn.exec(
    text.replace(/\bdel último (recibo|comprobante(?: de venta)?)/u, 'de el último $1')
  );
  return spanish ? spanishReceipt.test(spanish[1]) : hinglishReturn.test(text);
}
// Whole-bill previews must consume the complete request. These grammars
// deliberately exclude amounts, named products, conditions and exceptions.
const wholeBill = [
  /^(?:(?:i |we )?(?:want|need) to )?(?:(?:issue|process|prepare|start) )?(?:a )?(?:full|complete) (?:refund|return|reimbursement)(?: for| on| of)? (?:(?:everything|all (?:the )?(?:items|products|goods)) (?:(?:bought|purchased) )?(?:on|from) )?(?:the )?(?:last|latest|previous|most recent|this|that) (?:sales? receipt|receipt|invoice|bill|sale|checkout|transaction)(?:[.] all items back)?$/,
  /^(?:(?:i |we )?(?:want|need) to )?(?:refund|return) (?:the )?(?:whole|entire) (?:last|latest|previous|most recent) (?:receipt|sale|bill|invoice|checkout)$/,
  /^(?:prépare|effectue) (?:un )?remboursement (?:intégral|complet) (?:pour|de) (?:(?:tous les articles de|tout ce qui a été acheté sur) )?(?:la dernière (?:vente|facture)|le dernier (?:ticket|reçu))$/,
  /^mache eine vollständige rückerstattung für (?:alle artikel der letzten (?:rechnung|quittung)|den letzten verkauf) fertig$/,
  /^bereite eine vollständige rückerstattung für (?:alle artikel der letzten (?:verkaufsrechnung|rechnung|(?:verkaufs)?quittung)|den letzten verkauf) vor$/,
  /^(?:prepare|prepara|processe) (?:uma? )?devolução (?:completa|integral) (?:para cada produto |de todos os produtos )?do último (?:recibo(?: fiscal)?|cupom fiscal)$/,
  /^(?:prepare|prepara|processe) (?:um |o )?reembolso (?:completo|integral) (?:para|de) (?:todos os itens do |o |do )último (?:recibo(?: de venda)?|cupom fiscal)$/,
  /^(?:सबसे हालिया|पिछली|आखिरी|सबसे नई) बिक्री(?: की)?(?: रसीद)? (?:(?:के आधार पर|के|से) सभी (?:आइटम(?:्स)?|सामानों) का |का )(?:पूरा|पूर्ण) (?:रिफंड|प्रतिपूर्ति) (?:तैयार )?(?:करो|करें)$/,
  /^(?:(?:மிக )?சமீபத்தில் பதிவான|கடைசி|முந்தைய) (?:விற்பனை )?ரசீட்டில் உள்ள (?:அனைத்து|எல்லா) பொருட்களுக்கும் முழு (?:திருப்பிச் செலுத்தலை|ரீஃபண்ட்|திருப்பீடு) (?:(?:தயார் )?செய்யவும்|தயாரி)$/,
  /^(?:சமீபத்தில் விற்கப்பட்ட|கடைசி|முந்தைய) பில் முழுவதையும் திருப்பி (?:செலவு தயார் செய்யவும்|செலுத்தவும்)$/,
];
function fullScope(question) {
  const text = question
    .toLowerCase()
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?।]+$/, '')
    .replace(/^(?:please |(?:can|could|would) you )/, '')
    .replace(
      /[.!?] (?:can|could|would) you (?:bring up|open|start|prepare) (?:the |a )?(?:return|refund)$/,
      ''
    );
  if (localizedWholeReturn(question)) return true;
  if (wholeBill.some((pattern) => pattern.test(text))) return true;
  const request = text.replace(
    /^(?:(?:the )?(?:customer|shopper|buyer) (?:wants|requested|needs) (?:their )?money back for |(?:(?:start|prepare|issue|process) (?:a )?)?(?:reimbursement|refund|return)(?: for)? )/,
    ''
  );
  if (request === text) return false;
  const target = request
    .replace(/^(?:everything|all (?:the )?(?:items|products|goods)) (?:on|from|in) /, '')
    .replace(/ in full$/, '');
  return (
    request !== target &&
    /^(?:the |my )?(?:latest|last|previous|most recent|this|that) (?:receipt|bill|invoice|sale|checkout|ticket|transaction)$/.test(
      target
    )
  );
}

// Accept only whole, original words. Dropping part of an item list or
// changing its quantity must lead to manual selection, never an approval.
function literalGoods(question, goods, lines, skus) {
  if (fullScope(question)) return entireReceipt;
  if (typeof goods !== 'string' || !goods.trim()) return;
  const text = question.toLowerCase(),
    part = goods.trim().toLowerCase();
  const start = text.indexOf(part),
    end = start + part.length;
  if (
    start < 0 ||
    text.lastIndexOf(part) !== start ||
    /[\p{L}\p{M}\p{N}_-]/u.test((text[start - 1] || '') + (text[end] || ''))
  )
    return;
  const counts = require('./ai-assist-order-lines');
  const prefix = text.slice(0, start);
  // Some providers omit a spoken count (especially "one"). Restore only
  // the operator's adjacent words, never a generated or translated count.
  const adjacent = counts.adjacentCount(prefix);
  const value = adjacent ? adjacent + ' ' + part : part;
  const tail = text.slice(end);
  // Do not accept a truncated variant name ("Tea" from "Tea Gold")
  // or a second unnamed item. Operators can still choose from the receipt.
  if (
    tail.trim() &&
    !/^\s*(?:[?.!।]*$|(?:from|on|off|against|for|in)\s+(?:(?:the|my|our)\s+)?(?:last|latest|most recent|previous|this|that)\s+(?:sale|bill|receipt|checkout|transaction|invoice)\b|please[?.!]*$|वापस|रिफंड|திரும்ப|திருப்பி|ka\s+paisa\s+wapas)/iu.test(
      tail
    )
  )
    return;
  const rest = (adjacent ? prefix.slice(0, prefix.lastIndexOf(adjacent)) : prefix) + ' ' + tail;
  if (
    /[\p{N}₹$%]|\b(?:and|plus|aur|except|excluding|but|minus|all|remaining|rest|half|double|extra|only if|unless|instead|without|each|dozen|or|not|never|sku)\b|&|और|छोड़|नहीं|மற்றும்|தவிர|வேண்டாம்/iu.test(
      rest
    )
  )
    return;
  const words = rest.split(/[^\p{L}\p{M}]+/u).filter(Boolean);
  if (words.some((w) => counts.spokenNumber(w) !== undefined)) return;
  const outside = ' ' + words.join(' ') + ' ';
  for (const name of [...lines.map((line) => line.item_name), ...skus.values()]) {
    if (!name) continue;
    const lower = String(name).toLowerCase();
    if (outside.includes(' ' + lower + ' ')) return;
    if (text.includes(lower) && !part.includes(lower) && lower.includes(' ')) return;
  }
  return value;
}

const clean = (value) => String(value).trim().replace(/\s+/g, ' ').toLowerCase();
function receiptIndex(lines, skus, translations) {
  const rows = lines.map((line) => {
    const key = orderLine.key(line);
    const aliases = (translations?.get(orderLine.product(line)) || []).map(clean);
    return {
      key,
      aliases,
      name: clean(line.item_name || ''),
      sku: clean(skus.get(key) || ''),
      max: Number(line.item_quantity),
    };
  });
  const match = (query) => {
    const sku = /^sku\s+(.+)$/i.exec(query);
    if (sku) return rows.filter((r) => r.sku === sku[1]);
    if (translations) {
      // Require a unique receipt line across original and translated names.
      // Include common plural and Tamil locative forms in the same ambiguity check.
      return rows.filter(
        (r) =>
          r.sku === query ||
          [r.name, ...r.aliases].some(
            (name) =>
              name &&
              (name === query ||
                name + 's' === query ||
                (name.endsWith('க்') && name + 'கில்' === query) ||
                (name.endsWith('்') && name.slice(0, -1) + 'ில்' === query))
          )
      );
    }
    const exact = rows.filter((r) => r.name === query || r.sku === query);
    return exact.length ? exact : rows.filter((r) => r.name && r.name + 's' === query);
  };
  return { rows, match };
}

function resolve(requested, lines, skus, count, translations, { singleCheckout = false } = {}) {
  const manual = { expected_return_count: count, selection: [] };
  if (!requested) return manual;
  const { rows, match } = receiptIndex(lines, skus, translations);
  if (
    !rows.length ||
    rows.some((r) => !r.key) ||
    new Set(rows.map((r) => r.key)).size !== rows.length
  )
    return manual;
  if (requested === entireReceipt) {
    if (rows.some((r) => !Number.isFinite(r.max) || r.max <= 0)) return manual;
    return {
      expected_return_count: count,
      selection: rows.map(({ key, max }) => ({ key, quantity: max })),
    };
  }
  const excluded = exclusion.exec(clean(requested));
  if (excluded) {
    const phrase = excluded[1];
    if (
      /\b(?:except|excluding|unless|instead|from|against|minus|but|only|never|not)\b/.test(phrase)
    )
      return manual;
    const pieces = phrase.split(/,\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+/);
    const whole = match(phrase);
    // "Salt and pepper" could also describe separate salt and pepper lines.
    if (whole.length && pieces.length > 1 && pieces.every((piece) => match(piece).length))
      return manual;
    const keep = new Set();
    for (const piece of whole.length ? [phrase] : pieces) {
      const exact = match(piece);
      if (!piece || exact.length !== 1 || keep.has(exact[0].key)) return manual;
      keep.add(exact[0].key);
    }
    if (rows.some((row) => !Number.isFinite(row.max) || row.max <= 0)) return manual;
    const selection = rows
      .filter((row) => !keep.has(row.key))
      .map((row) => ({ key: row.key, quantity: row.max }));
    if (!selection.length) return manual;
    return { expected_return_count: count, selection };
  }
  const cleanRequest = clean(requested).replace(/^(?:only|just) /, '');
  // Match the complete label before interpreting conjunctions as line breaks.
  // A quantity followed by "Salt & Pepper" still describes a single product.
  const countedItem = require('./ai-assist-order-lines').countedItem;
  function candidate(part) {
    const literal = match(part);
    if (literal.length) return { matches: literal, quantity: 1, implicit: true };
    // Resolve relative quantities against the remaining receipt line only.
    // Never round a fraction into a return or silently skip a conflicting count.
    if (part === 'one of two')
      return { matches: rows.length === 1 && rows[0].max === 2 ? rows : [], quantity: 1 };
    const share = /^(half|a third|a quarter) (?:of )?(?:the )?(.+)$/.exec(part);
    if (share) {
      const matches = match(share[2]);
      const divisor = share[1] === 'half' ? 2 : share[1] === 'a third' ? 3 : 4;
      const quantity = matches[0]?.max / divisor;
      return { matches, quantity: Number.isSafeInteger(quantity) ? quantity : null };
    }
    if (/^all but /.test(part)) {
      // With other lines present, "all" could also refer to the basket.
      const keep = countedItem(part.slice(8));
      if (rows.length !== 1 || !Number.isSafeInteger(keep?.quantity) || keep.quantity <= 0)
        return { matches: [] };
      const matches = match(keep.name);
      const quantity = matches[0]?.max - keep.quantity;
      return { matches, quantity: Number.isSafeInteger(quantity) ? quantity : null };
    }
    const rest = /^(?:all (?:the )?(?:remaining )?|the rest of (?:the )?)(.+)$/.exec(part);
    if (rest) {
      const matches = match(rest[1]);
      return { matches, quantity: matches[0]?.max, remainder: true };
    }
    const counted = countedItem(part);
    if (!counted) return { matches: [] };
    let matches = match(counted.name);
    if (
      singleCheckout &&
      !matches.length &&
      rows.length === 1 &&
      /^(?:of )?(?:them|those|these)$/.test(counted.name)
    )
      matches = rows;
    if (!matches.length && /^of the /.test(counted.name)) matches = match(counted.name.slice(7));
    if (!matches.length && /^of (?:the )?/.test(counted.name)) {
      const total = countedItem(counted.name.replace(/^of (?:the )?/, ''));
      if (total && Number.isSafeInteger(total.quantity) && Number.isSafeInteger(counted.quantity)) {
        const candidates = match(total.name);
        if (candidates.length === 1 && candidates[0].max === total.quantity) matches = candidates;
      }
    }
    return { matches, quantity: counted.quantity };
  }
  const parts = candidate(cleanRequest).matches.length
    ? [cleanRequest]
    : cleanRequest.split(
        /,\s*(?:(?:and|plus|&|और|aur|மற்றும்)\s+)?|\s+(?:and|plus|&|और|aur|மற்றும்)\s+/
      );
  const selection = [];
  if (parts.length > rows.length) return manual;
  const candidates = parts.map(candidate);
  // "All tea and coffee" leaves the scope of "all" uncertain.
  if (candidates.some((c) => c.remainder) && candidates.some((c) => c.implicit)) return manual;
  for (const { matches, quantity } of candidates) {
    const line = matches[0];
    if (
      matches.length !== 1 ||
      !Number.isFinite(line.max) ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > line.max ||
      selection.some((s) => s.key === line.key)
    )
      return manual;
    selection.push({ key: line.key, quantity });
  }
  return { expected_return_count: count, selection };
}
function correction(text) {
  const q = text
    .trim()
    .replace(/[.?!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |actually,? )+/i, '');
  // Only the controller can attach a correction to an immediately preceding
  // return draft. A complete reply replaces the previous selection, never adds
  // to it. Retain the literal wording for product-label ambiguity checks.
  const scope =
    /^(?:(?:select|refund|return|take back) )?(all(?: of them| (?:the )?(?:remaining )?(?:items|goods|products|lines))?|everything|it all|(?:the )?(?:whole|entire) (?:bill|receipt|sale)|(?:a )?full (?:refund|return))(?: (?:except|excluding|but) (.+?))?(?: instead)?$/i.exec(
      q
    );
  if (scope)
    return {
      operation: 'scope',
      goods: scope[2] ? 'everything except ' + scope[2] : scope[1],
      literal: scope[1],
      exclude: !!scope[2],
    };
  const keep = /^(?:also )?keep (?:the )?(.+?)(?: too| as well)?$/i.exec(q);
  const add = /^(?:also (?:return|refund) (.+)|(?:return|refund) (.+?) (?:too|as well))$/i.exec(q);
  if (keep) return { operation: 'keep', goods: keep[1] };
  if (add)
    return {
      operation: 'add',
      goods: add[1] || add[2],
      literal: add[2] && q.replace(/^(?:return|refund) /i, ''),
    };
  const swap = /^(?:replace (.+?) with (.+)|swap (.+?) for (.+))$/i.exec(q);
  if (swap) return { operation: 'replace', source: swap[1] || swap[3], goods: swap[2] || swap[4] };
  const instead = /^(?:return|refund) (.+?) instead of (.+)$/i.exec(q);
  if (instead)
    return {
      operation: 'replace',
      source: instead[2],
      goods: instead[1],
      literal: q.replace(/^(?:return|refund) /i, ''),
    };
  const relative = /^(?:refund|return|take back) (.+? (?:more|less|fewer)\b.*)$/i.exec(q);
  const edit = require('./ai-assist-order-lines').cartQuantity(relative?.[1] || q);
  if (edit)
    return {
      operation: 'quantity',
      goods: edit.text,
      count: edit.count,
      direction: edit.direction,
      literal: relative?.[1],
    };
}

function revise(change, prior, lines, skus, count, version) {
  const manual = { expected_return_count: count, selection: [] };
  if (
    !Array.isArray(prior?.selection) ||
    !version ||
    prior.expected_version !== version ||
    prior.expected_return_count !== count
  )
    return manual;
  if (change.operation === 'scope') {
    const { match } = receiptIndex(lines, skus);
    if (match(clean(change.literal)).length || prior.damage) return manual;
    return resolve(change.exclude ? change.goods : entireReceipt, lines, skus, count);
  }
  if (!prior.selection.length) return manual;
  if (change.operation === 'quantity') {
    // A correction may only change one already selected receipt line.
    // Match against the entire bill so a duplicate name cannot silently
    // identify one SKU just because it was selected on the previous turn.
    const { rows, match } = receiptIndex(lines, skus);
    // A relative phrase can itself be a product label, e.g. "One More Tea".
    if (change.literal && match(clean(change.literal)).length) return manual;
    const target = clean(change.goods);
    const implicit = /^(?:it|that|this|(?:the )?(?:qty|quantity))$/.test(target);
    if (implicit && prior.selection.length !== 1) return manual;
    if (new Set(rows.map((r) => r.key)).size !== rows.length) return manual;
    const matches = implicit ? rows.filter((r) => r.key === prior.selection[0].key) : match(target);
    if (
      matches.length !== 1 ||
      !matches[0].key ||
      !Number.isFinite(change.count) ||
      change.count <= 0
    )
      return manual;
    const row = matches[0];
    const current = prior.selection.find((s) => s.key === row.key);
    if (!current || !Number.isFinite(row.max)) return manual;
    const mills = (value) => Math.round(value * 1000);
    const units = change.direction
      ? mills(current.quantity) + change.direction * mills(change.count)
      : mills(change.count);
    if (
      !Number.isSafeInteger(units) ||
      units <= 0 ||
      units / 1000 > row.max ||
      mills(change.count) / 1000 !== change.count
    )
      return manual;
    const selection = prior.selection.map((s) =>
      s.key === row.key ? { key: s.key, quantity: units / 1000 } : s
    );
    return { expected_return_count: count, selection };
  }
  if (exclusion.test(change.goods)) return manual;
  // A suffix like "too" may be part of a real product name.
  if (change.literal && resolve(change.literal, lines, skus, count).selection.length) return manual;
  const changes = resolve(change.goods, lines, skus, count).selection;
  if (!changes.length) return manual;
  const selected = new Map(prior.selection.map(({ key, quantity }) => [key, quantity]));
  if (change.operation === 'replace') {
    // A swap is one for one unless the customer specifies a new count.
    const { rows, match } = receiptIndex(lines, skus);
    const source = match(clean(change.source));
    if (source.length !== 1 || !selected.has(source[0].key) || changes.length !== 1) return manual;
    const target = changes[0];
    if (selected.has(target.key)) return manual;
    const row = rows.find((r) => r.key === target.key);
    const quantity = match(clean(change.goods)).length
      ? selected.get(source[0].key)
      : target.quantity;
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > row.max) return manual;
    const selection = prior.selection.map((s) =>
      s.key === source[0].key ? { key: target.key, quantity } : s
    );
    return { expected_return_count: count, selection };
  }
  if (change.operation === 'keep') {
    // A product exclusion removes the whole requested line. Never interpret
    // a count like "keep two" as a request to remove all units.
    if (
      require('./ai-assist-order-lines').startsWithQuantity(change.goods) ||
      /(?:,\s*|\s+(?:and|plus|&)\s+)/i.test(change.goods)
    )
      return manual;
    for (const { key } of changes) if (!selected.delete(key)) return manual;
  } else {
    for (const { key, quantity } of changes) {
      if (selected.has(key)) return manual;
      selected.set(key, quantity);
    }
  }
  return {
    expected_return_count: count,
    selection: [...selected].map(([key, quantity]) => ({ key, quantity })),
  };
}

module.exports = {
  localizedWholeReturn,
  parse,
  correction,
  revise,
  resolve,
  literalGoods,
  entireReceipt,
  isExclusion: (value) => typeof value === 'string' && exclusion.test(value),
};
