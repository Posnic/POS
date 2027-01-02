'use strict';

const {
  catalogNumber,
  catalogExpression,
  outletDay,
  expiryIssue,
} = require('./ai-assist-sale-values');
const platform = require('./ask-posnic-platform.service');
const { allowed } = require('./ai-assist-operator');
const {
  chatLines,
  isCountedQuote,
  isCounterBasket,
  startsWithQuantity,
  checkoutLines,
  countedItem,
  measuredQuantity,
  standaloneQuantity,
} = require('./ai-assist-order-lines');
const drafts = require('./ask-posnic-sale-draft.service');
const { priceBasket, quoteBasis, basketBasis } = require('./ai-assist-cash-sales');
const dashboard = require('../controllers/dashboard.controller');
const clarification = require('./ai-assist-quote-clarification');
const taxComparison = require('./ai-assist-tax-comparison');
const productPrice = require('./ai-assist-product-price-question');
const inventoryLanguage = require('./ai-assist-on-hand');

// Parse the same tax qualifiers for named items and conversational references.
// Keep the original question intact for stock, reports and sale actions.
function priceSubject(value) {
  return value.replace(
    /\s+(?:incl\.?|including|with|after|plus)\s+(?:(?:all|the)\s+)?(?:applicable\s+)?(?:tax(?:es)?|GST)$/i,
    ''
  );
}

// Normalize the position of the tax qualifier, leaving quantities and named
// items for the same catalog and current-quote checks as a full question.
function inclusivePriceRead(text) {
  const phrase = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/ (?:pls|please)$/i, '');
  const taxFirst =
    /^(?:inc(?:l)?\.?|including|with|after) (gst|tax|vat)[, ]+how much( for .+)?$/i.exec(phrase);
  const normalized = taxFirst
    ? 'how much' + (taxFirst[2] || '') + ' including ' + taxFirst[1]
    : phrase.replace(/ inc(?:l)?\.? (gst|tax|vat)$/i, ' including $1');
  const qualifier = / (?:including|with|after) (gst|tax|vat)$/i.exec(normalized);
  if (!qualifier) return text;
  const subject = normalized.slice(0, qualifier.index);
  // "Its price" refers to one unit even after quoting several units.
  if (/^(?:what(?: is|['’]?s) )?its price$/i.test(subject))
    return 'what is its price including ' + qualifier[1];
  if (/^(?:how much|(?:what(?: is|['’]?s) )?(?:the )?(?:total |final )?price)$/i.test(subject))
    return 'price including ' + qualifier[1];
  const item = /^(?:what(?: is|['’]?s) )?(?:the )?price (?:of|for) (.+)$/i.exec(subject);
  const target = item?.[1] || (normalized !== phrase && /^how much for (.+)$/i.exec(subject)?.[1]);
  if (target) return 'How much including ' + qualifier[1] + ' for ' + target;
  if (/ (?:price|rate)$/i.test(subject)) return normalized;
  return text;
}

// Normalize tax-first and product-first counter questions into the same
// price read. Do not turn a price change or a tax instruction into a quote.
function taxPriceQuestion(text) {
  const named =
    /^(?:([a-z0-9][\w .'-]{0,80}) how much|([1-9]\d{0,3} [\w .'-]{1,80}) (?:incl\.?|with|including) (?:gst|tax|vat))$/i.exec(
      text
    );
  if (
    named &&
    !/\b(?:buy|order|sell|add|remove|change|set|paid|spent|sales?|purchase|profit|margin|stock|cost|bill|invoice|discount|tax|gst|vat|today|yesterday|week|month|year|customer|supplier|refund|cash|credit|payment|balance)\b/i.test(
      text.replace(/ (?:incl\.?|with|including) (?:gst|tax|vat)$/i, '')
    )
  ) {
    const item = named[1] || named[2];
    if (countedItem(item.toLowerCase())) return 'How much for ' + item + ' including tax';
  }
  const before = /^how much (?:including|with|after) (?:tax|gst|vat) for (.+)$/i.exec(text);
  const after =
    /^(?:please )?(?:check|show(?: me)?|tell me) (?:the )?(.+?) (?:selling )?price (?:including|with|after) (?:tax|gst)$/i.exec(
      text
    );
  const name = (before || after)?.[1];
  if (
    !name ||
    /^(?:set|change|update|add|increase|reduce|compare|discount|purchase|cost|the|what|which|how|why)\b/i.test(
      name
    ) ||
    /\b(?:sales?|reports?|profit|margin|purchase|supplier|discount|yesterday|today|last week|this month)\b/i.test(
      name
    )
  )
    return;
  return 'How much for ' + name + ' including tax';
}

// Normalize the question around a counted basket. Leave product names
// intact until the catalog has had a chance to match the entire line.
function countedQuote(text) {
  if (
    text.length > 350 ||
    /[;\r\n]|\b(?:or|then|refund|send|charge|create|record|change|update|profit|margin)\b/i.test(
      text
    )
  )
    return;
  const clean = text.replace(/\s+(?:please|pls)$/i, '');
  const spokenCost = /^(?:how much|what) (?:will|would|does|do) (.+) cost(?: me)?$/i.exec(
    priceSubject(clean)
  );
  if (
    spokenCost &&
    !/^(?:it|that|this|those|them|these|the order|the basket|the rest|everything)$/i.test(
      spokenCost[1]
    ) &&
    !/[,;]|\b(?:add|buy|buying|sell|selling|pay|order|purchase|supplier|delivery|stock|inventory|revenue|expense|labour|labor|sales?|sold|discount|price|cost|increase|reduce|set|yesterday|today|tomorrow|week|month|year|tax|gst|vat)\b/i.test(
      spokenCost[1]
    ) &&
    validStockName(spokenCost[1])
  )
    return 'How much for ' + spokenCost[1] + ' including tax';
  const lead =
    /^(?:how much (?:to pay for|for|is|are)|(?:what(?:['’]?s| is) the )?(?:total|price|cost) (?:for|of))\s+(.+)$/i.exec(
      clean
    );
  const tail =
    !lead &&
    /^(?:(?:customer wants|if (?:i|we) sell) )?(.+?)\s+(?:total|price|how much(?: in total| (?:with|including) (?:tax|gst)| will (?:the )?customer pay)?)$/i.exec(
      clean
    );
  const cost = /^what (?:do|would|will) (.+?) cost$/i.exec(clean);
  let lines = (lead || tail || cost)?.[1];
  if (!lines || !isCountedQuote(lines)) return;
  lines = lines.replace(
    /\s+(?:less (\d{1,3}(?:\.\d{1,2})?%)|after (\d{1,3}(?:\.\d{1,2})?%) (?:off|discount))$/i,
    ' with $1$2 discount'
  );
  return 'How much for ' + lines;
}

function basket(question) {
  const text = question.trim().replace(/[?.!]$/, '');
  const priced =
    /^(?:(?:please\s+)?(?:calculate|estimate|show me|give me)\s+(?:the\s+)?(?:total|price|cost)(?:\s+(?:including|with|after)\s+(?:applicable\s+)?(?:tax(?:es)?|GST))?\s+(?:of|for)|how much (?:for|are|is)|price (?:of|for)|what(?:['’]?s| is) the (?:price|cost|total) (?:of|for))\s+([\s\S]+)$/i.exec(
      text
    );
  const cost = !priced && /^what does (.+?) cost (?:with|including|after) (?:tax|GST)$/i.exec(text);
  if (!priced && !cost) return null;
  const query = priced ? priceSubject(priced[1]) : cost[1];
  // Historical totals and operational metrics have their own scoped report handlers.
  if (
    /\b(?:sales?|transactions?|revenue|profit|inventory|stock|invoices?|bills?|purchases?|refunds?|yesterday|today|this (?:month|week)|last (?:month|week))\b/i.test(
      query
    )
  )
    return null;
  return query;
}

// Find distinct SKUs for the entire shortage. An earlier choice may have
// to move to its next best match so a more constrained line can be filled.
function planReplacements(groups) {
  const owners = new Map();
  function assign(group, seen) {
    for (const option of group) {
      if (seen.has(option.id)) continue;
      seen.add(option.id);
      const owner = owners.get(option.id);
      if (!owner || assign(owner, seen)) {
        owners.set(option.id, group);
        return true;
      }
    }
    return false;
  }
  groups.sort((a, b) => a.length - b.length);
  if (groups.length < 2 || !groups[0].length) return;
  const choices = new Map();
  if (groups.every((group) => assign(group, new Set()))) {
    for (const [id, group] of owners)
      choices.set(
        group,
        group.find((option) => option.id === id)
      );
  } else {
    // Shared variants can cover several lines only up to the combined stock
    // and POS quantity limit. Bound the search even for dense catalogues.
    const used = new Map();
    let budget = 5000;
    function allocate(index) {
      if (index === groups.length) return true;
      const group = groups[index];
      for (const option of group) {
        if (--budget < 0) return false;
        const previous = used.get(option.id) || 0;
        const next = previous + Math.round(option.qty * 1000);
        if (next / 1000 > Math.min(100000, option.stock)) continue;
        used.set(option.id, next);
        if (allocate(index + 1)) {
          choices.set(group, option);
          return true;
        }
        used.set(option.id, previous);
      }
      return false;
    }
    if (!allocate(0)) return;
  }
  for (const [group, choice] of choices) {
    choice.recommended = true;
    if (group.indexOf(choice) >= 3) group[2] = choice;
  }
}

async function stockAlternatives(model, items, explicitlyRequested, today, shortages, listed) {
  const { sellableCatalog, catalogMatches } = require('./ask-posnic-catalog');
  const catalog = await model.getCollection('items');
  const groups = [],
    required = [];
  for (const { item, qty } of items) {
    const available = catalogNumber(item.available_quantity);
    const needed =
      expiryIssue(item.items_expiry_date, today) ||
      (String(item.track_inventory) === 'true' && Number.isFinite(available) && available < qty);
    if (!explicitlyRequested && !needed) continue;
    const family = item.variant_group_id
      ? { variant_group_id: item.variant_group_id }
      : item.variant_parent_name
        ? { variant_parent_name: item.variant_parent_name }
        : null;
    if (!family) continue;
    const match = model.getContextMatch({
      ...sellableCatalog('pos'),
      ...family,
      _id: {
        $nin: items.map((row) => row.item._id),
        ...(listed && { $in: listed.map((id) => new (require('mongodb').ObjectId)(id)) }),
      },
      track_inventory: { $in: [true, 'true'] },
    });
    const cursor = catalog.aggregate([
      { $match: match },
      {
        $project: {
          name: 1,
          channel_hours: 1,
          open_price: 1,
          selling_price: 1,
          tax: 1,
          tax_type: 1,
          unit: 1,
          discount_amount: 1,
          discount_percentage: 1,
          items_expiry_date: 1,
          track_inventory: 1,
          negative_stock: 1,
          available_quantity: 1,
          price: catalogExpression('$selling_price'),
          stock: catalogExpression('$available_quantity'),
        },
      },
      {
        $match: {
          stock: { $gte: qty, $lte: Number.MAX_SAFE_INTEGER },
          price: { $gte: 0, $lte: Number.MAX_SAFE_INTEGER },
        },
      },
      {
        $set: {
          priceDifference: {
            $abs: { $subtract: ['$price', catalogNumber(item.selling_price) || 0] },
          },
        },
      },
      { $sort: { priceDifference: 1, name: 1, _id: 1 } },
    ]);
    const group = [];
    groups.push(group);
    if (needed) required.push(group);
    const unit = String(item.unit || '')
      .trim()
      .toLowerCase();
    const aliases = drafts.sellingUnit(unit);
    for (const choice of await catalogMatches(
      cursor,
      needed ? Math.max(3, shortages) : 3,
      'pos',
      model.timeZone,
      (candidate) => {
        const other = String(candidate.unit || '')
          .trim()
          .toLowerCase();
        return (
          (other === unit || aliases?.includes(other)) &&
          drafts.eligibleAlternative(candidate, qty, today)
        );
      }
    ))
      group.push({
        original: String(item._id),
        id: String(choice._id),
        from: item.name,
        to: choice.name,
        stock: choice.stock,
        price: choice.price,
        ...(listed && { line: drafts.catalogLine(choice, qty, true, true, undefined, today) }),
        qty,
      });
  }
  if (required.length === shortages) planReplacements(required);
  return groups.flatMap((group) => group.slice(0, 3));
}

// Resolve a count without assuming a minimum selling quantity. Preserve
// numbers in product names and keep historical and aggregate questions separate.
// "Already" asks about a listing even for an item without stock tracking.
// Match only the surrounding words, leaving product spellings intact.
function listingShorthand(text) {
  if (/\b(?:available|stock|on hand|left)\b/i.test(text)) return;
  return (
    /^already (.+?) irukk?a$/i.exec(text) ||
    /^(.+?) already (?:irukk?a|(?:there )?ah)$/i.exec(text) ||
    /^(?:do )?(?:we|i|you) (?:hv|hav|have) (.+?) (?:alrdy|alredy|already)$/i.exec(text)
  );
}

function onHandItem(text) {
  text = text.replace(/^do (?:we|you|i) track (?:stock|inventory) for (.+)$/i, 'stock for $1');
  const input = text
    .replace(/^(?:please\s+|(?:can|could) you\s+)+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (listingShorthand(input)) return null;
  const capacity = /^how (?:many|much) (.+?) can (?:i|we) sell(?: (?:right )?now)?$/i.exec(input);
  if (
    capacity &&
    /^(?:units?|pieces?|these|those|them|it|of (?:these|those|them|it))$|\b(?:and|or|then|today|tomorrow|this week|next week|for|at|by|per|price|worth|from|with|before|after)\b/i.test(
      capacity[1]
    )
  )
    return null;
  const short =
    /^(?:do (?:we|you|i) still have|have (?:we|you) still got) (.+?)(?: (?:left|available|in stock|on hand))?$/i.exec(
      input
    ) ||
    /^how many (?:bottles|boxes|cases|cans|packs|packets|cartons|bags|pieces) of (.+?) (?:(?:(?:is|are) )?(?:in stock|on hand|left|remaining)|do (?:we|you|i) have(?: left)?)$/i.exec(
      input
    ) ||
    /^(?:is|are) (.+?) available (?:right )?now$/i.exec(input) ||
    /^(?:do )?(?:we|you|i) have (.+?) (?:right )?now$/i.exec(input) ||
    /^stock (?!of |for )([\p{L}\p{N}][\p{L}\p{M}\p{N}-]*)$/iu.exec(input) ||
    /^how (?:much|many) (.+?) (?:(?:have )?(?:we|you|i) got|(?:do )?(?:we|you|i) have)(?: left)?$/i.exec(
      input
    ) ||
    /^(?:is |are )?(.+?) (?:finished|sold out|out of stock)$/i.exec(input) ||
    /^what(?:['’]s| is) left of (.+)$/i.exec(input) ||
    /^([\p{L}\p{N}][\p{L}\p{M}\p{N}-]*) stock$/iu.exec(input) ||
    /^(.+?) (?:stock (?:right now|now|balance|available|evlo|irukk?a)|qty(?: (?:please|pls|plz))?|availability|irukk?a)$/i.exec(
      input
    );
  if (
    short &&
    !/[,;+\n]|\b(?:stock|positions?|levels?|reports?|history|valuation|movements?|age?ing|status|summary|details|alerts?|counts|adjustments?|tracking|management|overview|balances?|ledger|logs?|cover|take|turnover|control|budget|reorder|restock|counting|opening|track|manage|view|list|search|sellable|unsold|reserved|pending|incoming|on|in|correct|audit|export|import|warehouse|branch|outlet|dead|zero|out|no|new|fast|slow|negative|under|over|remaining|excess|closing|available|minimum|maximum|safety|value|move|receive|transfer|count|physical|damaged|items?|products?|all|low|current|our|my|any|how|when|where|why|who|which|what|check|show|find|see|update|add|remove|edit|change|set|reduce|increase|adjust|sell|buy|order|supplier|customer|cash|invoice|bill|payments?|refund|due|discount|price|total|sales?|for|enough|and|or|then|from|before|after|today|tomorrow|it|this|that|them|these|those)\b/i.test(
      short[1]
    )
  ) {
    return validStockName(short[1].trim());
  }
  const match =
    capacity ||
    /^(?:(?:check|show(?: me)?|what(?:'s| is)|(?:what|how) about|how (?:to|(?:do|can) (?:i|we)) (?:check|see|find|view)|what(?:'s| is) the process for checking)\s+)?(?:the )?(?:current )?stock(?: on hand| levels?)? (?:of|for) (.+)$/i.exec(
      input
    ) ||
    /^how much stock (?:of|for) (.+?) (?:is (?:left|available|remaining|on hand|there)|do (?:we|you|i) have(?: left)?)$/i.exec(
      input
    ) ||
    /^how much stock (?:is (?:left|available|remaining|there)|do (?:we|you|i) have(?: left)?) (?:of|for) (.+)$/i.exec(
      input
    ) ||
    /^how much (.+? stock) is (?:available|there)$/i.exec(input) ||
    /^how (?:many|much) (.+?) (?:do (?:we|you|i) have(?: left)?(?: in stock| on hand)?|(?:is|are) (?:in stock|left|on hand|remaining))$/i.exec(
      input
    ) ||
    /^how (?:many|much) (.+?) left$/i.exec(input) ||
    /^(.+?) stock (?:please|pls)$/i.exec(input) ||
    /^(.+?) stock (?:on hand|how (?:much|many)(?: left)?)$/i.exec(input);
  return validStockName(match?.[1].trim().replace(/^units? of /i, ''));
}

function validStockName(name) {
  if (
    /^(?:(?:our|the|current|all|total) )*(?:stock|items|products|goods|merchandise|money|staff|features|shops|locations)$/i.test(
      name
    )
  )
    return null;
  if (
    !name ||
    name.length > 200 ||
    /\b(?:yesterday|last (?:week|month|year)|branches|outlets|employees|invoices|sales|payments|customers|orders|suppliers|receipts|returns|transactions|cash|profit|revenue|inventory|low stock|expiring|expired|all items|all products)\b/i.test(
      name
    )
  )
    return null;
  return name;
}

function availabilityRow({ item, qty }, today) {
  const tracked = String(item.track_inventory) === 'true';
  const raw = catalogNumber(item.available_quantity);
  const known = tracked && Number.isFinite(raw);
  const stock = known ? raw : null;
  const status = !tracked
    ? 'Quantity not tracked'
    : !known
      ? 'Quantity unknown'
      : stock >= qty
        ? 'Available'
        : stock <= 0
          ? 'Out of stock'
          : qty - stock < 0.0005
            ? 'Short by less than 0.001'
            : 'Short by ' + Number((qty - stock).toFixed(3));
  return [item.name, qty, stock ?? '—', expiryIssue(item.items_expiry_date, today) || status];
}

// Price and check a single requested quantity. A repeated number must agree
// with the first one. Never turn a question about availability into a sale.
function availabilityQuote(text) {
  if (text.length > 240) return;
  const clauses = priceSubject(text.toLowerCase()).split(/\s+and\s+/);
  if (clauses.length !== 2) return;
  const first = /^(?:can (?:i|we) (?:get|sell|buy)|do (?:we|you) have(?: enough for)?) (.+)$/.exec(
    clauses[0]
  );
  if (!first) return;
  const request = first[1].replace(/ (?:of (?:them|those|these|it)|in stock)$/, '');
  const named = countedItem(request);
  const qty = named?.quantity ?? standaloneQuantity(request);
  if (!validQuantity(qty)) return;
  const repeated = /^how much for (?:all )?(\S+)$/.exec(clauses[1]);
  if (
    repeated
      ? standaloneQuantity(repeated[1]) !== qty
      : !totalReference(clauses[1]) && !/^how much (?:is that|for (?:those|them))$/.test(clauses[1])
  )
    return;
  if (
    named &&
    (named.name.length > 100 ||
      /[,;@+?!\n]|\b(?:sell|buy|sales|today|yesterday|checkout|paid|cash|or|instead|change|update|add|discount|products|items|branches)\b/.test(
        named.name
      ))
  )
    return;
  return { qty, name: named?.name };
}

function stockRow(item, today) {
  const tracked = String(item.track_inventory) === 'true';
  const value = catalogNumber(item.available_quantity);
  const known = tracked && Number.isFinite(value);
  const unit = typeof item.unit === 'string' ? item.unit.trim().replace(/^qty$/i, '') : '';
  // Inflect familiar count units only. Keep measurements and custom labels intact.
  const countUnit =
    /^(?:bag|bottle|box|can|carton|case|pack|packet|piece|unit)$/.test(unit) &&
    Math.abs(value) !== 1;
  const label = countUnit ? unit + (/^box$/.test(unit) ? 'es' : 's') : unit;
  const amount = known ? [String(value), label].filter(Boolean).join(' ') : '—';
  const state = !tracked
    ? 'Quantity not tracked'
    : !known
      ? 'Quantity unknown'
      : value < 0
        ? 'Negative stock'
        : value === 0
          ? 'Out of stock'
          : 'In stock';
  const expiry = expiryIssue(item.items_expiry_date, today);
  const status = expiry ? (known && value >= 0 ? expiry : state + ' · ' + expiry) : state;
  return [item.name, amount, status];
}

function stockAlertLevel(item, branch) {
  const level = catalogNumber(item.reorder_point);
  const fallback = catalogNumber(branch.notification_range);
  return level >= 0 ? level : fallback >= 0 ? fallback : 10;
}

function stockDistance(count, limit) {
  const difference = limit - count;
  const gap = difference < 0.001 ? null : String(Number(difference.toFixed(3)));
  return { limit, difference, gap };
}

function stockPosition({ limit, difference, gap }) {
  return (
    (difference > 0 ? (gap ?? 'Less than 0.001') + ' below' : difference === 0 ? 'At' : 'Above') +
    ' the alert level of ' +
    limit +
    '.'
  );
}

function stockAlert(item, branch, state) {
  if (state !== 'In stock') return null;
  const limit = stockAlertLevel(item, branch);
  const count = catalogNumber(item.available_quantity);
  return count <= limit ? stockDistance(count, limit) : null;
}

function stockSnapshot(items, branch) {
  const today = outletDay(branch);
  const rows = items.map(({ item }) => stockRow(item, today));
  const [name, amount, status] = rows[0];
  const alert = rows.length === 1 ? stockAlert(items[0].item, branch, status) : null;
  const answer =
    rows.length === 1
      ? [name, amount !== '—' && amount + ' on hand', status].filter(Boolean).join(' · ') +
        '.' +
        (alert ? '\n' + stockPosition(alert) : '')
      : 'Current stock for ' + rows.length + ' items.';
  const snapshot = {
    intent: 'item_availability',
    answer,
    summary: answer,
    presentation: {
      version: 1,
      title: 'Current stock',
      layout: 'basketCheck',
      columns: ['Item', 'On hand', 'Status'],
      rows,
    },
  };
  return { snapshot, alert };
}

const productLabel = (value) => String(value).trim().replace(/\s+/g, ' ').toLowerCase();

// Match complete displayed labels. Splitting on "with" would misread
// product names such as "Tea with milk". Never search for a new SKU here.
function namedChoice(options, display, request) {
  if (!Array.isArray(display) || display.length !== options.length) return [];
  return options.filter((option, index) => {
    if (!Array.isArray(display[index])) return false;
    const [from, to] = display[index].slice(0, 2).map(productLabel);
    if (request.kind === 'replace' || request.kind === 'swap')
      return (
        from + ' with ' + to === request.text ||
        (request.kind === 'swap' && from + ' for ' + to === request.text)
      );
    return to + ' instead' === request.text || to + ' instead of ' + from === request.text;
  });
}

// An alternative refers to the displayed order of the previous answer, even
// when prices have since changed. The new enquiry resolves live stock by ID.
async function replacement(req, match) {
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const ranked = prior?.intent === 'price_estimate' && prior.replacement_comparison;
  const rows = ranked ? ranked.rows : prior?.basket_context;
  if (
    (!ranked && prior?.intent !== 'item_availability') ||
    prior.scope?.branch_id !== String(req.tenantContext.branchId) ||
    !Array.isArray(rows) ||
    !rows.some((row) => row.alternatives?.length)
  )
    return null;
  if (match === 'all') {
    const planned = rows.filter((row) => row.recommended);
    const ids = rows.map((row) => row.recommended || row.id);
    if (planned.length < 2 || planned.some((row) => !row.alternatives?.includes(row.recommended)))
      return {
        kind: 'availability',
        clarify:
          'I could not match enough replacement stock for every shortage. Choose one alternative by number.',
      };
    return {
      kind: 'availability',
      lines: rows.map((row, i) => row.qty + ' x @item:' + ids[i]).join('\n'),
    };
  }
  const options = rows.flatMap((row) => (row.alternatives || []).map((id) => ({ row, id })));
  let chosen;
  if (match.kind) {
    const candidates = namedChoice(
      options,
      ranked ? ranked.display : prior.presentations?.[1]?.rows,
      match
    );
    if (!candidates.length)
      return {
        kind: 'availability',
        clarify: 'Choose a listed replacement for that item, or select an alternative by number.',
      };
    if (candidates.length > 1) {
      const sameLine = candidates.every((option) => option.row === candidates[0].row);
      return {
        kind: 'availability',
        clarify: sameLine
          ? 'More than one alternative has that name. Choose an alternative by number.'
          : 'More than one option matches. Which item should I replace? Give both product names or choose by number.',
      };
    }
    chosen = candidates[0];
  } else {
    const index =
      { first: 1, second: 2, third: 3, last: options.length }[match.ordinal] ||
      Number(match.position) ||
      (options.length === 1 ? 1 : 0);
    chosen = options[index - 1];
  }
  if (!chosen)
    return {
      kind: 'availability',
      clarify: 'Which replacement should I check? Choose an alternative from the list by number.',
    };
  let qty = chosen.row.qty;
  if (match.quantityText !== undefined) {
    // An explicit count applies only to the selected line. Never derive
    // equivalent pack sizes from a product label or reuse an old price.
    const count = countedItem(match.quantityText + ' them');
    if (count?.name !== 'them' || !validQuantity(count.quantity))
      return {
        kind: 'availability',
        clarify:
          'Enter a positive replacement quantity up to 100000 with at most three decimal places.',
      };
    qty = count.quantity;
  }
  return {
    kind: 'availability',
    lines: rows
      .map((row) =>
        row === chosen.row ? qty + ' x @item:' + chosen.id : row.qty + ' x @item:' + row.id
      )
      .join('\n'),
  };
}

function validQuantity(qty) {
  return (
    Number.isFinite(qty) && qty > 0 && qty <= 100000 && /^\d+(?:\.\d{1,3})?$/.test(String(qty))
  );
}

// An abbreviated total refers to the most recent stock check. The stored
// lines identify the basket, never the price, tax or available quantity.
function totalReference(input) {
  const text = priceSubject(input);
  const all = /^(?:how much|(?:what(?:'s| is) )?(?:the )?total) for all (.+)$/.exec(text);
  if (all && all[1] !== 'of them') {
    const count = standaloneQuantity(all[1].replace(/ (?:units?|pieces?)$/, ''));
    return count === undefined ? null : { count };
  }
  if (
    /^(?:(?:what(?:['’]s| is| would be| will be)|show(?: me)?|calculate|give me) )?(?:the )?(?:(?:new|updated|revised|grand|final) )?total(?: now| altogether| for (?:that|these|those|them|everything|all of them))?$/.test(
      text
    ) ||
    /^how much (?:would|will) (?:that|it|this|they|these|those) (?:be|cost|come to)(?: now| altogether| in total)?$/.test(
      text
    ) ||
    /^what (?:will|would|does) (?:it|that|this) cost(?: now| altogether| in total)?$/.test(text) ||
    /^how much (?:altogether|in total)$/.test(text)
  )
    return {};
}

// A short substitution question refers to the requested product, not to
// any candidate in a second table. Never carry it across a change of topic.
async function stockConversation(req, text) {
  if (!req.assistAccess.cloud || !req.body.conversation_id || req.body.checkout_draft) return false;
  const input = text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )+/, '');
  const total = totalReference(input);
  const substitute =
    /^(?:(?:show|find|list|recommend|suggest)(?: me)? |is there |are there |do (?:we|you|i) have )?(?:any |an? |some )?(?:in-stock )?(?:alternatives?|substitutes?|replacements?|something similar|anything similar)(?: (?:for (?:it|this|that|them)|in stock|available))?$/.test(
      input
    ) ||
    (/^what (?:else )?(?:can|could|should) (?:we|i) (?:offer|sell|suggest|recommend)(?: instead)?$/.test(
      input
    ) &&
      /\b(?:else|instead)\b/.test(input)) ||
    /^(?:can|could) (?:we|i) (?:replace|substitute|swap) (?:it|this|that|them)$/.test(input);
  if (!total && !substitute) return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (prior?.intent !== 'item_availability' || prior.checkout_draft_active) return;
  if (
    total &&
    prior.scope?.branch_id === String(req.tenantContext.branchId) &&
    Array.isArray(prior.basket_context)
  )
    return { prior, subject: 'price', ...total };
  if (substitute && (prior.basket_context?.length || prior.catalogTargetId))
    return { prior, subject: 'alternatives' };
}

// Resolve only an explicit reference to the immediately preceding result.
// Saved references carry product identity and requested quantity, never a
// reusable quote, available balance, approval or payment instruction.
// Resolve an unnamed basket through the last visible enquiry only. Without
// that context the client can submit a real catalog choice for one unit.
function basketSubject(text) {
  const request = text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )+/, '');
  if (/^is (?:there (?:any )?)?stock available$/.test(request)) return 'availability';
  if (
    /\b(?:items?|products?|stock)\b/.test(request) &&
    /^(?:(?:show|find|recommend|suggest|list)(?: me)? (?:an? |some )?)?(?:in-stock )?(?:alternative|replacement|substitute)(?:s| (?:items?|products?))?(?: (?:for (?:these|those|the requested) (?:items?|products?)|(?:when|if) (?:stock|an item|a product) is (?:unavailable|out of stock)))?$/.test(
      request
    )
  )
    return 'alternatives';
  if (
    /^(?:(?:identify|check|confirm|tell me) (?:whether|if) |are )?(?:the )?(?:requested|these|those|selected) (?:products|items) (?:are )?(?:available|in stock)$/.test(
      request
    )
  )
    return 'availability';
  if (
    /^(?:calculate|estimate|show(?: me)?) (?:the )?(?:total|price)(?: (?:for|of) (?:these|those|the requested) (?:products|items))? (?:including|with) (?:all |the )?(?:applicable )?tax(?:es)?$/.test(
      request
    )
  )
    return 'price';
}
function priceReference(input) {
  const priceText = priceSubject(input);
  const price =
    basket(input) ||
    /^(?:(?:check|show) (?:the )?price (?:of|for)|price (?:of|for)) (.+)$/i.exec(priceText)?.[1];
  const unit = /^(?:what(?:'s| is) )?(?:its|the unit) price$/i.test(priceText);
  return { price, unit, includesTax: priceText !== input };
}

// These are read-only questions. Do not turn "can I sell" into a sale
// instruction or interpret a quantity without an item as a barcode.
// Distinguish a read of one item's configured limit from a request to
// schedule stock notifications. Keep the original catalog name or SKU.
// Route this alongside ordinary stock reads, after purchase budget explanations.
function incomingRead(question) {
  const match =
    /^(?:please )?how (?:many|much)(?: (?:units? of |of )?(.+?))? (?:is|are) (?:already )?on order[?.!]*$/i.exec(
      question.trim().replace(/\s+/g, ' ')
    );
  if (!match) return;
  const read = { kind: 'stock', threshold: true, incoming: true };
  if (!match[1] || /^(?:it|units?|pieces?|of (?:it|them))$/i.test(match[1])) return read;
  if (
    /\b(?:all|items?|products?|orders?|and|or|from|today|this|last|yesterday|for|by|our|stock|inventory)\b/i.test(
      match[1]
    )
  )
    return;
  const name = onHandItem('stock for ' + match[1]);
  if (name) return { ...read, name };
}

function thresholdRead(question) {
  const short =
    /^how (?:many|much) (.+?) short of (?:the |our )?(?:reorder (?:point|level)|alert level) (?:are we|am i)[?.!]*$/i.exec(
      question.trim()
    );
  if (short) {
    const target = thresholdTarget(short[1]);
    if (target) return { ...target, reach: true };
  }
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )/i, '');
  if (
    /^(?:what(?:'s| is) (?:its|this item's|that item's) (?:low[- ]stock alert(?: level)?|stock alert(?: level)?|reorder (?:point|level)))$/i.test(
      text
    )
  )
    return { kind: 'stock', threshold: true };
  if (
    /^how (?:many|much)(?: more)?(?: units?| pieces?)? (?:do (?:i|we) need )?to (?:reach|meet|get to) (?:the |its )?(?:alert(?: level)?|reorder (?:point|level))$/i.test(
      text
    )
  )
    return { kind: 'stock', threshold: true, reach: true };
  if (
    /^how (?:short (?:are we|am i)|(?:many|much)(?: units?)? short(?: are we| am i)?)$/i.test(text)
  )
    return { kind: 'stock', gap: true, threshold: true };
  const quantity = /^how (?:many|much)(?: more)?(?: units?| pieces?)? (.+)$/i.exec(text);
  if (quantity) {
    const request = quantity[1];
    const goal =
      /(?:^| )to (?:clear|(?:get |go )?above) (?:the |its )?(?:low[- ]stock )?(?:alert(?: level)?|reorder (?:point|level))$/i;
    const action = request.replace(goal, '');
    if (
      /^(?:should (?:i|we)|do (?:i|we) need to) (?:order|reorder|restock|buy)$/i.test(action) ||
      (action !== request && /^(?:do (?:i|we) need)?$/i.test(action))
    )
      return { kind: 'stock', threshold: true, replenish: true };
  }
  const match =
    /^compare (?:the )?stock(?: levels?)? (?:of|for) (.+? and .+)$/i.exec(text) ||
    /^(?:what(?:'s| is)|check|show(?: me)?|find|how (?:to|do i) (?:find|check)) (?:the )?(?:low[- ]stock(?: (?:alert(?: level)?|level|threshold))?|stock alert(?: level)?|reorder (?:level|point)) (?:of|for) (.+)$/i.exec(
      text
    ) ||
    /^(?:are (?:we|you)|am i) (?:short of|(?:running )?low on|(?:nearly|almost) out of) (.+?)$/i.exec(
      text
    ) ||
    /^how (?:to|(?:do|can) (?:i|we)) (?:check|see|tell) (?:if|whether) (.+?) (?:is|are) running (?:low(?: on stock)?|out(?: of stock)?)$/i.exec(
      text
    ) ||
    /^(?:is|are) (.+?) (?:running (?:low(?: on stock)?|out(?: of stock)?)|low (?:on |in )?stock|(?:at or )?below (?:the |its |our |my )?(?:reorder (?:point|level)|(?:low[- ]stock )?alert level))(?: right now)?$/i.exec(
      text
    ) ||
    /^what(?:'s| is) (.+?)['’]s (?:low[- ]stock alert(?: level)?|stock alert(?: level)?|reorder (?:point|level))$/i.exec(
      text
    ) ||
    /^([\p{L}\p{N}][\p{L}\p{N} .'-]{0,64}?) (?:is )?running low(?: on stock)?$/iu.exec(text) ||
    /^show(?: me)? (?:just |only )?(.+?) (?:in|on) (?:the )?low[- ]stock(?: list| report)?$/i.exec(
      text
    );
  if (!match) return;
  const name = match[1].trim();
  // Resolve each named product through the same scoped stock read. Do not
  // turn a choice between products into an outlet-wide watchlist.
  if (/\s+(?:or|and)\s+/i.test(name) && /^(?:is|are|am|compare) /i.test(text)) {
    const names = name.split(/\s+(?:or|and)\s+/i);
    if (names.length !== 2 || !names.every((n) => /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,64}$/u.test(n)))
      return;
    const pair = names.map((n) => thresholdTarget(n)?.name);
    if (pair.every(Boolean))
      return { kind: 'stock', threshold: true, names: pair, compoundName: name };
    return;
  }
  return thresholdTarget(name);
}

function thresholdTarget(name) {
  if (/^(?:wats|whats)$/i.test(name)) return;
  if (/^(?:it|this|that|this item|that item)$/i.test(name))
    return { kind: 'stock', threshold: true };
  if (
    /[,;\n]|\b(?:and|or|items?|products?|all|any|anything|everything|stock|inventory|what|which|today|tomorrow|daily|every|weekly|monthly|each|branches?|outlets?|notify|send|email|schedule|remind|at \d)\b/i.test(
      name
    )
  )
    return;
  const item = onHandItem('stock for ' + name);
  if (item) return { kind: 'stock', threshold: true, name: item };
}

function stockQuestion(text) {
  const input = text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )/, '');
  if (
    /^(?:how much stock (?:is (?:there |still )?(?:left|available|remaining)|do (?:we|i) (?:still )?have)|what(?:'s| is) (?:its|the|the item's|this item's|that item's) (?:current )?(?:stock|stock level|quantity)(?: on hand)?|how many (?:units|pieces) (?:are left|remain|do we have))$/.test(
      input
    )
  )
    return { kind: 'stock' };
  if (
    /^(?:is (?:it|this|that|this item|that item) (?:running low|low(?: (?:on |in )?stock)?|below (?:the |its )?reorder (?:point|level))|(?:when should |should |do )(?:we|i) (?:need to )?reorder (?:it|this|that|this item|that item)|what(?:'s| is) (?:its|the) (?:reorder (?:point|level)|low stock (?:level|threshold)))$/.test(
      input
    )
  )
    return { kind: 'stock', threshold: true };
  if (/^how (?:many|much) more (?:do (?:i|we) need|(?:is|are) needed)$/.test(input))
    return { kind: 'stock', gap: true, threshold: true };
  const amount =
    /^(?:(?:can|could) (?:we|i) sell |(?:do (?:we|i) have|is there) enough (?:stock )?(?:of (?:it|this|that) )?(?:for |to sell )?)(.+?)(?: units?| pieces?)?(?: of (?:it|them|those|this|that|these|this item|that item))?$/.exec(
      input
    );
  if (amount) {
    const quantity = standaloneQuantity(amount[1]);
    if (quantity !== undefined) return { kind: 'availability', quantity };
  }
}

// Match the position in the last displayed report, not today's sort order.
// The saved IDs select records only. The stock reader checks current access,
// visibility, availability and reorder levels again.
async function listedStockRow(req, prefs, text, previousTurn) {
  const input = text
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:which is|what is|what's|show me|what about|how about|and|show) (?:the )?/, '')
    .replace(/^the /, '');
  const ordinal =
    /^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|[1-9]\d?(?:st|nd|rd|th)) (?:low[- ]stock )?(?:item|product|one|row)$/.exec(
      input
    );
  const number = /^(?:(?:item|product|row|number) #?|#)([1-9]\d?)$/.exec(input);
  const label = text.trim().toLowerCase();
  if (!ordinal && !number && (!label || label.length > 120 || /[\r\n]/.test(label))) return;
  // Reuse the controller's last-message read for plain product replies.
  if (
    !ordinal &&
    !number &&
    /^(?:how (?:much|many|do|can)|what (?:is|are)|where (?:is|are)|show me|can (?:i|we|you)) /i.test(
      label
    )
  )
    return;
  const previous =
    previousTurn ||
    (await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    }));
  const choice = previous?.intent === 'price_estimate_help' && previous.basket_context?.stockChoice;
  if (!ordinal && !number && !choice) return;
  let list;
  if (choice) list = choice.list;
  else if (previous?.intent === 'low_stock') {
    const ids = previous.stock_item_ids;
    if (!Array.isArray(ids) || ids.length !== previous.presentation?.rows?.length) return;
    list = { ids, branch: previous.scope?.branch_id };
  } else if (previous?.intent === 'item_availability')
    list = previous.basket_context?.[0]?.stockList;
  if (!list) return;
  requireItems(req, prefs);
  if (
    list.branch !== String(req.tenantContext.branchId) ||
    !Array.isArray(list.ids) ||
    !list.ids.length
  )
    return { kind: 'stock', clarify: 'Open Low Stock for this outlet to see the current list.' };
  const words = [
    'first',
    'second',
    'third',
    'fourth',
    'fifth',
    'sixth',
    'seventh',
    'eighth',
    'ninth',
    'tenth',
  ];
  let n;
  if (number) n = Number(number[1]);
  else if (ordinal) n = words.indexOf(ordinal[1]) + 1 || parseInt(ordinal[1], 10);
  else if (/^[1-9]\d?$/.test(input)) n = Number(input);
  else {
    const matches = choice.names.flatMap((name, index) => (name === label ? [index + 1] : []));
    if (!matches.length) return;
    if (matches.length > 1)
      return {
        kind: 'stock',
        clarify: 'Several listed items have that name. Which row number?',
        stockChoice: choice,
      };
    n = matches[0];
  }
  const id = list.ids[n - 1];
  if (!/^[a-f0-9]{24}$/i.test(id))
    return {
      kind: 'stock',
      ...(choice ? { stockChoice: choice } : {}),
      clarify: 'Choose a row from 1 to ' + list.ids.length + ' in the displayed low-stock list.',
    };
  return {
    kind: 'stock',
    threshold: true,
    ...(choice ? { [choice.mode]: true } : {}),
    lines: '1 x @item:' + id,
    stockList: list,
  };
}

// Only the immediately preceding comparison can supply two inventory targets.
// Re-read both records under the current operator's branch and permissions.
async function comparedStock(req, question) {
  if (
    (!req.assistAccess.cloud && req.assistAccess.state !== 'community') ||
    !req.body.conversation_id ||
    req.body.checkout_draft ||
    req.body.cart_review
  )
    return;
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .trim()
    .replace(/\s+/g, ' ');
  const check = thresholdRead(text);
  const orders =
    /^(?:what(?:'s| is| do we have)|how (?:many|much)(?: do we have)?) (?:already )?on order for (?:them|both|each)(?: of them)?$/.test(
      text
    );
  const reorder =
    /^(?:how (?:much|many)(?: of each)? (?:should (?:i|we)|do (?:i|we) need to) (?:order|reorder|restock|buy)(?: (?:for )?(?:each|both)(?: of them)?)?|how (?:much|many) to (?:restock|reorder|buy) (?:each|both)(?: of them)?|do (?:i|we) (?:have|need) to (?:order|reorder|restock) both)$/.test(
      text
    );
  const low =
    /^which (?:one|ones|of them|of these) (?:is|are) (?:running low|low|below (?:the |its )?alert level)$/.test(
      text
    );
  const ordinal =
    /^(?:what about|how about|show|how many more for) (?:the )?(first|second) (?:one|item|product)$/.exec(
      text
    );
  if (!orders && !reorder && !low && !ordinal && !(check?.gap || check?.reach || check?.replenish))
    return;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!req.assistAccess.cloud) {
    if (
      prior?.intent !== 'help' ||
      prior.manualStockPairBranch !== String(req.tenantContext.branchId)
    )
      return;
    return {
      kind: 'stock',
      threshold: true,
      manualPair: true,
      incoming: orders,
      replenish: reorder || check?.replenish,
      gap: check?.gap || check?.reach,
    };
  }
  const list = comparisonList(req, prior);
  if (!list) return;
  // An ordinal selects one product. Keep singular follow-ups on that product
  // unless the user explicitly asks for both again.
  if (
    prior.basket_context?.length === 1 &&
    !ordinal &&
    !orders &&
    !low &&
    !/\b(?:both|each)\b/.test(text)
  )
    return;
  const ids = ordinal ? [list.ids[ordinal[1] === 'first' ? 0 : 1]] : list.ids;
  return {
    kind: 'stock',
    threshold: true,
    stockList: list,
    incoming: orders,
    compareLevel: low,
    replenish: reorder || check?.replenish,
    gap: check?.gap || (ordinal && text.startsWith('how many more')),
    reach: check?.reach,
    lines: ids.map((id) => '1 x @item:' + id).join('\n'),
  };
}

// Remember only the displayed order. Prices and quantities are always read again.
function comparisonList(req, prior) {
  if (prior?.checkout_draft_active) return;
  const list =
    prior?.intent === 'price_estimate'
      ? { comparison: true, branch: prior.scope?.branch_id, ids: prior.comparison_ids }
      : prior?.intent === 'item_availability' && prior.basket_context?.[0]?.stockList;
  if (
    !list?.comparison ||
    prior.scope?.branch_id !== String(req.tenantContext.branchId) ||
    list.branch !== prior.scope.branch_id ||
    !Array.isArray(list.ids) ||
    list.ids.length !== 2 ||
    !list.ids.every((id) => /^[a-f0-9]{24}$/i.test(id))
  )
    return;
  if (list.ids[0] !== list.ids[1]) return list;
}

async function stockReference(req, prefs, check) {
  const clarify = { kind: check.kind, clarify: 'Which item should I check? Give the name or SKU.' };
  if (!req.body.conversation_id || req.body.checkout_draft || req.body.cart_review) return clarify;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (check.listed && last?.intent !== 'low_stock') return null;
  requireItems(req, prefs);
  if (last?.intent === 'low_stock' && (check.reach || check.replenish || check.gap)) {
    const ids = last.stock_item_ids;
    if (
      last.scope?.branch_id !== String(req.tenantContext.branchId) ||
      !Array.isArray(ids) ||
      !ids.length ||
      last.presentation?.rows?.length !== ids.length ||
      !ids.every((id) => /^[a-f0-9]{24}$/i.test(id))
    )
      return clarify;
    if (ids.length > 1)
      return {
        kind: 'stock',
        clarify: 'Which item? Give the name or row number from the low-stock list.',
        stockChoice: {
          list: { ids, branch: last.scope.branch_id },
          names: last.presentation.rows.map((row) => String(row[0]).trim().toLowerCase()),
          mode: check.replenish ? 'replenish' : check.reach ? 'reach' : 'gap',
        },
      };
    return { ...check, lines: '1 x @item:' + ids[0] };
  }
  if (check.listed) {
    const rows = last?.presentation?.rows;
    const ids = last?.stock_item_ids;
    if (
      last.scope?.branch_id !== String(req.tenantContext.branchId) ||
      !Array.isArray(rows) ||
      !Array.isArray(ids) ||
      rows.length !== ids.length
    )
      return null;
    const name = check.listed.toLowerCase();
    const matches = ids.filter((id, i) => String(rows[i]?.[0]).trim().toLowerCase() === name);
    if (matches.length !== 1 || !/^[a-f0-9]{24}$/i.test(matches[0]))
      return {
        kind: 'stock',
        clarify: 'Which listed item do you mean? Ask for its alert level using the exact SKU.',
      };
    return { ...check, lines: '1 x @item:' + matches[0] };
  }
  const planId =
    check.incoming &&
    ['reorder_suggestions', 'stock_cover'].includes(last?.intent) &&
    last.scope?.branch_id === String(req.tenantContext.branchId) &&
    last.scope.planning_item;
  const id = planId || require('./ai-assist-product-context').productForRead(req, last);
  if (!/^[a-f0-9]{24}$/i.test(id)) return clarify;
  const requested = last?.intent === 'item_availability' && last.basket_context?.[0]?.qty;
  if (check.gap && requested && validQuantity(requested))
    return { kind: 'availability', lines: requested + ' x @item:' + id, quantity: requested };
  const qty = check.quantity ?? 1;
  if (!validQuantity(qty))
    return {
      kind: check.kind,
      clarify: 'Enter a positive quantity with up to three decimal places.',
    };
  return { ...check, lines: qty + ' x @item:' + id };
}

// Only switch a single stock check or ordinary price quote on an active catalog
// match. Leave unrelated changes of topic for the regular router.
async function switchProduct(req, prefs, text) {
  if (!req.body.conversation_id || req.body.cart_review || req.body.checkout_draft) return;
  const repeat =
    /^(?:how (?:many|much)(?: units?)? (?:are we|am i) short(?: by)?|(?:do (?:we|i) have|is there) enough(?: stock)?|are we short(?: by (?:how many|how much))?)$/i.test(
      text
    );
  const change = /^(?:(?:what|how) about|and(?: for)?) (.{1,120}?)(?: instead)?$/i.exec(text);
  if (!change && !repeat) return;
  if (
    change &&
    /^(?:it|them|these|that|this|those|today|yesterday|tomorrow|(?:last|this|next) (?:week|month|year)|@item:.+)$/i.test(
      change[1]
    )
  )
    return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!['item_availability', 'price_estimate'].includes(last?.intent)) return;
  const id = require('./ai-assist-product-context').productForRead(req, last);
  if (!/^[a-f0-9]{24}$/i.test(id || '')) {
    if (repeat && last.intent === 'item_availability' && last.basket_context?.length > 1)
      return { kind: 'availability', clarify: 'Which product and quantity should I check?' };
    return;
  }
  const pricing = last.intent === 'price_estimate';
  const line = last.basket_context?.[0];
  // A discount or tax simulation belongs to the original product only.
  if (
    pricing &&
    (line?.quote || last.taxReviewId || last.priceReviewId || !validQuantity(line?.qty))
  )
    return;
  if (pricing) requireQuoteRead(req);
  requireItems(req, prefs);
  const amount =
    change && standaloneQuantity(change[1].toLowerCase().replace(/ (?:units?|pieces?)$/, ''));
  if (repeat || amount !== undefined) {
    if (pricing) return;
    const quantity = repeat ? line?.qty : amount;
    if (!validQuantity(quantity))
      return { kind: 'availability', stockItem: id, clarify: 'How many units should I check?' };
    return { kind: 'availability', quantity, lines: quantity + ' x @item:' + id };
  }
  const model = await dashboard.ensureContext(req);
  try {
    const items = await model.getCollection('items');
    const lookup = (name) =>
      drafts.matchItem(model, items, name, {
        allowMissing: true,
        forSale: true,
        channel: 'pos',
      });
    // Keep full names such as “7 Up” intact before reading a leading count.
    let item = await lookup(change[1]);
    let quantity = line?.qty;
    if (!item && !pricing) {
      const counted = countedItem(change[1]);
      if (
        !counted ||
        !validQuantity(counted.quantity) ||
        /@item:|[,;+]|\b(?:and|or|except|instead|unless|if|then|at|from|to|for|pay|sell)\b/i.test(
          counted.name
        )
      )
        return;
      item = await lookup(counted.name);
      quantity = counted.quantity;
    }
    if (item) {
      if (pricing)
        return { kind: 'price', lines: quantity + ' x @item:' + item._id, switched: true };
      return validQuantity(quantity)
        ? { kind: 'availability', quantity, lines: quantity + ' x @item:' + item._id }
        : { kind: 'stock', lines: '1 x @item:' + item._id };
    }
  } catch (error) {
    if (!error.itemChoices) throw error;
    if (pricing)
      return {
        kind: 'price',
        clarify: 'Which item do you mean? Enter its exact SKU to check the price.',
      };
    return {
      kind: 'stock',
      clarify: 'Which item do you mean? Enter its exact SKU to check stock.',
    };
  }
}

async function onOrder(item, req, prefs, model) {
  if (!require('./ai-assist-order-check').canRead(req, prefs))
    throw Object.assign(new Error('Receiving and financial access are required.'), {
      statusCode: 403,
    });
  const quantity = await require('./ai-assist-order-quantities').incomingForItem(model, item._id);
  const answer =
    item.name +
    ' · ' +
    (quantity === null
      ? 'Check the outstanding purchase quantities before ordering.'
      : quantity === 0
        ? 'Nothing on order.'
        : quantity + ' on order, excluding quantities already received.');
  return { intent: 'item_availability', answer, summary: answer, incoming_checked: true };
}

async function stockLevel(item, branch, snapshot, follow, req, prefs, model) {
  const count = catalogNumber(item.available_quantity);
  if (String(item.track_inventory) !== 'true' || !Number.isFinite(count)) return snapshot;
  const limit = stockAlertLevel(item, branch);

  const row = snapshot.presentation.rows[0];
  const difference = limit - count;
  const status = count > 0 && count <= limit && row[2] === 'In stock' ? 'Low stock' : row[2];
  row[2] = status;
  // Reaching the threshold leaves the item on Low Stock. This is an on-hand
  // comparison, distinct from ordering enough to clear the alert.
  if (
    follow?.gap &&
    difference >= 0 &&
    difference < Number.MAX_SAFE_INTEGER &&
    !expiryIssue(item.items_expiry_date, outletDay(branch))
  ) {
    const gap = Number(difference.toFixed(9));
    const whole = Math.floor(gap) + 1;
    const answer =
      item.name +
      ' · ' +
      row[1] +
      ' on hand · Alert level ' +
      limit +
      '.\n' +
      (difference === 0
        ? 'At the alert level'
        : (gap < 0.001 ? 'Less than 0.001' : gap) + ' more to reach it') +
      ', ' +
      whole +
      (whole === 1 ? ' whole unit' : ' whole units') +
      ' to clear it.';
    return { ...snapshot, answer, summary: answer };
  }
  if (follow?.reach && difference > 0 && difference < Number.MAX_SAFE_INTEGER) {
    const gap = Number(difference.toFixed(9));
    const amount = gap < 0.001 ? 'Less than 0.001' : String(gap);
    const answer =
      item.name +
      ' · ' +
      row[1] +
      ' on hand.\n' +
      amount +
      ' more to reach ' +
      limit +
      '. The alert clears above ' +
      limit +
      '.';
    return { ...snapshot, answer, summary: answer };
  }
  if (
    follow?.replenish &&
    !expiryIssue(item.items_expiry_date, outletDay(branch)) &&
    difference >= 0 &&
    difference < Number.MAX_SAFE_INTEGER
  ) {
    const permitted = require('./ai-assist-order-check').canRead(req, prefs);
    const incoming = permitted
      ? await require('./ai-assist-order-quantities').incomingForItem(model, item._id)
      : undefined;
    const gap = Number((difference - (incoming ?? 0)).toFixed(9));
    const units = Math.floor(gap) + 1;
    const recommendation =
      incoming === null
        ? 'Check the outstanding purchase quantities before ordering.'
        : units <= 0
          ? 'Incoming orders would put stock above the alert. No additional order needed.'
          : units +
            (units === 1 ? ' whole unit' : ' whole units') +
            ' would put stock above the alert.' +
            (permitted ? '' : ' Check incoming orders first.');
    const answer =
      item.name +
      ' · ' +
      row[1] +
      ' on hand' +
      (incoming != null ? ' · ' + incoming + ' on order' : '') +
      ' · Alert level ' +
      limit +
      '.\n' +
      recommendation;
    return { ...snapshot, answer, summary: answer, ...(permitted && { incoming_checked: true }) };
  }
  const answer =
    item.name +
    ' · ' +
    row[1] +
    ' on hand · ' +
    status +
    '.\n' +
    stockPosition(stockDistance(count, limit));
  return { ...snapshot, answer, summary: answer };
}

function remainingStock(text) {
  const input = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )/i, '');
  // Do not turn "do we have" into a literal product name. Keep named
  // products, locations and date qualifiers for their own handlers.
  return /^how (?:many|much)(?: of (?:it|them|those|these))? (?:(?:is|are) |do (?:we|i) (?:still )?have )?(?:left|in stock|on hand|remaining)$/i.test(
    input
  );
}

function requireQuoteRead(req) {
  if (!allowed(req.user, 'sales', 'read'))
    throw Object.assign(new Error('Your role needs sales read access to check checkout prices.'), {
      statusCode: 403,
    });
}

// Parse a complete checkout request before resolving any pronouns. Do not
// drop conditions, extra products or dates to obtain a match.
function checkoutWording(input) {
  return input
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please|can you|could you|go ahead and|yes|ok|okay)[, ]+/, '')
    .replace(/,? please$/, '')
    .replace(/^(cash|card|upi) bill$/, 'bill them for $1')
    .replace(/^ring (it|them|these|those) up /, 'ring up $1 ')
    .replace(
      /^(?:check ?out|proceed to checkout)(?: (?:these|those|the) items)?(?= (?:with|by|in|for) (?:cash|card|upi)$|$)/,
      'bill them'
    )
    .replace(
      /^((?:sell|bill|ring up) (?:it|them|these|those|this|both(?: of them)?))(?:,| and pay(?: by| in| with)?| with) (cash|card|upi)$/,
      '$1 for $2'
    );
}

function checkoutPrompt(text) {
  return /^(?:complete (?:the |this )?sale|(?:bill|i want to buy) (?:it|them|these|those|this)|(?:make|prepare|create) (?:a |the )?bill(?: for (?:it|them|these|those|this))?)$/.test(
    text
  );
}

function communityCashRequest(question) {
  return /^(?:sell|ring up) (?:it|this|that) (?:for |in )?cash[.!?]?$/i.test(question.trim());
}

function checkoutSale(text) {
  const sale =
    /^(?:sell|bill|ring up) (.+?) (cash|card|upi)(?: (with (?:that|this|the) discount|without (?:that |the |a )?discount|at (?:the )?catalog price))?$/.exec(
      text
    );
  if (!sale) return;
  const target = sale[1].replace(/ (?:by|for|in)$/, '');
  // Bare numbers can be product codes. Require a pronoun or an explicit "all".
  const counted =
    /^(all )?(\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten)(?: of)? (?:them|these|those)$/.exec(
      target
    );
  const all = /^all (\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten)$/.exec(target);
  const both = /^both(?: of (?:them|these|those))?$/.test(target);
  if (!counted && !all && !both && !/^(?:it|this|them|these|those|for)$/.test(target)) return;
  return {
    target,
    method: sale[2],
    option: sale[3],
    count: both ? '2' : counted?.[2] || all?.[1],
    whole: Boolean(both || counted?.[1] || all),
  };
}

function paymentQuestion(text) {
  return /^(?:(?:can (?:i|we|they|the customer) pay|what if (?:they|the customer) pay[s]?)(?: (?:by|in|with))?|do (?:we|you) accept) (cash|card|upi)$/.exec(
    text
  )?.[1];
}

async function outletPaymentMethods(req) {
  const { licenseId: license, branchId: _id } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne(
    { _id, license },
    {
      projection: {
        license: 1,
        country: 1,
        sortname: 1,
        country_id: 1,
        payment_methods_initialized: 1,
      },
    }
  );
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  const methods = require('./payment-methods');
  return methods.read(req.db, branch, true);
}

async function paymentAvailability(req, requested) {
  const methods = require('./payment-methods');
  const available = await outletPaymentMethods(req);
  const name = methods.canonical(requested);
  const label = name === 'Upi' ? 'UPI' : name;
  return available.includes(name)
    ? label +
        ' is enabled at this outlet.\nTo review the bill, say “Bill them by ' +
        label +
        '”. Nothing has been charged.'
    : label + ' is unavailable at this outlet.\nCheck the payment options in New Sale.';
}

function quoteCountEdit(text) {
  // A catalog or payment change is not a revision to a quoted count.
  if (
    /\b(?:price|cost|mrp|tax|gst|vat|discount|rate|stock|inventory|payment|cash|card|upi|balance|selling|purchase|barcode|sku|unit|category|supplier|reorder|threshold|alert|expiry|date|bill|invoice|receipt|order|name|code)\b/.test(
      text
    )
  )
    return;
  const leading = /^make (?:that|it) (.+)$/.exec(text);
  if (leading && startsWithQuantity(leading[1])) {
    const line = countedItem(leading[1]);
    if (line && !/^(?:it|them|those|these|of them|pieces?|units?)$/.test(line.name)) return line;
  }
  const named = /^(?:change|set) (.+?) to (\S+)$/.exec(text);
  if (!named || /^(?:that|it|them|those|these)$/.test(named[1])) return;
  const quantity = standaloneQuantity(named[2]);
  if (quantity !== undefined) return { name: named[1], quantity };
}

// A tender is a request for a review, never confirmation of a payment.
// Only use a bare method after we explicitly asked how to pay.
async function quotedCheckout(req, input, wholeQuote) {
  if (!req.body.conversation_id || req.body.cart_review || req.body.checkout_draft) return;
  const text = checkoutWording(input);
  const choice = /^(?:by |in )?(cash|card|upi)$/.exec(text);
  const deal = /\b(?:complete|finish|finali[sz]e)\b/.test(text)
    ? require('./ai-assist-cash-sales').billDiscount(text)
    : null;
  const prompt = checkoutPrompt(text) || deal;
  const sale = checkoutSale(text);
  const inquiry = paymentQuestion(text);
  // Whole-order price follow-ups use the same refresh as an explicit
  // requote so the basket discount survives a read or payment prompt.
  const reference = totalReference(text);
  const whole =
    /^(?:how much|(?:what(?:'s| is) )?(?:the )?(?:price|total)) for (them|those|these|both items|both products)$/.exec(
      priceSubject(text)
    );
  const discountedTotal =
    /^(?:(?:and |what about |how much |what(?:'s| is) the total )?(?:with|after) (?:the |that |this )?(?:bill )?discount|(?:use|show|what(?:'s| is)) (?:the )?discounted (?:price|total))$/.test(
      text
    );
  const chooseFull = /^use (?:the )?(?:full|catalog|undiscounted) price$/.test(text);
  const catalogTotal =
    /^show (?:the )?(?:full|catalog|undiscounted) price$/.test(text) ||
    /^(?:how much|(?:what(?:'s| is) )?(?:the )?(?:price|total)) (?:without|before) (?:the |that )?(?:bill )?discount$/.test(
      text
    );
  const edit = !sale && !prompt && !choice && !inquiry && quoteCountEdit(text);
  const refresh =
    edit ||
    wholeQuote ||
    reference ||
    whole ||
    catalogTotal ||
    discountedTotal ||
    chooseFull ||
    /^(?:(?:get|give|show|prepare|calculate)(?: me)? (?:a |the )?(?:fresh|updated|revised) (?:quote|price estimate|total)|(?:fresh|updated|revised) (?:quote|price estimate)|(?:refresh|recalculate|recheck) (?:the |this |that |my )?(?:quote|price estimate|total)|re-?quote(?: (?:it|them|that))?)(?: please)?$/.test(
      text
    );
  if (!prompt && !sale && !choice && !inquiry && !refresh) return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (choice && !last?.awaiting_quote_method) return;
  let prior =
    last?.awaiting_quote_method || (last?.quoted_price && (sale || prompt || inquiry || refresh))
      ? last.quoted_price
      : last;
  const context = require('./ai-assist-product-context');
  const basket = context.quotedBasket(req, prior);
  if (edit && (!basket || prior !== last)) return;
  if (
    !basket &&
    (prior?.intent !== 'price_estimate' ||
      prior.taxReviewId ||
      prior.priceReviewId ||
      !context.productForRead(req, prior))
  )
    return;
  let line = prior.basket_context[0];
  if (!validQuantity(line.qty)) return;
  requireQuoteRead(req);
  // A comparison is not an instruction to change the bill. Remember only
  // the rate, never a payment method, tender or previous approval.
  const compared = line.comparedRate;
  const hasComparison = Number.isFinite(compared) && compared > 0 && compared <= 100;
  if (hasComparison && !refresh && !inquiry && !deal) {
    if (!sale?.option)
      return {
        clarify:
          'Which price should I use? Say “use the discounted price” or “use the full price”.',
      };
    if (sale.option.startsWith('with ')) {
      if (basket) prior = { ...prior, quote_basis: { ...prior.quote_basis, rate: compared } };
      else {
        line = { ...line, quote: { mode: 'discount', basis: prior.quote_basis, rate: compared } };
        prior = { ...prior, basket_context: [line] };
      }
    }
  }
  if (refresh) {
    // Rebuild from the quoted IDs and counts. No tender or approval carries over.
    let rows = prior.basket_context;
    if (edit) {
      const matches = prior.quote_basis.lines.flatMap((entry, i) =>
        entry.name?.trim().toLowerCase() === edit.name ? [i] : []
      );
      if (matches.length !== 1 || !validQuantity(edit.quantity))
        return {
          refresh: {
            kind: 'price',
            clarify: !validQuantity(edit.quantity)
              ? 'Use a positive quantity up to 100,000 with up to three decimal places.'
              : matches.length > 1
                ? 'More than one line has that name. Requote the items using their SKUs.'
                : 'Which line should I reprice? Give the exact quoted item name and a positive quantity.',
          },
        };
      rows = rows.map((row, i) => (i === matches[0] ? { ...row, qty: edit.quantity } : row));
    }
    if (rows.some((row) => !validQuantity(row.qty) || !/^[a-f0-9]{24}$/i.test(row.id))) return;
    if (line.quote && line.quote.mode !== 'discount') return;
    if (
      reference?.count !== undefined &&
      (!validQuantity(reference.count) ||
        rows.reduce((sum, row) => sum + Math.round(row.qty * 1000), 0) !==
          Math.round(reference.count * 1000))
    ) {
      return {
        refresh: {
          kind: 'price',
          clarify: 'That count differs from the quote. Which items and quantities should I price?',
        },
      };
    }
    if (whole?.[1].startsWith('both ') && rows.length !== 2)
      return {
        refresh: {
          kind: 'price',
          clarify: 'Which two items should I price? Include each quantity.',
        },
      };
    const activeRate = basket ? prior.quote_basis.rate : line.quote?.rate;
    const previousRate = hasComparison ? compared : activeRate;
    if (discountedTotal && !previousRate)
      return {
        refresh: {
          kind: 'price',
          clarify: 'Which discount should I use? Give the percentage to preview.',
        },
      };
    const rate = catalogTotal || chooseFull ? 0 : discountedTotal ? previousRate : activeRate;
    return {
      refresh: {
        kind: 'price',
        lines: rows.map((row) => row.qty + ' x @item:' + row.id).join('\n'),
        refreshed: true,
        ...(!rate && !chooseFull && previousRate ? { comparedRate: previousRate } : {}),
        ...(rate ? { comparison: { mode: 'discount', rate } } : {}),
      },
    };
  }
  if (inquiry) return { inquiry, prior };
  if (deal) {
    const rate = Number(deal[1]);
    if (!Number.isFinite(rate) || rate > 100 || !/^\d+(?:\.\d{1,2})?$/.test(deal[1]))
      return { clarify: 'Use a bill discount from 0% to 100% with up to two decimal places.' };
    const basis = line.quote?.mode === 'discount' ? line.quote.basis : prior.quote_basis;
    if (!basis)
      return { clarify: 'Ask for a price with the saved item tax before applying a discount.' };
    if (hasComparison) {
      const clean = { ...line };
      delete clean.comparedRate;
      line = clean;
      prior = { ...prior, basket_context: [line, ...prior.basket_context.slice(1)] };
    }
    const update = basket
      ? { quote_basis: { ...basis, rate } }
      : { basket_context: [{ ...line, quote: { mode: 'discount', basis, rate } }] };
    return { prompt: true, rate, prior: { ...prior, ...update } };
  }
  if (basket) {
    if (sale && !/^(?:them|these|those)$/.test(sale.target))
      return {
        clarify:
          'Which item do you mean? Give each item and quantity, or say “Bill them” for the whole basket.',
      };
    if (prompt) return { prompt: true, prior };
    const useDiscount = sale?.option?.startsWith('with ');
    if (useDiscount && !prior.quote_basis.rate)
      return { clarify: 'Which discount should I use? Ask for a discounted price first.' };
    return {
      prior,
      basket: true,
      rate: sale?.option && !useDiscount ? 0 : prior.quote_basis.rate,
      method: require('./payment-methods').canonical(choice?.[1] || sale.method),
    };
  }
  if (prompt) return { prompt: true, prior };
  const count = sale?.count;
  const qty = count ? standaloneQuantity(count) : line.qty;
  if (!validQuantity(qty) || (sale?.whole && qty !== line.qty))
    return {
      clarify:
        'The quote is for ' +
        line.qty +
        '. Give the exact quantity and payment method to review a different sale.',
    };
  return {
    prior,
    qty,
    method: require('./payment-methods').canonical(choice?.[1] || sale.method),
    option: sale?.option,
  };
}

// A spoken count can refer to the last item. Leave bare digits available as SKUs.
function cashCount(input) {
  const match =
    /^(?:sell|bill|ring up) ([a-z ]+?|[1-9]\d{0,3})(?: (pcs?|pieces?))? (?:for |in )?cash$/.exec(
      input
    );
  if (!match || (!match[2] && /^\d/.test(match[1])) || /\b(?:just|make|of|please)\b/.test(match[1]))
    return;
  const qty = standaloneQuantity(match[1]);
  if (qty && validQuantity(qty)) return { qty, pieces: Boolean(match[2]) };
}

function relativeCount(input) {
  const phrase = input
    .replace(/^(?:and |what about |how much for )/, '')
    .replace(
      /^(?:(?:what|how much) )?if (?:i|we|they|he|she|the customer) (?:buys?|takes?|wants?) /,
      ''
    )
    .replace(/ please$/, '');
  if (/^double (?:that|it|the quantity)$/.test(phrase)) return (qty) => qty * 2;
  const change = /^(?:another (.+)|(.+) (more|extra|less|fewer))$/.exec(phrase);
  if (!change) return;
  const amount = standaloneQuantity(change[1] || change[2]);
  if (!validQuantity(amount)) return;
  const delta = /^(?:less|fewer)$/.test(change[3]) ? -amount : amount;
  return (qty) => (Math.round(qty * 1000) + Math.round(delta * 1000)) / 1000;
}

async function reviseQuoteCount(req, adjust) {
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    prior?.intent !== 'price_estimate' ||
    prior.scope?.branch_id !== String(req.tenantContext.branchId) ||
    prior.checkout_draft_active
  )
    return;
  requireQuoteRead(req);
  const id = require('./ai-assist-product-context').productForRead(req, prior);
  const line = prior.basket_context?.[0];
  if (
    !/^[a-f0-9]{24}$/i.test(id || '') ||
    !validQuantity(line?.qty) ||
    prior.taxReviewId ||
    prior.priceReviewId ||
    prior.quote_profit
  )
    return { kind: 'price', clarify: 'Which item and total quantity should I price?' };
  const qty = adjust(line.qty);
  if (!validQuantity(qty))
    return {
      kind: 'price',
      quoteItem: id,
      clarify: 'What total quantity should I price? Enter a number above zero and up to 100,000.',
    };
  // Carry only explicit quote terms. The pricing path reads the item again.
  const quote = line.quote;
  return {
    kind: 'price',
    lines: qty + ' x @item:' + id,
    ...(quote && quote.mode !== 'gross'
      ? { comparison: { mode: quote.mode, rate: quote.rate } }
      : {}),
  };
}

async function followUp(req, text, subject, local, fragment, conversation) {
  if (req.body.cart_review) return null;
  const input = text
    .toLowerCase()
    .replace(/^(?:please |can you |could you )/, '')
    .replace(/\s+/g, ' ');
  const { price, unit } = priceReference(input);
  if (subject && req.body.checkout_draft) {
    const previous = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    const lines = checkoutLines(req, previous)
      .split('\n')
      .map((line) => {
        const [qty, id] = line.split(' x ');
        return { qty: Number(qty), id };
      });
    if (lines.length > 30 || lines.some((line) => !validQuantity(line.qty)))
      return {
        kind: subject,
        clarify: 'Review the quantities and check up to 30 items at a time.',
      };
    return {
      kind: subject,
      checkout: true,
      lines: lines.map(({ qty, id }) => qty + ' x @item:' + id).join('\n'),
      shortagesOnly: subject === 'alternatives' && /\b(?:when|if)\b/.test(input),
    };
  }
  const remaining = remainingStock(input);
  if (!req.body.conversation_id && !price && !unit && !remaining) return null;
  if (
    /^(?:use|take|try|choose|check|pick|go with) (?:all|both)(?: the)?(?: suggested)? (?:alternatives|substitutes|replacements)$/.test(
      input
    )
  )
    return replacement(req, 'all');
  const swap =
    /^(?:use|take|try|choose|check|pick|go with) (?:(.+?) of )?(?:the )?(?:(first|second|third|last) )?(?:alternatives?|substitutes?|replacements?)(?: (?:number |#)?([1-9]\d?))?(?: instead)?$/.exec(
      input
    );
  if (swap && !(swap[2] && swap[3]))
    return replacement(req, { quantityText: swap[1], ordinal: swap[2], position: swap[3] });
  const pair = /^(replace|swap) (.+ (?:with|for) .+)$/.exec(input);
  if (pair) return replacement(req, { kind: pair[1], text: pair[2] });
  const named = /^(?:use|take|try|choose|check|pick|go with) (.+ instead(?: of .+)?)$/.exec(input);
  if (named) return replacement(req, { kind: 'named', text: named[1] });
  const checkout = await quotedCheckout(req, input, fragment?.whole);
  if (checkout?.refresh) return checkout.refresh;
  if (checkout?.inquiry)
    return { kind: 'price', askMethod: checkout.prior, inquiry: checkout.inquiry };
  if (checkout?.clarify) return { kind: 'sale', clarify: checkout.clarify };
  if (checkout?.prompt)
    return {
      kind: 'sale',
      askMethod: checkout.prior,
      clarify:
        checkout.rate !== undefined
          ? 'How will the customer pay? Review the bill with ' +
            checkout.rate +
            '% off next.\nNothing has been charged.'
          : 'How will the customer pay? Enter the payment method to review the bill. Nothing has been charged.',
    };
  let sale = checkout
    ? [input, 'them', checkout.option]
    : /^(?:sell|ring up) (.+?) (?:for |in )?cash(?: (with (?:that|the|this) discount|without (?:that |the |a )?discount|at (?:the )?catalog price))?$/.exec(
        input
      );
  const implicit = !checkout && !req.body.checkout_draft && cashCount(input);
  if (implicit) sale = [input, implicit.qty + ' of them'];
  const canReply =
    !sale && req.body.conversation_id && !req.body.checkout_draft && !req.body.cart_review;
  const adjust = canReply && relativeCount(input);
  if (adjust) return reviseQuoteCount(req, adjust);
  let quantityReply = canReply ? standaloneQuantity(input) : undefined;
  const withUnits = canReply && quoteQuantity(input);
  const quoteCount =
    withUnits && withUnits.raw !== input ? standaloneQuantity(withUnits.raw) : undefined;
  const stock = remaining || local?.position !== undefined || local?.again;
  const available = /^(?:are|is) (.+?) (?:available|in stock)$/.exec(input);
  const revision = /^(?:(?:what|how) about|and for) (.+)$/.exec(input);
  const ref = subject ? 'them' : stock ? undefined : price || (sale || available || revision)?.[1];
  if (!ref && !stock && !unit && !quantityReply && !validQuantity(quoteCount)) return null;
  // Bare numeric price lookups may be barcodes. A revision or a spoken
  // number can change the count without naming the product again.
  const quantityOnly =
    ref && (revision || (price && !/\d/.test(ref))) && countedItem(ref + ' them');
  const counted = quantityOnly?.name === 'them' ? quantityOnly : ref && countedItem(ref);
  const target = counted ? counted.name.replace(/^of /, '') : ref;
  const ordinal =
    /^(?:the )?(first|second|third|fourth|fifth|last|[1-9]\d?(?:st|nd|rd|th)) (?:one|item|line)$/.exec(
      target
    );
  if (
    ref &&
    !ordinal &&
    !/^(?:it|that|this|these|those|them|the same|the same items?)$/.test(target)
  )
    return null;
  const missingItem = implicit
    ? { kind: 'sale', clarify: 'Which item should I sell? Give the item name or SKU and quantity.' }
    : remaining
      ? { kind: 'stock', clarify: 'Which product should I check? Give the item name or SKU.' }
      : unit || (price && !subject && quantityOnly?.name !== 'them' && !ordinal)
        ? { kind: 'price', clarify: 'Which item do you mean? Give the item name or SKU.' }
        : null;
  if (!req.body.conversation_id) return missingItem;
  const prior =
    conversation?.prior ||
    checkout?.prior ||
    (await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    }));
  const branchId = String(req.tenantContext.branchId);
  if (
    canReply &&
    prior?.intent === 'price_estimate_help' &&
    prior.awaiting_stock_quantity === true &&
    prior.scope?.branch_id === branchId &&
    prior.basket_context?.length === 1 &&
    /^[a-f0-9]{24}$/i.test(prior.basket_context[0]?.id || '')
  ) {
    const quantity = quantityReply ?? quoteCount;
    if (validQuantity(quantity))
      return {
        kind: 'availability',
        quantity,
        lines: quantity + ' x @item:' + prior.basket_context[0].id,
      };
  }
  const pendingCash =
    prior?.intent === 'price_estimate_help' &&
    prior.awaiting_cash_quantity === true &&
    prior.basket_context?.length === 1 &&
    !req.body.cart_review &&
    !req.body.checkout_draft;
  // A correction to a price inquiry must never resume a cash checkout.
  const pendingQuote =
    prior?.intent === 'price_estimate_help' &&
    prior.awaiting_quote_quantity === true &&
    !sale &&
    !pendingCash &&
    !req.body.cart_review &&
    !req.body.checkout_draft &&
    prior.basket_context?.length === 1 &&
    (validQuantity(quantityReply) || validQuantity(quoteCount) || validQuantity(fragment?.qty));
  if (pendingQuote && validQuantity(quoteCount)) quantityReply = quoteCount;
  if (!pendingQuote && !ref && !stock && !unit && !quantityReply) return null;
  if (quantityReply && !pendingCash && !pendingQuote) return null;
  // A catalog result identifies the item only. Never infer a quantity or
  // displace a checkout. Cash reviews reload the item by ID in this outlet.
  if (
    price &&
    target === 'it' &&
    !counted &&
    !subject &&
    (['catalog_review', 'catalog_status'].includes(prior?.intent) ||
      prior?.priceReviewId ||
      prior?.taxReviewId)
  ) {
    const reviews = require('./ai-assist-item-tax');
    const review = await reviews.reviewPriceItem(req, reviews.reviewContext(prior));
    if (review)
      return {
        kind: 'price',
        lines: '1 x @item:' + review.itemId,
        catalogReview: review,
      };
  }
  const savedProduct = require('./ai-assist-product-context').savedProduct(prior);
  const catalogId = savedProduct ? prior.itemId : prior?.catalogTargetId;
  const fromCatalog =
    ((prior?.intent === 'item_availability' && prior.catalogItemName) ||
      (savedProduct && (price || unit || stock || available || sale))) &&
    !(sale && (req.body.checkout_draft || req.body.cart_review || prior.checkout_draft_active)) &&
    !subject &&
    (!revision || (prior.intent === 'item_availability' && quantityOnly?.name === 'them')) &&
    !ordinal &&
    local?.position === undefined;
  if (fromCatalog) {
    if (prior.catalog_branch !== branchId || !/^[a-f0-9]{24}$/.test(catalogId))
      return {
        kind: stock ? 'stock' : available ? 'availability' : 'price',
        clarify: 'Which item do you mean? Give the item name or SKU.',
      };
  } else if (
    (!pendingCash &&
      !pendingQuote &&
      !['price_estimate', 'item_availability'].includes(prior?.intent)) ||
    prior.scope?.branch_id !== branchId
  )
    return missingItem;
  if (revision && !counted && !ordinal) return null;
  // A conditional request refers to shortages in the requested basket.
  // The alternatives table only lists possible swaps. Re-read stock before
  // deciding which original lines still need a replacement.
  const substitute = conversation?.subject === 'alternatives';
  const shortagesOnly =
    subject === 'alternatives' &&
    (/\b(?:when|if)\b/.test(input) || (substitute && prior.basket_context?.length > 1));
  if (
    prior.presentations?.length > 1 &&
    !substitute &&
    !shortagesOnly &&
    !(subject && /\brequested (?:items|products)\b/.test(input))
  )
    return {
      ...(subject === 'price' ? { kind: 'price' } : {}),
      clarify: 'Do you mean the requested product or an alternative? Give the item name or code.',
    };
  let selected = fromCatalog ? [{ id: catalogId }] : prior.basket_context;
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > 30 ||
    selected.some((row) => !row || !/^[a-f0-9]{24}$/.test(row.id))
  )
    return missingItem;
  // A product lookup names the item but never authorizes using the entire
  // outlet balance as the customer's requested quantity.
  if (fragment?.whole && selected.some((row) => !validQuantity(row.qty))) {
    return selected.length === 1 && !prior.checkout_draft_active
      ? { kind: 'price', quoteItem: selected[0].id, clarify: 'How many units should I price?' }
      : { kind: 'price', clarify: 'Which items and quantities should I price?' };
  }
  if (conversation?.subject === 'price') {
    if (selected.some((row) => !validQuantity(row.qty)))
      return {
        kind: 'price',
        clarify: 'How many units should I price? Include the item name and quantity.',
      };
    if (
      conversation.count !== undefined &&
      (!validQuantity(conversation.count) ||
        selected.reduce((sum, row) => sum + Math.round(row.qty * 1000), 0) !==
          Math.round(conversation.count * 1000))
    )
      return {
        kind: 'price',
        clarify:
          'That count differs from the stock check. Which items and quantities should I price?',
      };
  }
  const kind =
    quantityReply && pendingCash
      ? 'sale'
      : local?.quantity !== undefined
        ? 'availability'
        : subject ||
          (sale
            ? 'sale'
            : stock
              ? 'stock'
              : available || (revision && prior.intent === 'item_availability')
                ? 'availability'
                : 'price');
  if (local?.position !== undefined) {
    const position = local.position === 'last' ? selected.length : local.position;
    if (prior.presentation?.rows?.length !== selected.length || !selected[position - 1])
      return null;
    selected = [selected[position - 1]];
  } else if (ordinal) {
    const position =
      { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, last: selected.length }[ordinal[1]] ||
      Number.parseInt(ordinal[1], 10);
    if (!selected[position - 1])
      return {
        kind,
        clarify: 'That line is outside the previous list. Choose an item by name or code.',
      };
    selected = [selected[position - 1]];
  }
  // Only a fresh, single-line quote can carry a bill discount. Never
  // carry an illustrative tax override into the payment review.
  const quoted =
    prior.intent === 'price_estimate' &&
    prior.basket_context?.length === 1 &&
    !req.body.checkout_draft &&
    !prior.checkout_draft_active &&
    selected[0]?.quote;
  const useDiscount = sale?.[2]?.startsWith('with ');
  const catalog = sale?.[2] && !useDiscount;
  const discount = quoted?.mode === 'discount' && quoted;
  if (
    sale &&
    prior?.basket_context?.[0]?.quote &&
    (req.body.checkout_draft || prior.checkout_draft_active)
  )
    return {
      kind: 'sale',
      clarify: 'Finish or dismiss the current checkout before using a quote.',
    };
  if (sale && useDiscount && !discount)
    return {
      kind: 'sale',
      clarify: 'Which discount should I use? Ask for a discounted price first.',
    };
  if (sale && !catalog && quoted && !discount) {
    if (counted)
      return {
        kind: 'sale',
        clarify:
          'Checkout uses the saved price and tax. Repeat the quantity and add “at catalog price” to review the sale.',
      };
    return {
      kind: 'sale',
      clarify:
        'That was a price comparison. Checkout uses the saved item tax.\nTo review the current price, say “Sell them for cash at catalog price”.',
    };
  }
  const choose = selected.length > 1 && (counted || unit || /^(?:it|this|that)$/.test(target));
  if (choose && sale)
    return {
      kind,
      clarify: 'Which item do you mean? Give the item name or code and the quantity you want.',
    };
  if (sale && !counted && selected.some((row) => !row.qty)) {
    if (
      selected.length === 1 &&
      !req.body.checkout_draft &&
      !req.body.cart_review &&
      !prior.checkout_draft_active
    )
      return {
        clarify: 'How many should I sell for cash?',
        cashItem: selected[0].id,
        kind: 'sale',
      };
    return {
      clarify:
        'How many should I sell? Include the quantity and payment method, for example “Sell two of them for cash”.',
    };
  }
  const lines = selected.map((row) => [
    row.id,
    checkout?.qty ??
      quantityReply ??
      local?.quantity ??
      counted?.quantity ??
      (unit || stock ? 1 : (row.qty ?? 1)),
  ]);
  if (lines.some(([, qty]) => !validQuantity(qty)))
    return {
      invalidQuantity: true,
      clarify: 'Enter a positive quantity with up to three decimal places.',
    };
  return {
    lines: lines.map(([id, qty]) => qty + ' x @item:' + id).join('\n'),
    kind,
    shortagesOnly,
    ...(pendingQuote && validQuantity(quoteCount) ? { requestedUnits: withUnits.units } : {}),
    ...(revision && kind === 'availability' && counted ? { quantity: counted.quantity } : {}),
    ...(implicit?.pieces ? { pieces: true } : {}),
    ...(checkout && sale ? { method: checkout.method } : {}),
    ...(checkout?.basket
      ? { discountQuote: { basis: prior.quote_basis.lines, rate: checkout.rate } }
      : {}),
    // A plain single-item quote has no discount object. Carry its pricing
    // terms too, while still allowing an explicit change in unit count.
    ...(sale &&
    !catalog &&
    !quoted &&
    prior.intent === 'price_estimate' &&
    prior.basket_context?.length === 1 &&
    prior.quote_basis?.item
      ? { discountQuote: { basis: prior.quote_basis, rate: 0 } }
      : {}),
    ...(discount && !catalog && sale ? { discountQuote: discount } : {}),
    ...(quoted &&
    (revision || (discount && fragment?.keepDiscount)) &&
    kind === 'price' &&
    quoted.mode !== 'gross'
      ? { comparison: { mode: quoted.mode, rate: quoted.rate } }
      : {}),
    chooseQuantity: choose ? (counted?.quantity ?? 1) : undefined,
  };
}

// Searching for a quote is a read operation. Keep it available to users
// without checkout privileges and return only product identification fields.
function publicChoice({ id, name, code, unit }) {
  return { id, name, code, ...(unit ? { unit } : {}) };
}

function requireItems(req, prefs) {
  if (
    !req.assistAccess.cloud ||
    !allowed(req.user, 'item', 'read') ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    throw Object.assign(
      new Error('Your role needs item read access and AI Assist insights to check stock.'),
      { statusCode: 403 }
    );
}

async function search(req, res) {
  requireItems(req, await platform.getPreferences(req));
  const model = await dashboard.ensureContext(req);
  const page = await drafts.searchPage(
    model,
    await model.getCollection('items'),
    req.body?.query,
    'pos',
    req.body?.after
  );
  res.set('Cache-Control', 'private, no-store');
  return res.json({ type: 'success', data: { ...page, choices: page.choices.map(publicChoice) } });
}

// Structured choices never return to free-text routing. Accept only read
// enquiries and resolve every line against the current outlet on each turn.
async function selection(req, res, prefs, question) {
  requireItems(req, prefs);
  const { enquiry, lines } = req.body.basket_selection || {};
  const invalid = () =>
    res.status(400).json({ type: 'error', message: 'Choose an item again to check this basket.' });
  if (!['stock', 'availability', 'alternatives', 'price'].includes(enquiry)) return invalid();
  try {
    drafts.parse(lines);
  } catch {
    return invalid();
  }
  // A picker click sends a product label, not the original question.
  // Only keep the immediately preceding outlet’s read-only display preferences.
  let stockLanguage, threshold, incoming, taxDetail, comparison;
  if (['stock', 'price'].includes(enquiry) && req.body.conversation_id) {
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    if (
      prior?.intent === 'price_estimate_help' &&
      prior.basket_context?.branch === String(req.tenantContext.branchId)
    ) {
      if (enquiry === 'price') {
        taxDetail = prior.basket_context.taxDetail === true;
        comparison = prior.basket_context.comparison;
      } else {
        stockLanguage = prior.basket_context.stockLanguage;
        threshold = prior.basket_context.threshold === true;
        incoming = prior.basket_context.incoming === true;
      }
    }
  }
  const data = await fromChat(req, question, prefs, {
    enquiry,
    items: lines,
    resolved: true,
    taxDetail,
    comparison,
    threshold,
    incoming,
    stockLanguage,
  });
  return res.json({ type: 'success', data });
}

// Catalog questions can describe an existing listing in the past tense.
// Keep historical, outlet-specific and multi-step requests out of this read.
function listingSubject(input, question) {
  // A customer directory query can also end in "in the system?".
  if (require('./ai-assist-customer-matches').matches(question)) return;
  const added = /^did (it|this|that) get (?:added|created|saved|listed)$/i.exec(input);
  if (added) return added;
  const prefix = /^(?:check|confirm|tell me|find out|see) (?:if|whether) /i;
  const checked = prefix.test(input);
  const text = input.replace(prefix, '');
  const asking = checked || /\?\s*$/.test(question);
  // Spoken confirmations can put the product before the verb. Restrict
  // short forms to questions and leave stock quantities to availability.
  const confirmation =
    asking &&
    !/\b(?:available|stock|on hand|left)\b/i.test(text) &&
    (/^(?:already got|is there) (.+?) (?:already|yet)$/i.exec(text) ||
      /^already got (.+)$/i.exec(text) ||
      /^(?:is )?(.+?) (?:is )?(?:already )?there (?:or no|right|ah)$/i.exec(text) ||
      /^(.+?) (?:is )?(?:already )?(?:added|saved|listed|created) (?:or not|or no|ah|right)$/i.exec(
        text
      ));
  const match =
    confirmation ||
    listingShorthand(text) ||
    /^did (.+?) get (?:added|created|saved|listed)$/i.exec(text) ||
    /^is (.+?) (?:already )?(?:on (?:our |the |my )?(?:item|product) list|(?:there )?in (?:our|my|this) (?:shop|store|outlet))$/i.exec(
      text
    ) ||
    /^is (it|this|that|this item|that item) (?:already )?there now$/i.exec(text) ||
    (!/ (?:in stock|available|on hand) or not$/i.test(text) &&
      /^(?:do )?(?:i|we|you) (?:already )?have (.+?) or not$/i.exec(text)) ||
    /^(?:did (?:we|i|you) (?:already )?(?:add|create|list|save)|have (?:we|i|you) (?:already )?(?:added|created|listed|saved)) (.+?)(?: (?:to|in) (?:our |the |my )?(?:items|products|catalog(?:ue)?|item list|product list))?(?: already| before| yet)?$/i.exec(
      text
    ) ||
    /^(?:is|was|has) (.+?) (?:already )?(?:been )?(?:added|created|listed|saved)(?: (?:to|in) (?:our |the |my )?(?:items|products|catalog(?:ue)?|item list|product list))?(?: already| yet)?$/i.exec(
      text
    ) ||
    /^(?:is there|is|check for|look for|search for) (.+?) (?:already )?(?:there )?in (?:our |the |my )?(?:items|products|catalog(?:ue)?|item list|product list|inventory|system|list)(?: already| yet)?$/i.exec(
      text
    ) ||
    ((checked || /\?\s*$/.test(question)) &&
      /^(.+?) (?:is )?(?:already )?in (?:our |the |my )?(?:(?:item|product) list|items|products|catalog(?:ue)?|inventory|system|list)$/i.exec(
        text
      )) ||
    /^does (?:this|our|the) (?:store|shop|outlet) (?:sell|carry|stock) (.+)$/i.exec(text) ||
    /^(?:is )?(.+?) (?:is )?(?:already there|there already|there or not)$/i.exec(text) ||
    ((checked || /\?\s*$/.test(question)) &&
      /^(?:already have|(?:we )?got) (.+?)(?: or not| already)?$/i.exec(text)) ||
    ((checked || /\?\s*$/.test(question)) &&
      !/^(?:does|is|has|was) /i.test(text) &&
      (/^(.+?) (?:is |(?:has )?been )?(?:already )?(?:listed|registered)(?: already| yet)?$/i.exec(
        text
      ) ||
        /^(.+?) (?:already )?exists?$/i.exec(text) ||
        /^(.+?) (?:(?:is |(?:has )?been )(?:already )?|already )(?:added|created)(?: already| yet)?$/i.exec(
          text
        ) ||
        /^(.+?) (?:added|created) (?:already|yet)$/i.exec(text))) ||
    ((checked || /\?\s*$/.test(question)) &&
      !/ (?:available|in stock|on hand)$/i.test(text) &&
      /^we already got (.+?)$/i.exec(text)) ||
    /^(?:check|confirm) (.+?) (?:already )?exists$/i.exec(text);
  if (
    !match ||
    /^(?:there|an? (?:item|product) (?:called|named))\b/i.test(match[1]) ||
    /\b(?:yesterday|last|today|tomorrow|when|who|before|after|since|on|at|from|by|into|to|then|and|cart|basket|bill|order|invoice|receipt|history)\b/i.test(
      match[1]
    )
  )
    return;
  return match;
}

// Counter questions often omit the auxiliary verb. Keep catalog membership
// separate from availability so zero stock never implies a missing product.
function productQuestion(text, question, missingAvailability = false) {
  const request = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:please |(?:can|could) you )+/i, '')
    .replace(/^(?:can|could) (?:i|we) (?=check (?:if|whether) )/i, '');
  const input = request
    .replace(/ (in (?:the |our |my )?(?:items|products|catalog(?:ue)?)) (?:right )?now$/i, ' $1')
    .replace(/^(?:check|confirm|tell me|find out|see) (?:if|whether) /i, '')
    .replace(/ (available|in stock) (?:or not|ah)$/i, ' $1');
  // Preserve complete on-hand requests, including "Loose Rice stock on hand".
  if (onHandItem(input)) return null;
  const namedItem =
    /^(?:(?:do )?(?:i|we|you) (?:already )?have|have (?:i|we|you) (?:already )?got|is there) (?:an? )?(?:item|product) (?:called|named) (.+?)(?: already)?$/i.exec(
      input
    );
  const got = /^have (?:we|you) got (.+)$/i.exec(input);
  const catalog =
    namedItem ||
    (missingAvailability && /^do (?:we|you) have (.+)$/i.exec(input)) ||
    /^(?:(?:do )?(?:we|you|i) (?:already )?have|have (?:we|you|i) (?:already )?got) (.+?)(?: already)? in (?:(?:my|our|the) (?:shop|store)|(?:my |our |the )?(?:catalog(?:ue)?|items|products|(?:item|product) list|inventory))(?: already| yet)?$/i.exec(
      input
    ) ||
    listingSubject(request, question) ||
    (/\?\s*$/.test(question) &&
      /^(?!is |are |how |what |who |why |where |when |do |we |any |there |.*\bis there$)(.+?) there$/i.exec(
        input
      )) ||
    (/\?\s*$/.test(question) && /^(.+?) is (?:already )?there$/i.exec(input)) ||
    /^(?:(?:do )?(?:we|you|i) (?:already have (.+)|have (.+?) already)|have (?:we|you|i) (?:already got (.+)|got (.+) already)|do (?:we|you|i) (?:already )?(?:sell|carry|stock) (.+?)(?: already| yet)?)$/i.exec(
      input
    ) ||
    /^(?:does (.+?) (?:already )?exist|is (.+?) (?:already )?(?:there(?: in (?:my|our|this|the) (?:shop|store|outlet))?|listed|registered|in (?:the |our |my )?(?:items|products|(?:item|product) list|catalog(?:ue)?)))$/i.exec(
      input
    ) ||
    /^(?:is )?(.+?) already (?:added|listed|registered)$/i.exec(input) ||
    (/\?\s*$/.test(question) && /^we have (.+)$/i.exec(input));
  // Only implicit local references belong to the active outlet.
  const stock =
    !catalog &&
    (/^(?:is|are) (.+?) (?:available|in stock) (?:here|at this (?:branch|outlet|store|shop))$/i.exec(
      input
    ) ||
      /^(?:(?:do (?:we|you) have|have (?:we|you) got|is there) any (.+?)(?: left| available| in stock| on hand)?|any (.+?) (?:left|available|in stock|on hand|in (?:the |our |my )?(?:shop|store)))$/i.exec(
        input
      ) ||
      /^(?:(?:do (?:we|you) have|have (?:we|you) got|we already got) )?(.+?) (?:already )?(?:available|in stock|on hand)$/i.exec(
        input
      ));
  if (!catalog && !stock && !got) return null;
  const name = (catalog || stock || got).slice(1).find(Boolean).trim();
  // Leave reports, commands, non-product entities and existing basket
  // references to their dedicated handlers.
  if (
    !onHandItem('stock for ' + name) ||
    /^(?:enough|any|what|which|who|why|where|when|how|can|could|should|is|are|was|were|do|does|did|show|list|find|check|add|sell|remove|change|update|set|make|give|tell|please)\b/i.test(
      name
    ) ||
    /^(?:(?:a|an|the|my|our|this|that|these|those) )?(?:customer|supplier|employee|user|branch|outlet|invoice|receipt|order|sale|bill|payment|tax|discount|feature|report|shift|session|store|shop|account|service|category|location|device|subscription|table|register|role|counter|plan|refund|quotation)s?\b/i.test(
      name
    ) ||
    /\b(?:today|tomorrow|this week|last night|in (?:the |my |our )?(?:cart|basket|bill)|at (?:another|all) (?:branches|outlets))\b/i.test(
      name
    )
  )
    return null;
  if (
    stock &&
    /^(?:these|those|the requested|requested|selected|the selected|items|products|all|anything|everything|stock|still|left)\b/i.test(
      name
    )
  )
    return null;
  if (catalog || (!stock && got && !countedItem(name))) {
    const counted = /^(?:we )?got /i.test(input) && countedItem(name);
    return {
      name,
      catalog: true,
      ...(counted ? { counted, query: 'is ' + name + ' available' } : {}),
    };
  }
  const quantity = countedItem(name) || /^(?:it|that|this|these|those|them)$/i.test(name);
  return { name, query: quantity ? 'is ' + name + ' available' : 'stock for ' + name };
}

// An item can exist even when it is out of stock or unavailable for checkout.
// An explicit item assignment takes precedence over its original branch.
// Keep name and SKU alternatives separate from outlet eligibility.
async function outletItems(context) {
  const { licenseId: license, branchId: branch_id } = context;
  if (!license || !branch_id)
    throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  return {
    license,
    is_deleted: { $ne: true },
    $and: [
      (await require('./demo-data').filter(context)) || {},
      {
        $or: [
          { 'branch_access.branch_id': branch_id },
          { 'branch_access.0': { $exists: false }, branch_id },
        ],
      },
    ],
  };
}

function manualSearchName(req, last) {
  const entry = last?.intent === 'help' && (last.manual_creation || last.manualCatalogSearch);
  if (entry?.branch === String(req.tenantContext.branchId)) return entry.name;
}

async function catalogPresence(req, name, prefs, question, counted) {
  const pronoun = /^(?:it|(?:this|that)(?: item| product)?)$/i.test(name);
  if (!req.assistAccess.cloud) {
    const offer = require('./ai-assist-workflows').cloudPrompt(
      req.assistAccess.state,
      'check the live item catalog'
    );
    // Reuse only the search term from the immediately preceding manual
    // creation instructions. Community cannot confirm a live catalog entry.
    let searchName = pronoun ? undefined : name;
    if (
      pronoun &&
      req.assistAccess.state === 'community' &&
      req.body.conversation_id &&
      !req.body.cart_review &&
      !req.body.checkout_draft
    ) {
      const last = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      searchName = manualSearchName(req, last);
    }
    let term = searchName ? '“' + searchName + '”' : 'the item name or SKU';
    const shorter =
      / (?:item|product) (?:available|in stock)[?.!]*$/i.test(question.trim()) &&
      /^(.+) (?:item|product)$/i.exec(name);
    if (shorter && !counted) term += '. If there’s no match, try “' + shorter[1] + '”';
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = {
      intent: 'help',
      conversation_id,
      ...offer,
      answer: counted
        ? 'Open Inventory → Items and check “' +
          counted.name +
          '” against ' +
          counted.quantity +
          ' in the same unit.\nIf the number is part of the name, search for ' +
          term +
          '.'
        : 'Open Inventory → Items and search for ' +
          term +
          '.\n' +
          (offer.cloud_offer === 'signup'
            ? 'Live catalog checks require Posnic Cloud.'
            : offer.answer),
    };
    await platform.saveMessage(req, conversation_id, 'assistant', {
      ...data,
      ...(req.assistAccess.state === 'community' && searchName && !counted
        ? { manualCatalogSearch: { branch: String(req.tenantContext.branchId), name: searchName } }
        : {}),
      manualPriceGuide: true,
      manualPriceBranch: String(req.tenantContext.branchId),
    });
    return data;
  }
  requireItems(req, prefs);
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const pending = previous?.pendingItemTax;
  const review = await require('./ai-assist-catalog').pendingCreationName(req, previous, prefs);
  const clarifyItem = () => ({
    intent: 'price_estimate_help',
    answer: 'Which item name or SKU should I check?',
    conversation_id: req.body.conversation_id,
  });
  let reference;
  if (pronoun) {
    // A pending creation has no saved ID. Once saved, follow the original
    // item through renames without picking up a different item with its old name.
    name = pending?.name || review?.name;
    if (!name && !req.body.cart_review) {
      reference = require('./ai-assist-product-context').productForRead(req, previous);
      if (!reference && !previous?.catalogTargetId) name = previous?.catalogItemName;
    }
    if (!name && !/^[a-f0-9]{24}$/i.test(reference)) return clarifyItem();
  }
  await dashboard.ensureContext(req);
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const items = req.db.collection('items');
  const filter = await outletItems(req.tenantContext);
  const projection = {
    name: 1,
    itemid: 1,
    track_inventory: 1,
    available_quantity: 1,
    reorder_point: 1,
    unit: 1,
    items_expiry_date: 1,
  };
  const target = reference
    ? { _id: new (require('mongodb').ObjectId)(reference) }
    : { $or: [{ name }, { itemid: name }] };
  const exact = await items
    .find({ ...filter, ...target }, { projection })
    .collation({ locale: 'en', strength: 2 })
    .limit(5)
    .toArray();
  const { activeCatalog } = require('./ask-posnic-catalog');
  if (reference) {
    if (!exact.length) return clarifyItem();
    name = exact[0].name;
  }
  // "Got 7 Up?" may be a whole product name. Prefer that exact match before treating the number as quantity.
  if (counted && !exact.length) return null;
  const data = { intent: 'item_availability', catalogItemName: name };
  let catalogTargetId;
  if (exact.length === 1) {
    const item = exact[0];
    const active = await items.findOne(
      { ...filter, ...activeCatalog(), _id: item._id },
      { projection: { _id: 1 } }
    );
    const branch = await req.db
      .collection('branches')
      .findOne(
        { _id: branch_id, license },
        { projection: { time_zone: 1, branch_name: 1, notification_range: 1 } }
      );
    if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
    if (active) catalogTargetId = String(item._id);
    const [, amount, state] = stockRow(item, outletDay(branch));
    const alert = stockAlert(item, branch, state);
    data.answer =
      'Yes, ' +
      item.name +
      (item.itemid ? ' (SKU ' + item.itemid + ')' : '') +
      ' already exists at ' +
      branch.branch_name +
      '. ' +
      (active
        ? (amount === '—' ? '' : amount + ' on hand. ') +
          state +
          '.' +
          (alert ? '\n' + stockPosition(alert) : '')
        : 'It is outside the active catalog.');
  } else {
    const similar = exact.length
      ? exact
      : await items
          .find(
            {
              ...filter,
              ...activeCatalog(),
              name: { $regex: name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' },
            },
            { projection: { name: 1, itemid: 1 } }
          )
          .limit(5)
          .maxTimeMS(2000)
          .toArray();
    data.answer = exact.length
      ? 'Several items match ' + name + '.'
      : 'I found no exact match for “' + name + '” at this outlet.';
    if (similar.length)
      data.answer +=
        ' Check these items before adding another one. ' +
        similar
          .map((row) => row.name + (row.itemid ? ' (SKU ' + row.itemid + ')' : ''))
          .join(', ') +
        '.';
    else if (pending && productLabel(pending.name) === productLabel(name)) {
      data.pendingItemTax = pending;
      data.answer +=
        ' To add ' +
        pending.name +
        ' at ' +
        pending.currency +
        ' ' +
        pending.amount +
        (pending.exclusive ? ' plus tax' : ' including tax') +
        ', which configured tax should I use?';
      data.suggestions = previous.suggestions;
    }
  }
  const sameReview = !exact.length && review && productLabel(review.name) === productLabel(name);
  if (sameReview) data.answer += '\nThe new item is awaiting approval. It hasn’t been saved.';
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    ...(catalogTargetId ? { catalogTargetId, catalog_branch: String(branch_id) } : {}),
    ...(sameReview
      ? {
          creationReviewId: review.id,
          catalog_branch: String(branch_id),
          includesCost: review.includesCost,
        }
      : {}),
  });
  return { ...data, conversation_id };
}

// Menu listing and order-channel availability are separate item settings.
function hiddenMenuList(text) {
  const request = text
    .toLowerCase()
    .replace(/[’]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:please|can you|could you|would you) )*/, '')
    .replace(/^(?:(?:show|list|find|display)(?: me)?|which|what) /, '');
  return /^(?:(?:all|the|our|my) )*(?:items|products|dishes)(?: (?:that|which))?(?: (?:are|have been))? (?:hidden|excluded|not (?:visible|shown|listed)|aren't (?:visible|shown|listed)) (?:from|on|in) (?:(?:the|my|our|customer|online|digital|qr) )*menu$/.test(
    request
  );
}

async function hiddenMenuItems(req, question, prefs) {
  const manual =
    'Open Inventory → Items and edit the item.\nCheck “Show on menu” to see whether it is listed.';
  let data = { intent: 'help', answer: manual };
  if (req.assistAccess.cloud) {
    requireItems(req, prefs);
    await dashboard.ensureContext(req);
    const { licenseId: license, branchId: branch_id } = req.tenantContext;
    const items = await req.db
      .collection('items')
      .find(
        {
          license,
          branch_id,
          ...require('./ask-posnic-catalog').activeCatalog(),
          ...(await require('./demo-data').filter(req.tenantContext)),
          show_on_menu: false,
        },
        { projection: { name: 1, itemid: 1 } }
      )
      .sort({ name: 1, _id: 1 })
      .limit(51)
      .maxTimeMS(2000)
      .toArray();
    const answer =
      items.length > 50
        ? 'Showing the first 50 active items with “Show on menu” off at this outlet.'
        : items.length
          ? items.length +
            ' active ' +
            (items.length === 1 ? 'item has' : 'items have') +
            ' “Show on menu” off at this outlet.'
          : 'No active items have “Show on menu” off at this outlet.';
    data = {
      intent: 'item_availability',
      answer,
      summary: answer,
      scope: { branch_id: String(branch_id) },
    };
    if (items.length)
      data.presentation = {
        version: 1,
        title: 'Hidden from menu',
        layout: 'basketCheck',
        paginate: true,
        columns: ['Item', 'SKU', 'Show on menu'],
        rows: items
          .slice(0, 50)
          .map((item) => [String(item.name || '—'), String(item.itemid ?? '—'), 'Off']),
      };
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  return { ...data, conversation_id };
}

async function packageHelp(req, question) {
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = {
    intent: 'price_estimate_help',
    conversation_id,
    answer:
      'I couldn’t match the package to one selling unit. Check the SKU and unit in Items, then ask again.',
  };
  await platform.saveMessage(req, conversation_id, 'assistant', data);
  return data;
}

// A spoken quantity can follow the item. Keep the entire item name and
// validate the requested count before passing it to the stock calculator.
function orderCoverage(text) {
  // A buyer asking about availability has not instructed the shop to ring up a sale.
  const buyer =
    /^(?:can|could|may) i (?:buy|get) (.+?) (?:with|for|in) cash(?: (?:right )?now)?$/i.exec(
      text
    ) ||
    /^क्या मैं (.+?) (?:कैश|नकद) से खरीद सकत[ाी] हूँ$/u.exec(text) ||
    /^நான் (.+?) (?:பணத்தில்|ரொக்கமாக) வாங்க முடியுமா$/u.exec(text);
  if (buyer) {
    if (/(?:^| )(?:नहीं|और|या|कल|வேண்டாம்|மற்றும்|அல்லது|நாளை)(?: |$)/u.test(buyer[1])) return;
    const line = buyer[1].replace(/^[०-९௦-௯]+(?= )/u, (digits) =>
      digits.replace(/./gu, (d) => String(d.charCodeAt(0) - (d >= '௦' ? 0x0be6 : 0x0966)))
    );
    text = 'can i sell ' + line;
  }
  const order =
    /^(?:can|could) (?:we|i) (?:get|supply|provide|fill|cover) (.+?) for (?:this|the|that|my|our) order$/i.exec(
      text
    );
  const sell = /^(?:can|could) (?:we|i) sell (.+?)(?: (?:right )?now)?$/i.exec(text);
  const packed =
    /^(?:(?:can|could) (?:i|we) sell|do (?:we|you|i) have(?: enough for)?) (\S+) (bottles?|box(?:es)?|cases?|cans?|packs?|packets?|cartons?|bags?) of (.+?)(?: in stock)?$/i.exec(
      text
    ) ||
    /^(\S+) (bottles?|box(?:es)?|cases?|cans?|packs?|packets?|cartons?|bags?) of (.+?) (?:available|in stock)$/i.exec(
      text
    );
  const counted = packed
    ? { quantity: standaloneQuantity(packed[1].toLowerCase()), name: packed[3] }
    : order
      ? countedItem(order[1])
      : sell && countedItem(sell[1]);
  if (sell && counted) counted.name = counted.name.replace(/^(?:units?|pieces?) of /i, '');
  // References such as “five of them” need the prior selection. Don't consume
  // price requests, conditional sales or instructions to perform a second step.
  if (
    sell &&
    (!counted ||
      /[?!:;]|\b(?:of|these|those|units?|pieces?|for|to|in|from|here|with|then|now|discount|on|bill|invoice|charge|cash|customer|before|after|instead|per|each|price|tax)\b/i.test(
        counted.name
      ))
  )
    return;
  const match =
    !order &&
    (/^(?:is there|do (?:we|you|i) have|have (?:we|you) got) enough (?:stock of )?(.+?) (?:for (?:an? order of )?|to (?:sell|supply|provide) )(.+)$/i.exec(
      text
    ) ||
      /^how (?:many|much) more (.+?) do (?:we|i) need for (?:an?|the) order of (.+)$/i.exec(text));
  if (!counted && !match) return;
  const name = (counted ? counted.name : match[1]).trim();
  const requested = !counted && match[2].toLowerCase().replace(/ (?:units?|pieces?)$/, '');
  const packageCount =
    requested &&
    /^(.+) (bottles?|box(?:es)?|cases?|cans?|packs?|packets?|cartons?|bags?)$/.exec(requested);
  const qty = counted
    ? counted.quantity
    : standaloneQuantity(packageCount ? packageCount[1] : requested);
  if (
    !validQuantity(qty) ||
    !name ||
    name.length > 120 ||
    /[,;+\n]|\b(?:it|this|that|them|stock|items?|products?|orders?|sales?|payments?|branches?|outlets?|and|or|except|if|unless|without|at|reserve|hold|sell|pay|today|tomorrow|yesterday)\b/i.test(
      name
    )
  )
    return;
  return {
    name,
    qty,
    ...(buyer ? { cashInquiry: true } : {}),
    ...(packed ? { unit: packed[2] } : packageCount ? { unit: packageCount[2] } : {}),
  };
}

// Only an explicit price-only request can override document language.
// Ordinary saved quotations and named customers keep their own workflow.
function estimateOnly(text) {
  const match =
    /^(?:(?:can|could|would) you |please )?(?:quote(?: me)?(?: for)?|(?:give|show) (?:me |us )?(?:a |the )?(?:quote|price|estimate|total) for|price) (.+?)(?:,? without (?:starting|creating|making|opening|issuing|raising) (?:a |an |the )?(?:bill|invoice|sale|order|checkout)|,? (?:price|estimate) only)$/i.exec(
      text
    );
  if (
    !match ||
    /[;\n]|\b(?:send|save|pay|charge|discount|branch|outlet|customer|email|instead|except|or|then|unless|if)\b/i.test(
      match[1]
    )
  )
    return;
  return basket('How much for ' + match[1]);
}

// A target is supplied by the operator, not the outlet's reorder point.
function stockTarget(text) {
  const match =
    /^how (?:many|much) more (.+?) (?:do (?:we|i) need )?to (?:reach|get to|make it) (\S+)$/i.exec(
      text
    ) ||
    /^(?:how many (.+?) (?:are we |are you )?short of (\S+)(?: are we)?|(?:we are|we['’]re) short by how many (.+?) (?:compared to|out of) (\S+))$/i.exec(
      text
    );
  if (!match) return;
  const name = match[1] || match[3];
  const qty = standaloneQuantity((match[2] || match[4]).toLowerCase());
  if (
    !Number.isFinite(qty) ||
    qty <= 0 ||
    name.length > 120 ||
    /[,;+\n]|\b(?:sales|bills|orders|invoices|customers|payments|days|staff|employees|branches|and|or|yesterday|today)\b/i.test(
      name
    )
  )
    return;
  return { name, qty };
}

// Keep only the purpose of the last manual check. A guide is never a saved
// product, a live quote or an instruction to edit a checkout.
function metricEquivalent(qty, unit) {
  if (!validQuantity(qty)) return;
  const smaller = { kg: 'g', l: 'ml' }[unit];
  const larger = { g: 'kg', ml: 'l' }[unit];
  if (!smaller && !larger) return;
  const scaled = smaller ? Math.round(qty * 1000) : qty / 1000;
  if (validQuantity(scaled)) return { qty: scaled, unit: smaller || larger };
}

async function manualQuantityGuide(qty, units, req, text) {
  if (units) {
    if (/^(?:(?:and|so) )?(?:for|what about|how about) /i.test(text)) {
      const prior = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      if (!prior?.manualPriceGuide || prior.intent !== 'help')
        return { clarify: 'Which product do you mean? Check its selling unit in Items.' };
    }
    const equivalent = metricEquivalent(qty, units[0]);
    const labels = {
      kg: 'kilograms (kg)',
      g: 'grams (g)',
      l: 'litres (L)',
      ml: 'millilitres (ml)',
    };
    if (equivalent)
      return (
        'Check the item’s selling unit.\nIn an empty New Sale, enter ' +
        qty +
        ' for ' +
        labels[units[0]] +
        ' or ' +
        equivalent.qty +
        ' for ' +
        labels[equivalent.unit] +
        '.\nCheck the total with tax, then remove the item.'
      );
    return (
      'Confirm the selling unit is “' +
      units[0] +
      '”.\nIn an empty New Sale, enter ' +
      qty +
      '.\nCheck total with tax, then remove it.'
    );
  }
  return (
    'In an empty New Sale, set the item quantity to ' +
    qty +
    ' and check the total with tax.\nRemove the item when you finish checking.'
  );
}

function itemTaxQuestion(question) {
  return /^(?:what(?:'s| is)? (?:the |its |that item's )?(?:tax|vat|gst)\b|how much (?:is )?(?:the )?(?:tax|gst|vat)\b)/i.test(
    question.trim()
  );
}

function manualQuoteQuantity(text) {
  const request = basket(text);
  if (!request || /[,;+\n&]|\b(?:and|or|plus|with|each|per|discount|off)\b/i.test(request)) return;
  const line = countedItem(request.toLowerCase());
  if (line && validQuantity(line.quantity) && !namedMeasure(text) && !measuredQuantity(request))
    return line.quantity;
}

function manualTenderGuide(tender) {
  if (tender.clarify) return tender.clarify;
  const describe = (part) => (part.code ? part.code + ' ' : '') + part.value;
  const cash = describe(tender);
  if (!tender.electronic)
    return (
      'In New Sale, check the total including tax.\nSubtract it from ' +
      cash +
      ' in the same currency. A negative result means more is due.'
    );
  const { method, code, value } = tender.electronic;
  if (code && tender.code && code !== tender.code)
    return 'Check the total in New Sale. Use the same currency for both amounts.';
  if (!Number(value) || !Number(tender.value))
    return 'Enter a positive amount for each payment method.';
  const label = method === 'upi' ? 'UPI' : 'Card';
  return (
    'Subtract ' +
    label +
    ' ' +
    describe(tender.electronic) +
    ' from the New Sale total.\nIf negative, recheck the split.\nOtherwise subtract the balance from ' +
    cash +
    ' cash.'
  );
}

// Keep both complete replies together for the server translation extractor.
function manualCatalogGuide(stock) {
  return {
    answer: stock
      ? 'Open Inventory → Items and search by name or SKU.\nCheck the quantity for this branch. Untracked items have no stock count.'
      : 'In an empty New Sale, enter each quantity and check the total with tax.\nRemove items after checking prices.',
  };
}
async function manualPriceFollowUp(req, text, tender, spokenPrice) {
  const adjust =
    !req.body.checkout_draft && !req.body.cart_review && relativeCount(text.toLowerCase());
  if (adjust || tender || spokenPrice) {
    const prior =
      req.body.conversation_id &&
      (await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      }));
    const sameQuote =
      prior?.intent === 'help' &&
      prior.manualPriceGuide &&
      prior.manualPriceBranch === String(req.tenantContext.branchId);
    if (tender)
      return {
        answer: manualTenderGuide(tender),
        manualQuantity: sameQuote ? prior.manualQuantity : undefined,
      };
    if (!sameQuote) return;
    if (spokenPrice) {
      const qty = spokenPrice.qty ?? prior.manualQuantity;
      return validQuantity(qty)
        ? { manualQuantity: qty, answer: await manualQuantityGuide(qty) }
        : manualCatalogGuide(false).answer;
    }
    const qty = validQuantity(prior.manualQuantity) && adjust(prior.manualQuantity);
    if (!validQuantity(qty))
      return 'In an empty New Sale, enter the revised quantity for each item and check the total with tax.\nRemove the items after checking.';
    return { manualQuantity: qty, answer: await manualQuantityGuide(qty) };
  }
  if (!req.body.conversation_id) return;
  const tax = productPrice.contextualTax(text) || productPrice.taxFollowUp(text);
  const count = /^(?:and for|what about|how about) (.+)$/i.exec(text);
  const qty = count && standaloneQuantity(count[1].toLowerCase());
  const change = /^(?:(?:what|how) about|and) ([\p{L}\d][\p{L}\d .'-]{0,79})$/iu.exec(text);
  if (qty != null && !validQuantity(qty)) return;
  if (!tax && !validQuantity(qty)) {
    if (
      !change ||
      /\b(?:for|it|this|that|last|next|month|week|year|gst|expenses?|purchases?|staff|ytd|then|also|or)\b/i.test(
        change[1]
      )
    )
      return;
    // Use the same product-name exclusions as a catalog presence question.
    if (!productQuestion('do we sell ' + change[1], text)) return;
  }
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (prior?.intent !== 'help' || prior.manualPriceGuide !== true) return;
  if (tax) {
    if (prior.manualPriceBranch !== String(req.tenantContext.branchId)) return;
    return 'Open Inventory → Items and check the product’s tax rate.\nIn an empty New Sale, enter the quantity to see the tax amount, then remove the item.';
  }
  return validQuantity(qty)
    ? manualQuantityGuide(qty)
    : 'In an empty New Sale, search for the other item and check its total with tax.\nRemove it when you finish checking.';
}

// Tender is hypothetical. Only the refreshed quote survives this read.
// A cash question can put the tender before or after the request for
// change. Require both clauses and explicit amounts, never a sale reference.
function spokenTender(phrase) {
  const question =
    /^(?:how much (?:change(?: (?:is due|should i give|do i give))?|to return|(?:should|do) i (?:give back|return))|what(?:['’]s| is) (?:the )?change|what change (?:should|do) i give)$/;
  const payment =
    /^(?:(?:the )?customer|they|he|she|i) (?:(?:gives?|gave|hands?|handed) (?:me |over )?|(?:pays?|paid) (?:with )?)(.{1,64})$/;
  const conditional = phrase.split(/,? if /);
  if (conditional.length === 2 && question.test(conditional[0]))
    return payment.exec(conditional[1])?.[1];
  const parts = /^(?:if )?(.{1,80}?),? ((?:how much|what).+)$/.exec(phrase);
  if (parts && question.test(parts[2])) return payment.exec(parts[1])?.[1];
}

function changeQuestion(phrase) {
  const raw =
    /^(?:how much change(?: (?:is due|do i give|should i give))?|what(?:'s| is) (?:the )?change) (?:from|for|on|out of) (.+)$/.exec(
      phrase
    )?.[1] || spokenTender(phrase);
  if (!raw) return;
  const parts = raw.split(/\s+(?:plus|and)\s+|\s*\+\s*/);
  if (parts.length === 1) return tenderAmount(raw.replace(/ (?:in )?cash$/, ''));
  if (parts.length !== 2) return;
  // Only an explicit cash leg can generate change. Never turn excess
  // electronic payment into cash, or assume the method of an unlabeled leg.
  const legs = parts.map((part) => {
    const match = /^(.+?) (?:by |in |on )?(cash|card|upi)$/.exec(part);
    const amount = tenderAmount(match ? match[1] : part);
    if (amount) return { ...amount, method: match?.[2] };
  });
  if (!legs.every(Boolean)) return;
  const cash = legs.find((leg) => leg.method === 'cash');
  const electronic = legs.find((leg) => leg.method === 'card' || leg.method === 'upi');
  if (cash && electronic) return { ...cash, electronic };
  if (legs.some((leg) => !leg.method))
    return {
      clarify:
        'Which amount is cash? Include both amounts and payment methods so I can check the change.',
    };
  if (!cash)
    return {
      clarify: 'Neither payment is cash. Check the split in New Sale before taking payment.',
    };
  return { clarify: 'What is the total cash amount received?' };
}

function tenderAmount(raw) {
  const amount =
    /^(?:(₹|rs\.?|inr|usd|eur|gbp)\s*)?(\d{1,12}(?:\.\d{1,6})?)(?:\s*(rs\.?|rupees?|inr|usd|eur|gbp))?$/.exec(
      raw
    );
  if (!amount || (amount[1] && amount[3])) return;
  const code = amount[1] || amount[3];
  return {
    value: amount[2],
    code: code && (/^(?:₹|rs|rupee)/.test(code) ? 'INR' : code.toUpperCase()),
  };
}

async function changeEstimate(req, tender, total, currency, format) {
  if (tender.clarify) return tender.clarify;
  const money = require('../utils/currency');
  const due = money.toMinor(total, currency);
  const electronic = tender.electronic;
  const amounts = electronic ? [tender, electronic] : [tender];
  if (amounts.some((part) => part.code && part.code !== currency.currencyCode))
    return 'Total ' + format(total) + '. Enter all amounts in the outlet currency.';
  if (
    amounts.some(
      (part) =>
        (part.value.split('.')[1] || '').length > currency.currencyDigits ||
        Number(part.value) * 10 ** currency.currencyDigits > Number.MAX_SAFE_INTEGER
    )
  )
    return (
      'Total ' +
      format(total) +
      '. Check the amounts and use up to ' +
      currency.currencyDigits +
      ' decimal places.'
    );
  const cash = money.toMinor(tender.value, currency);
  const paid = electronic ? money.toMinor(electronic.value, currency) : 0;
  const label = electronic?.method === 'upi' ? 'UPI' : 'Card';
  if (electronic) {
    const methods = await outletPaymentMethods(req);
    if (!methods.includes('Cash'))
      return 'Cash is unavailable at this outlet.\nCheck the payment options in New Sale.';
    if (!methods.includes(require('./payment-methods').canonical(electronic.method)))
      return label + ' is unavailable at this outlet.\nCheck the payment options in New Sale.';
    if (paid > due)
      return (
        label +
        ' amount exceeds the total of ' +
        format(total) +
        '.\nCheck the split before taking payment.'
      );
    if (!paid || !cash) return 'Enter a positive amount for each payment method.';
  }
  const difference = cash - (due - paid);
  const result =
    difference === 0
      ? 'Exact cash. No change.'
      : (difference < 0 ? 'Still due ' : 'Change ') +
        format(money.fromMinor(Math.abs(difference), currency)) +
        '.';
  if (electronic)
    return (
      result +
      '\nTotal ' +
      format(total) +
      ' · ' +
      label +
      ' ' +
      format(money.fromMinor(paid, currency)) +
      ' · Cash ' +
      format(money.fromMinor(cash, currency))
    );
  return (
    result +
    '\nTotal ' +
    format(total) +
    ' · If paid ' +
    format(money.fromMinor(cash, currency)) +
    ' in cash.'
  );
}

// Retain a spoken selling unit until the item is reloaded from the outlet.
// Never use the number of bottles as the number of cartons, or infer a pack size.
function quoteQuantity(text) {
  const fraction = measuredQuantity(text);
  if (fraction) return { raw: String(fraction.quantity), units: fraction.units };
  const compact = /^(\d+(?:\.\d+)?)(kg|g|l|ml)$/.exec(text);
  if (compact) return { raw: compact[1], units: drafts.sellingUnit(compact[2]) };
  const match = /^(.+) (\S+)$/.exec(text);
  if (match && /^units?$/.test(match[2])) return { raw: match[1] };
  if (match) {
    const units = drafts.sellingUnit(match[2]) || (/^cases?$/.test(match[2]) && ['case', 'cases']);
    if (units) return { raw: match[1], units };
  }
  return { raw: text };
}

// Only try a named measure after normal catalog lookup has failed. A label
// such as "500g Coffee" may itself be a packaged product.
function namedMeasure(text) {
  const match =
    /^(?:how much for|(?:what(?:'s| is) (?:the )?)?price (?:for|of)) (\d+(?:\.\d{1,3})?)\s*(kg|kilos?|kilograms?|g|grams?|l|litres?|liters?|ml|millilitres?|milliliters?) (?:of )?([\p{L}\p{N}][\p{L}\p{N} .'-]{0,79})$/iu.exec(
      priceSubject(text.trim().replace(/[?!]$/, ''))
    );
  if (
    !match ||
    !validQuantity(Number(match[1])) ||
    /\b(?:and|or|with|plus|including|excluding)\b/i.test(match[3])
  )
    return;
  return { qty: Number(match[1]), units: drafts.sellingUnit(match[2]), name: match[3] };
}

class QuoteUnitMismatch extends Error {
  constructor(item, soldAs) {
    super(item.name + ' is sold by the ' + soldAs + '. What quantity do you want in that unit?');
    this.itemId = String(item._id);
  }
}

function checkQuoteUnit(items, units) {
  if (!units) return;
  if (items.length !== 1)
    throw new Error('Which item should I price? Include the name and quantity.');
  const item = items[0].item;
  const saved = String(item.unit || '')
    .trim()
    .toLowerCase();
  if (units.includes(saved)) return;
  // Only scale a read-only quote after resolving one current outlet item.
  // Thousandths are the smallest supported quantity. Never round a measure.
  const equivalent = metricEquivalent(items[0].qty, units[0]);
  if (equivalent && drafts.sellingUnit(saved)?.[0] === equivalent.unit) {
    items[0].qty = equivalent.qty;
    return;
  }
  // Legacy each-price items have no specific package or measure.
  const each = ['', 'qty', 'unit', 'units', 'each'].includes(saved);
  if (each && ['piece', 'bottle'].includes(units[0])) return;
  throw new QuoteUnitMismatch(item, each ? 'individual unit' : saved);
}

// Resolve cost pronouns only against a current product or a verified quote.
// A purchase plan can also be followed by "what will that cost?".
function spokenPriceReference(text) {
  const phrase = priceSubject(text.toLowerCase().replace(/\s+/g, ' '));
  const match =
    /^(?:how much|what) (?:will|would|does) (?:it|that|this) cost(?: me)?(?: for (.+))?$/.exec(
      phrase
    );
  if (!match && !/^how much (?:do|should) (?:i|we) charge for (?:it|that|this)$/.test(phrase))
    return;
  if (!match?.[1]) return { whole: true };
  const qty = standaloneQuantity(match[1]);
  if (validQuantity(qty)) return { qty };
}

// Resolve conversational fragments through the same scoped reads as a full
// question. Never strip a product name, date, outlet, or additional instruction.
function shortProductRead(text) {
  // Keep existing stock questions on the original basket and clarification path.
  if (remainingStock(text)) return;
  const phrase = productPrice.customerPayOrder(
    text
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/^(?:and|so) /, '')
      .replace(/ (?:right now|now|please|pls)$/, '')
  );
  const gap = /^how many more do (?:i|we) need for (.+)$/.exec(phrase);
  if (gap) {
    const qty = standaloneQuantity(gap[1]);
    if (validQuantity(qty)) return { query: 'Do we have enough for ' + qty };
  }
  const tender = changeQuestion(phrase);
  if (tender)
    return { query: 'How much for them including tax', whole: true, keepDiscount: true, tender };
  if (
    /^(?:how much|(?:what(?:'s| is) )?(?:the )?total) for all (?:of )?(?:them|these|those)$/.test(
      priceSubject(phrase)
    )
  )
    return { query: 'How much for them including tax', whole: true, keepDiscount: true };
  // A price mentioned for verification is never an instruction to change it.
  if (
    /^(?:is (?:the )?(?:tax|gst|vat) included in|does) (?:₹\s*|(?:rs\.?|inr) )?\d+(?:\.\d+)?(?: ?(?:rs\.?|rupees?))?(?: include (?:tax|gst|vat))?$/.test(
      phrase
    ) &&
    (!phrase.startsWith('does ') || phrase.includes(' include '))
  )
    return { query: 'How much for 1 of them including tax', qty: 1, unit: true };
  // Interpret packs of twelve only in read-only price questions.
  const taxedCount =
    /^(?:(?:what(?:'s| is) (?:the )?)?(?:total|price) (?:with|including|after) (?:tax|gst|vat)|how much (?:is )?(?:the )?(?:tax|gst|vat)(?: alone| only| amount)?|what(?:'s| is) (?:the )?(?:tax|gst|vat)(?: amount)?) (?:for|on) (.+)$/.exec(
      phrase
    );
  const dozen =
    /^(?:how much|(?:what(?:'s| is) )?(?:the )?(?:total|price)) for (.+? dozens?)(?: of (?:them|these|those))?(?: (?:with|including) (?:tax|gst|vat))?$/.exec(
      phrase
    );
  if (taxedCount || dozen) {
    const { raw, units } = quoteQuantity(
      (taxedCount || dozen)[1].replace(/ of (?:these|them|those)$/, '')
    );
    const packs = /^(.+?) dozens?$/.exec(raw);
    const count = packs?.[1] === 'a' ? 1 : standaloneQuantity(packs?.[1] || raw);
    if (count !== undefined || raw === 'zero') {
      const qty = packs ? count * 12 : count;
      if (!validQuantity(qty)) return { askQuoteQuantity: true };
      return {
        query: 'How much for ' + qty + ' of them including tax',
        qty,
        requestedUnits: units,
        breakdown: true,
        keepDiscount: true,
      };
    }
  }
  // Verification uses the saved unit price. A number supplied in a question
  // must never become a new rate, price, or quantity.
  if (
    /^(?:is (?:it |the |its )?(?:(?:tax|gst) \d+(?:\.\d+)?\s*(?:%|percent)|\d+(?:\.\d+)?\s*(?:%|percent) (?:tax|gst)|(?:the )?price (?:tax )?(?:inclusive|exclusive)|(?:₹|rs\.? )?\d+(?:\.\d+)?(?:rs)? (?:including|plus|incl\.?) (?:gst|tax))|(?:tax|gst) included or extra|is it (?:tax )?(?:inclusive|exclusive)|(?:what is (?:the |its )?)?(?:tax|gst) rate)$/.test(
      phrase
    )
  )
    return { query: 'How much for 1 of them including tax', unit: true, qty: 1 };
  if (/^(?:price|rate) without (?:gst|tax)$/.test(phrase))
    return { query: 'What is its price before tax', unit: true, qty: 1 };
  // Let the existing unit-price path reset a previous multi-unit quote.
  if (priceReference(phrase).unit) return;
  // Bare "and for 3?" belongs to the existing conversation-aware quantity handler.
  const revision = /^(?:(?:what|how) about|for) (.+)$/.exec(phrase);
  // Only a quantity and an optional selling unit can replace the current count.
  // Keep named products and additional instructions on their normal paths.
  const amount =
    /^(?:what|how) about for (.+)$/.exec(phrase) ||
    /^(?:how much|(?:what(?:'s| is) )?(?:the )?(?:price|total)|how much (?:(?:will|would|does|should) )?(?:(?:the |a )?customer|they|he|she) pays?) for (.+?)(?: then)?$/.exec(
      phrase
    ) ||
    /^(?:what )?if (?:they|he|she|(?:the |a )?customer) (?:buys?|takes?) (.+)$/.exec(phrase) ||
    /^(?:what if (?:i|we) sell|what (?:will|would|does) (?:the )?customer pay for|how much if (?:i|we) (?:take|buy|sell)) (.+)$/.exec(
      phrase
    ) ||
    /^if (?:i|we) sell (.+?)(?: of (?:these|them))?[,]? (?:how much (?:is it|would it be|will it be)|what(?:'s| is) the total)$/.exec(
      phrase
    ) ||
    // A bare quantity must not swallow the subject in "if we sell 3, how much is it?".
    /^(.+?),? how much(?: (?:is it|will it be|would it be))?$/.exec(phrase);
  const requested = (amount || revision)?.[1];
  const measured = requested && quoteQuantity(requested);
  if (measured && (amount || measured.raw !== requested)) {
    const { raw, units } = measured;
    const n = standaloneQuantity(raw);
    if (
      !validQuantity(n) &&
      (raw === 'zero' ||
        n !== undefined ||
        /^[-+]?\d+(?:\.\d+)?$/.test(raw) ||
        (raw.split(' or ').length === 2 &&
          raw.split(' or ').every((x) => standaloneQuantity(x) !== undefined)))
    )
      return { askQuoteQuantity: true };
    if (n && validQuantity(n))
      return {
        query: 'How much for ' + n + ' of them including tax',
        qty: n,
        requestedUnits: units,
        keepDiscount: true,
      };
  }
  if (
    /^(?:(?:what(?:'s|s| is| will be) )?(?:(?:its|the|that) )?(?:final (?:price|rate)|(?:selling )?(?:price|rate) (?:with|after|including|incl\.?) (?:tax|gst|vat))|(?:show(?: me)?|what(?:'s|s| is)) (?:the |its )?(?:tax|gst|vat) (?:amount|break ?(?:up|down))|how much (?:tax|gst|vat) is included)$/.test(
      phrase
    )
  )
    return /\b(?:selling price|rate|its price)\b/.test(phrase)
      ? { query: 'How much for 1 of them including tax', unit: true, qty: 1 }
      : { query: 'How much for it including tax', unit: true };
  if (
    /^how many(?: (?:units|pieces))?(?: of (?:these|those|them|it))? (?:do (?:we|i) (?:still )?have(?: left| in stock| on hand| in hand)?|(?:are )?in hand|can (?:we|i) sell)$/.test(
      phrase
    ) ||
    /^do (?:we|i) (?:still )?have any(?: of (?:these|those|them|it))? (?:left|in stock|on hand)$/.test(
      phrase
    ) ||
    /^how many (?:bottles|packs|boxes|cans) of (?:it|them) do (?:we|i) have$/.test(phrase) ||
    /^(?:what|how) about (?:(?:its|the) )?(?:stock|quantity on hand)$/.test(phrase) ||
    /^what(?:'s| is) (?:its|the) (?:current )?stock$/.test(phrase)
  )
    return { query: 'How much stock is left' };
  if (
    /^(?:what (?:selling )?price (?:did you (?:save|set)|was (?:saved|set))|what(?:'s| is) (?:its|the) saved (?:selling )?price)$/.test(
      phrase
    )
  )
    return { query: 'How much for 1 of them including tax', qty: 1, unit: true, savedPrice: true };
  if (
    /^(?:how much (?:each|apiece|per (?:item|unit|piece))|(?:what(?:'s|s| is) )?the (?:selling |unit )?price|(?:selling |unit )price)$/.test(
      phrase
    )
  )
    return {
      query: 'How much for 1 of them including tax',
      qty: 1,
      unit: true,
      keepDiscount: !phrase.includes('selling'),
    };
  const count = /^(?:how much|(?:the )?price) for (.+?) of (?:those|these|them)$/.exec(phrase);
  const qty = count && standaloneQuantity(count[1]);
  if (qty && validQuantity(qty))
    return { query: 'How much for ' + qty + ' of them including tax', qty, keepDiscount: true };
}

// Share one outlet-scoped lookup, but project only the requested field.
const productDetails = [
  {
    key: 'supplier',
    label: 'Supplier',
    terms:
      /^(?:assigned supplier|its supplier|which supplier do (?:we|i) buy it from|who supplies (?:it|this item))$/i,
    projection: { supplier_id: 1 },
    guide:
      'Open Inventory → Items and select the product.\nCheck the assigned supplier in its details.',
  },
  {
    key: 'mrp',
    label: 'MRP',
    terms: /^(?:mrp|maximum retail price)$/i,
    projection: { mrp_price: 1 },
    guide:
      'Open Items and check the MRP field for the product.\nThe selling price and tax are separate.',
  },
  {
    key: 'sku',
    label: 'SKU',
    terms: /^(?:sku|item code|product code)$/i,
    projection: { itemid: 1 },
    guide: 'Open Inventory → Items and search for the product.\nCheck its SKU in the item details.',
  },
  {
    key: 'barcode',
    label: 'Barcode',
    terms: /^bar ?codes?$/i,
    projection: { barcode_id: 1, barcodes: 1 },
    guide:
      'Open Inventory → Items and search for the product.\nCheck its barcode in the item details.',
  },
  {
    key: 'cost',
    label: 'Purchase cost',
    terms: /^(?:cost price|purchase (?:cost|price)|buying price|unit cost)$/i,
    projection: { company_price: 1 },
    guide:
      'Open Inventory → Items and search for the product.\nViewing purchase cost requires financial access.',
  },
];

// Single-field price and stock questions have dedicated basket and comparison
// handlers. Compose these fields only when a whole list describes one item.
const combinedDetails = [
  ...productDetails,
  {
    key: 'stock',
    label: 'Stock',
    terms: /^(?:(?:current )?stock|quantity on hand|availability)$/i,
    projection: { track_inventory: 1, available_quantity: 1, unit: 1, items_expiry_date: 1 },
  },
  {
    key: 'level',
    label: 'Reorder level',
    terms: /^(?:reorder (?:level|point)|alert level)$/i,
    projection: { track_inventory: 1, reorder_point: 1 },
  },
  {
    key: 'price',
    label: 'Selling price with tax',
    terms: /^(?:selling |unit )?price(?: (?:including|with) (?:gst|tax))?$/i,
    projection: {
      selling_price: 1,
      discount_amount: 1,
      discount_percentage: 1,
      open_price: 1,
      tax_type: 1,
      tax: 1,
      unit: 1,
    },
  },
  {
    key: 'tax',
    label: 'Tax',
    terms: /^(?:gst|tax)(?: rate)?$/i,
    projection: { tax_type: 1, tax: 1 },
  },
];

function fieldList(text) {
  if (!/[,&]|\band\b/i.test(text)) return;
  const tokens = text.split(/\s*(?:,\s*(?:and\s+)?|&|\s+and\s+)\s*/i);
  if (tokens.length < 2 || tokens.length > combinedDetails.length) return;
  const fields = [];
  for (const token of tokens) {
    const part = token.replace(/^(?:its|the) /i, '');
    const field = combinedDetails.find(
      (f) => f.terms.test(part) || (f.key === 'supplier' && /^supplier$/i.test(part))
    );
    if (!field) return;
    if (!fields.includes(field)) fields.push(field);
  }
  return fields.length > 1 ? fields : undefined;
}

function combinedRequest(parts) {
  let fields = fieldList(parts[1]),
    subject = parts[2];
  // Resolve a leading name only when the entire suffix is a list of known fields.
  if (!fields && !subject && /[,&]|\band\b/i.test(parts[1]) && parts[1].length <= 160) {
    const words = parts[1].split(' ');
    for (let i = 1; i < words.length && i <= 10; i++) {
      const name = words
        .slice(0, i)
        .join(' ')
        .replace(/['’]s$/i, '');
      if (
        /[,;&?!]|\b(?:and|or|change|update|add|delete|sell|set|compare|show|what|for|of|how|my|all|today|yesterday)\b/i.test(
          name
        )
      )
        break;
      fields = fieldList(words.slice(i).join(' '));
      if (fields) {
        subject = name;
        break;
      }
    }
  }
  if (!fields) return;
  if (/^(?:it|this|that|this item|that item)$/i.test(subject)) subject = undefined;
  const label = fields.map((f) => f.label).join(', ');
  return {
    subject,
    fields,
    field: {
      key: 'combined',
      label,
      projection: Object.assign({}, ...fields.map((f) => f.projection)),
      guide: 'Open Inventory → Items and search for the product.\nCheck ' + label + '.',
    },
  };
}

// Resolve each clause separately. Only combine reads for one product, and
// leave quantities, checkout requests and comparisons to their own handlers.
function productClause(clause) {
  const text = clause
    .trim()
    .replace(/[?.]+$/, '')
    .trim();
  if (/^how many (?:are left|are in stock|do we have|remain)$/i.test(text))
    return { field: 'stock' };
  if (
    /^(?:what(?:'s| is) (?:the|its) (?:selling )?price|how much (?:is it|does it cost))(?: (?:with|including) (?:tax|gst))?$/i.test(
      text
    )
  )
    return { field: 'price' };
  const stock =
    onHandItem(text) ||
    /^(?:(?:do )?(?:we|you|i) (?:already )?have (.+?)(?: already)?|is (.+?) (?:available|in stock))$/i
      .exec(text)
      ?.slice(1)
      .find(Boolean);
  const price =
    !stock &&
    /^(?:how much is |what(?:'s| is) (?:the )?(?:selling )?price (?:of|for) )(.+?)(?: (?:with|including) (?:tax|gst))?$/i.exec(
      text
    )?.[1];
  const subject = stock || price;
  if (
    !subject ||
    subject.length > 100 ||
    /^(?:\d+|one|two|three|enough|any|more)\s|[,;?!]|\b(?:stock|sales|items|products|today|yesterday|profit|sell|add|change|update|compare|or|vs|without|before|excluding)\b/i.test(
      subject
    )
  )
    return;
  return {
    field: stock ? 'stock' : 'price',
    subject: /^(?:it|this|that|this item|that item)$/i.test(subject) ? undefined : subject,
  };
}

function conversationalDetails(text) {
  if (text.length > 240) return;
  const parts = text
    .replace(/^(?:please |can you tell me )/i, '')
    .split(/\s*(?:[?,]\s*(?:and\s+)?|&|\s+and\s+)\s*/i);
  if (parts.length !== 2) return;
  const [first, second] = parts.map(productClause);
  if (!first || !second || first.field === second.field) return;
  if (
    first.subject &&
    second.subject &&
    first.subject.toLowerCase() !== second.subject.toLowerCase()
  )
    return;
  return combinedRequest([
    text,
    first.field + ' and ' + second.field,
    first.subject || second.subject,
  ]);
}

function detailRequest(text) {
  text = text.replace(/^who supplies (.+)$/i, 'assigned supplier for $1');
  if (/^(?:what|who)(?:'s| is) its supplier$/i.test(text)) text = 'assigned supplier';
  const parts =
    /^(?:(?:what(?:['’]?s| is| are)|show(?: me)?|check|tell me) )?(?:(?:the|its|this item's|that item's) )?(.+?)(?: (?:of|for) (.{1,100}))?$/i.exec(
      text
    );
  if (!parts) return;
  const combined = combinedRequest(parts);
  if (combined) return combined;
  const field = productDetails.find((entry) => entry.terms.test(parts[1]));
  if (field)
    return {
      field,
      subject: /^(?:it|this|that|this item|that item)$/i.test(parts[2]) ? undefined : parts[2],
    };
}

async function currentCostQuestion(req, question) {
  if (!req.body.conversation_id) return false;
  const detail = detailRequest(
    question
      .trim()
      .replace(/[?.!]+$/, '')
      .trim()
  );
  if (detail?.field.key !== 'cost' || detail.subject) return false;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  return !!require('./ai-assist-product-context').productForRead(req, last);
}

function describeDetail(item, field, branch) {
  const title = require('../utils/item-barcodes').label(item);
  const missing =
    'No ' +
    (field.key === 'cost' || field.key === 'barcode' ? field.label.toLowerCase() : field.label) +
    ' is recorded for ' +
    title +
    '.';
  const prefix = title + ' · ' + field.label + ' ';
  if (field.key === 'sku') {
    const sku = String(item.itemid ?? '').trim();
    return sku ? prefix + sku : missing;
  }
  if (field.key === 'barcode') {
    const codes = require('../utils/item-barcodes').codes(item);
    if (!codes.length) return missing;
    return (
      prefix +
      codes.slice(0, 3).join(', ') +
      (codes.length > 3 ? '\nOpen Items to see all barcodes.' : '')
    );
  }
  const cost = field.key === 'cost';
  const amount = catalogNumber(cost ? item.company_price : item.mrp_price);
  if (!Number.isFinite(amount) || amount < 0 || (!cost && amount === 0)) return missing;
  const money = require('../utils/currency');
  const currency = money.policy(branch);
  if (cost && Number(amount.toFixed(currency.currencyDigits)) !== amount)
    return (
      prefix +
      [currency.currencyCode, amount].filter((v) => v !== undefined && v !== '').join(' ') +
      '.'
    );
  return prefix + money.format(amount, branch) + '.';
}

async function assignedSupplier(req, item) {
  // The denormalized supplier_name can outlive a supplier or its outlet assignment.
  const id = String(item.supplier_id || '');
  const { licenseId: license, branchId: branch_id } = req.tenantContext;
  const supplier =
    /^[a-f0-9]{24}$/i.test(id) &&
    (await req.db.collection('suppliers').findOne(
      {
        ...(await require('./demo-data').filter(req.tenantContext)),
        _id: new (require('mongodb').ObjectId)(id),
        license,
        branch_id,
        is_deleted: { $ne: true },
        is_active: { $ne: false },
        status: { $nin: ['inactive', 'deleted', 'disabled'] },
      },
      { projection: { name: 1 } }
    ));
  const title = require('../utils/item-barcodes').label(item);
  return supplier?.name
    ? title + ' · Assigned supplier: ' + supplier.name
    : 'No active supplier is linked to ' + title + ' in this outlet.';
}

async function describeFields(req, item, branch, fields) {
  const title = require('../utils/item-barcodes').label(item);
  const money = require('../utils/currency');
  const values = [];
  for (const field of fields) {
    switch (field.key) {
      case 'price': {
        try {
          const line = drafts.catalogLine(item, 1, true, false);
          if (line.tax_value && !['inclusive', 'exclusive'].includes(line.tax_type)) {
            values.push('Check the tax type in Items');
            break;
          }
          const quote = priceBasket(branch, [line]);
          values.push('Price with tax ' + money.format(quote.rows[0].total, branch));
        } catch (error) {
          if (!(error instanceof drafts.CatalogReviewError)) throw error;
          values.push(error.message);
        }
        break;
      }
      case 'stock': {
        const [, amount, state] = stockRow(
          item.unit === 'qty' ? { ...item, unit: '' } : item,
          outletDay(branch)
        );
        values.push(amount === '—' ? state : amount + ' on hand (' + state + ')');
        break;
      }
      case 'level': {
        values.push(
          String(item.track_inventory) !== 'true'
            ? 'Reorder level not applicable'
            : 'Alert level ' + stockAlertLevel(item, branch)
        );
        break;
      }
      case 'tax': {
        const rate = catalogNumber(item.tax);
        values.push(
          Number.isFinite(rate) && rate >= 0 && rate <= 100
            ? 'Tax ' +
                rate +
                '%' +
                (rate && ['exclusive', 'inclusive'].includes(item.tax_type)
                  ? ' ' + item.tax_type
                  : '')
            : 'Check tax in Items'
        );
        break;
      }
      default: {
        const value =
          field.key === 'supplier'
            ? await assignedSupplier(req, item)
            : describeDetail(item, field, branch);
        const prefix = title + ' · ';
        const short = value.startsWith(prefix) ? value.slice(prefix.length) : value;
        values.push(['mrp', 'cost'].includes(field.key) ? short.replace(/\.$/, '') : short);
      }
    }
  }
  return title + '\n' + values.join(' · ');
}

async function productDetail(req, prefs, question, { field, subject, fields = [field] }) {
  const requested = (key) => fields.some((f) => f.key === key);
  const data = { intent: 'help', answer: field.guide };
  if (req.assistAccess.cloud) {
    requireItems(req, prefs);
    if (requested('price') || requested('tax')) requireQuoteRead(req);
    if (requested('supplier') && !allowed(req.user, 'supplier', 'read'))
      throw Object.assign(new Error('Supplier read access is required.'), { statusCode: 403 });
    if (requested('cost') && !dashboard.canSeeFinancials(req.user))
      throw Object.assign(new Error('Financial access is required to view purchase cost.'), {
        statusCode: 403,
      });
    await dashboard.ensureContext(req);
    const { licenseId: license, branchId: branch_id } = req.tenantContext;
    const previous = subject
      ? null
      : await platform.previousAnswer(req, req.body.conversation_id, { requireLastMessage: true });
    const id = require('./ai-assist-product-context').productForRead(req, previous);
    const search = subject
      ? { $or: [{ name: subject }, { itemid: subject }] }
      : /^[a-f0-9]{24}$/i.test(id || '')
        ? { _id: new (require('mongodb').ObjectId)(id) }
        : null;
    const matches = search
      ? await req.db
          .collection('items')
          .find(
            {
              ...(await outletItems(req.tenantContext)),
              ...require('./ask-posnic-catalog').activeCatalog(),
              ...search,
            },
            { projection: { name: 1, variant_value: 1, ...field.projection } }
          )
          .collation({ locale: 'en', strength: 2 })
          .limit(2)
          .toArray()
      : [];
    if (matches.length === 1) {
      const item = matches[0];
      const branch = await req.db.collection('branches').findOne(
        { _id: branch_id, license },
        {
          projection: {
            currency: 1,
            currencyCode: 1,
            currencyDigits: 1,
            notification_range: 1,
            time_zone: 1,
            timezone: 1,
            roundOff: 1,
          },
        }
      );
      if (!branch)
        throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
      data.intent = 'item_availability';
      data.catalogItemName = item.name;
      data.scope = { branch_id: String(branch_id) };
      data.answer =
        fields.length > 1
          ? await describeFields(req, item, branch, fields)
          : field.key === 'supplier'
            ? await assignedSupplier(req, item)
            : describeDetail(item, field, branch);
      data.catalogTargetId = String(item._id);
      data.catalog_branch = String(branch_id);
    } else {
      data.intent = 'clarification';
      data.answer = matches.length
        ? 'More than one product matches. Give the exact SKU for the ' + field.label + '.'
        : subject && fields.length > 1
          ? 'I couldn’t find one matching product in this outlet. Give one exact name or SKU.'
          : 'Which product should I check? Give its name or SKU.';
    }
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    // Don't persist a supplier name that could later become inaccessible.
    ...(requested('supplier') && data.catalogTargetId ? { answer: field.guide } : {}),
    ...(data.catalogTargetId && fields.length > 1
      ? { product_fields: fields.map((f) => f.key) }
      : {}),
    ...(data.catalogTargetId ? { product_field: field.key } : {}),
  });
  const { catalogTargetId, catalog_branch, ...response } = data;
  return { ...response, conversation_id };
}

// Evaluate the displayed variants together. Two requested items can draw on
// one SKU, so price the combined quantity just as the checkout will.
function leastCostReplacement(groups, branch) {
  const money = require('../utils/currency');
  const selected = [],
    used = new Map();
  let best,
    remaining = 5000;
  function visit(index) {
    if (--remaining < 0) return;
    if (index === groups.length) {
      const lines = Array.from(used.values(), ({ line, units }) => ({
        ...line,
        qty: units / 1000,
      }));
      const { header, currency, label } = priceBasket(branch, lines);
      const minor = money.toMinor(header.salesTotalForDoc, currency);
      if (best && best.minor === minor) best.tied = true;
      if (!best || minor < best.minor) {
        const total = [label, money.fromMinor(minor, currency).toFixed(currency.currencyDigits)]
          .filter(Boolean)
          .join(' ');
        best = { minor, total, choices: selected.slice() };
      }
      return;
    }
    for (const option of groups[index]) {
      const prior = used.get(option.id);
      const units = (prior?.units || 0) + Math.round(option.qty * 1000);
      if (units / 1000 > Math.min(option.stock, 100000)) continue;
      used.set(option.id, { line: option.line, units });
      selected.push(option);
      visit(index + 1);
      selected.pop();
      if (prior) used.set(option.id, prior);
      else used.delete(option.id);
      if (remaining < 0) return;
    }
  }
  visit(0);
  // Never describe a partially searched result as cheapest.
  return remaining < 0 ? { incomplete: true } : best;
}

async function listedReplacements(model, branch, row) {
  let original;
  try {
    [original] = await drafts.resolveItems(model, row.qty + ' x @item:' + row.id, 'pos', true);
  } catch (error) {
    if (error instanceof drafts.CatalogReviewError || error.picker || error.unavailableLine)
      return [];
    throw error;
  }
  if (!original || String(original.item._id) !== row.id) return [];
  return stockAlternatives(model, [original], true, outletDay(branch), 0, row.alternatives);
}

async function compareProductPrices(
  req,
  question,
  prefs,
  names,
  alternatives = false,
  choose = false
) {
  const save = async (data, context = {}) => {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    await platform.saveMessage(req, conversation_id, 'assistant', { ...data, ...context });
    return { ...data, conversation_id };
  };
  if (!req.assistAccess.cloud) {
    if (
      req.assistAccess.state !== 'community' ||
      !platform.capabilityAllowed(prefs, 'help', req.user)
    )
      return null;
    return save(
      {
        intent: 'help',
        answer: alternatives
          ? 'Open Inventory → Items and check the available quantities for each variant.\nCompare totals including tax and count shared stock only once.'
          : 'Open Inventory → Items and check both selling prices and tax types.\nCompare the same quantity and unit including tax.',
      },
      { manualStockPairBranch: String(req.tenantContext.branchId) }
    );
  }
  let ids, basket, previousQuote;
  if (!names) {
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    const suggested =
      prior?.intent === 'item_availability' &&
      prior.basket_context?.some((row) => row.alternatives?.length) &&
      !comparisonList(req, prior);
    if (alternatives || suggested || prior?.replacement_comparison) {
      if (
        prior?.scope?.branch_id !== String(req.tenantContext.branchId) ||
        prior.checkout_draft_active
      )
        return null;
      previousQuote = prior.replacement_comparison;
      basket =
        prior.intent === 'item_availability'
          ? prior.basket_context
          : prior.replacement_comparison?.source || prior.replacement_comparison?.rows;
      if (!basket?.some((row) => row.alternatives?.length)) return null;
    } else if (prior?.basket_context?.length !== 1) ids = comparisonList(req, prior)?.ids;
  }
  if (!names && !ids && !basket) {
    const previous = await platform.adjacentAnswers(req, req.body.conversation_id);
    if (!previous.some((p) => ['item_availability', 'price_estimate'].includes(p?.intent)))
      return null;
    ids = previous.map((p) => require('./ai-assist-product-context').productForRead(req, p));
    if (
      ids.length !== 2 ||
      ids.some((id) => !/^[a-f0-9]{24}$/i.test(id)) ||
      String(ids[0]) === String(ids[1])
    )
      return save({
        intent: 'price_estimate_help',
        answer: 'Which two products should I compare? Try “Compare prices of Tea and Coffee”.',
      });
  }
  if (
    !allowed(req.user, 'item', 'read') ||
    !allowed(req.user, 'sales', 'read') ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    throw Object.assign(
      new Error(
        'Item and sales read access and AI Assist insights are required to compare prices.'
      ),
      { statusCode: 403 }
    );
  const model = await dashboard.ensureContext(req);
  const branch = await req.db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currencyDigits: 1,
        currency_digits: 1,
        roundOff: 1,
        time_zone: 1,
      },
    }
  );
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  if (basket) {
    // A price-based choice is read-only. If the quoted selection or
    // amount changed, show the updated options before accepting it.
    const choosePlan = (options, total, answer, rows, display, tied = false) => {
      const chosen = new Map(options.map((option) => [option.original, option.id]));
      const signature = JSON.stringify([
        options.map((o) => [o.original, o.id, o.from, o.to, o.qty]),
        total,
      ]);
      const changed = choose && previousQuote && previousQuote.signature !== signature;
      if (choose && !changed && !tied) {
        const lines = basket
          .map((row) => row.qty + ' x @item:' + (chosen.get(row.id) || row.id))
          .join('\n');
        return { selectedReplacement: { kind: 'availability', lines } };
      }
      return save(
        {
          intent: 'price_estimate',
          scope: { branch_id: String(branch._id) },
          answer: (changed ? 'Options changed. ' : '') + answer,
        },
        { replacement_comparison: { rows, display, source: basket, signature } }
      );
    };
    const groups = basket.filter((row) => row.alternatives?.length);
    const help = (answer) => save({ intent: 'price_estimate_help', answer });
    if (groups.length > 1) {
      const options = [];
      for (const row of groups) {
        const choices = await listedReplacements(model, branch, row);
        if (!choices.length)
          return help(
            'The listed alternatives cannot cover every requested quantity. Check stock again.'
          );
        options.push(choices);
      }
      const plan = leastCostReplacement(options, branch);
      if (!plan)
        return help(
          'There is not enough shared stock for all replacements. Try smaller quantities.'
        );
      if (plan.incomplete)
        return help(
          'There are too many combinations to verify the lowest price. Compare fewer items at a time.'
        );
      const byOriginal = new Map(plan.choices.map((choice) => [choice.original, choice]));
      const rows = basket.map(({ id, qty }) => {
        const choice = byOriginal.get(id);
        return choice
          ? { id, qty, recommended: choice.id, alternatives: [choice.id] }
          : { id, qty };
      });
      const display = plan.choices.map((choice) => [choice.from, choice.to]);
      const answer =
        (plan.tied ? 'Tied lowest total. One option is ' : 'Lowest listed replacement total is ') +
        plan.total +
        ' including tax.\n' +
        plan.choices
          .map((choice) => choice.from + ' → ' + choice.qty + ' × ' + choice.to)
          .join(' · ') +
        '\nSay “use all replacements” to check the basket.';
      return choosePlan(plan.choices, plan.total, answer, rows, display, plan.tied);
    }
    const [row] = groups;
    const choices = await listedReplacements(model, branch, row);
    if (!choices.length)
      return help(
        'The listed replacements are no longer available for that quantity. Check stock again.'
      );
    const money = require('../utils/currency');
    const ranked = choices
      .map((choice) => {
        const { header, currency, label } = priceBasket(branch, [choice.line]);
        const minor = money.toMinor(header.salesTotalForDoc, currency);
        return {
          ...choice,
          minor,
          total: [label, money.fromMinor(minor, currency).toFixed(currency.currencyDigits)]
            .filter(Boolean)
            .join(' '),
        };
      })
      .sort((a, b) => a.minor - b.minor);
    const heading =
      ranked.length === 1
        ? 'Only available option'
        : ranked[0].minor === ranked[1].minor
          ? 'Lowest prices tied. Choose by number'
          : 'Cheapest first';
    const answer =
      heading +
      ' for ' +
      row.qty +
      ' including tax.\n' +
      ranked.map((choice, i) => i + 1 + '. ' + choice.to + ' ' + choice.total).join(' · ');
    const rows = basket.map(({ id, qty }) => ({
      id,
      qty,
      ...(id === row.id && { alternatives: ranked.map((choice) => choice.id) }),
    }));
    return choosePlan(
      [ranked[0]],
      ranked[0].total,
      answer,
      rows,
      ranked.map((choice) => [choice.from, choice.to]),
      ranked[0].minor === ranked[1]?.minor
    );
  }
  let lines;
  try {
    ({ lines } = await drafts.prepare(
      model,
      {
        lines_text: (names || ids.map((id) => '@item:' + id))
          .map((value) => '1 x ' + value)
          .join('\n'),
      },
      true,
      'pos',
      { requireStock: false, branch }
    ));
  } catch (error) {
    if (!(error instanceof drafts.CatalogReviewError) && !error.picker && !error.unavailableLine)
      throw error;
  }
  if (lines?.length !== 2 || (ids && lines.some((l, i) => String(l.item_id) !== String(ids[i]))))
    return save({
      intent: 'price_estimate_help',
      answer: 'I couldn’t verify two distinct products in this outlet. Try their exact SKUs.',
    });
  const money = require('../utils/currency');
  const prices = lines.map((line) => {
    const { header, currency, label } = priceBasket(branch, [line]);
    const minor = money.toMinor(header.salesTotalForDoc, currency);
    const formatted = [label, money.fromMinor(minor, currency).toFixed(currency.currencyDigits)]
      .filter(Boolean)
      .join(' ');
    return {
      id: String(line.item_id),
      minor,
      name: line.item_name,
      formatted,
      unit: line.unit || '',
    };
  });
  if (prices[0].id === prices[1].id)
    return save({
      intent: 'price_estimate_help',
      answer: 'Which two different products should I compare?',
    });
  const [a, b] = prices.sort((x, y) => x.minor - y.minor);
  const summary =
    a.unit !== b.unit
      ? 'Different selling units. Compare pack sizes before choosing.'
      : a.minor === b.minor
        ? 'Both cost the same.'
        : a.name + ' is cheaper.';
  return save(
    {
      intent: 'price_estimate',
      scope: { branch_id: String(branch._id) },
      answer:
        summary +
        '\nIncluding tax · ' +
        prices
          .map((p) => p.name + ' ' + p.formatted + (p.unit ? ' per ' + p.unit : ''))
          .join(' · '),
    },
    { comparison_ids: [a.id, b.id] }
  );
}

async function fromChat(req, question, prefs, selected, previousTurn, comparisonRead) {
  let text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .trim();
  const readPrice = !selected && !req.body.cart_review && !req.body.checkout_draft;
  let selectedReplacement;
  const chooseAlternative =
    readPrice &&
    req.body.conversation_id &&
    /^(?:please )?(?:use|pick|choose|try|take|go with) (?:the )?(?:cheaper|cheapest|least expensive) (?:ones?|options?|alternatives?|replacements?|substitutes?|combination)(?: instead| please)?$/i.test(
      text
    );
  const compareAlternatives =
    chooseAlternative ||
    (readPrice &&
      req.body.conversation_id &&
      /^(?:which (?:one )?is (?:the )?cheapest|which (?:of (?:these|those|the) )?(?:alternatives?|replacements?|substitutes?|options?) (?:is (?:the )?(?:cheapest|cheaper|least expensive)|costs? (?:the )?least|costs? less)|compare (?:the )?(?:prices (?:of|for) )?(?:these |the )?(?:alternatives|replacements|substitutes))$/i.test(
        text
      ));
  const pair =
    readPrice &&
    (/^(?:please )?compare (?:the )?prices (?:of|for) (.+?) (?:and|vs\.?) (.+)$/i.exec(text) ||
      /^which (?:one )?(?:is cheaper|costs less)[,:]? (.+?) or (.+)$/i.exec(text));
  const names =
    pair &&
    pair
      .slice(1)
      .every(
        (value) =>
          /^[\p{L}\p{N}][\p{L}\p{N} .'-]{0,70}$/u.test(value) &&
          !/\b(?:and|or|vs|instead|yesterday|tomorrow)\b/i.test(value)
      ) &&
    pair.slice(1);
  if (
    readPrice &&
    (names ||
      compareAlternatives ||
      (req.body.conversation_id &&
        /^(?:and )?which (?:one )?(?:is |of (?:them|the two) is )?(?:cheaper|less expensive|costs less)$/i.test(
          text
        )))
  ) {
    const compared = await compareProductPrices(
      req,
      question,
      prefs,
      names,
      compareAlternatives,
      chooseAlternative
    );
    if (compared?.selectedReplacement) selectedReplacement = compared.selectedReplacement;
    else if (compared) return compared;
  }
  // A counted cash question already contains both the basket and the tender.
  // Resolve it as a new quote without reusing any earlier quantity or payment.
  const cashQuestion =
    readPrice &&
    /^(?:if )?(?:the )?customer (?:gives|pays|hands over) (.{1,30}?) for ([1-9]\d{0,4} [\p{L}\p{N}][\p{L}\p{N} .'-]{0,80}?),? how much change(?: (?:is due|do i give))?$/iu.exec(
      text
    );
  const quotedCash =
    cashQuestion && changeQuestion('how much change from ' + cashQuestion[1].toLowerCase());
  if (quotedCash) text = 'How much for ' + cashQuestion[2] + ' including tax';
  if (readPrice) text = inclusivePriceRead(text);
  const originalText = text;
  const currentPrice =
    readPrice &&
    /^(?:what(?: is|['’]s) |show )?(?:the )?(?:selling )?price (?:of|for) .+ (?:right )?now$/i.test(
      originalText
    );
  if (
    readPrice &&
    req.assistAccess.cloud &&
    req.body.conversation_id &&
    (productPrice.payableFollowUp(text) ||
      productPrice.contextualTax(text) ||
      productPrice.taxFollowUp(text) ||
      /^(?:(?:what(?:['’]s| is) )?(?:the |its )?(?:final (?:rate|price|total)|(?:price|rate|total) (?:incl\.?|including|with|after(?: adding)?) (?:tax|gst|vat))|how much (?:incl\.?|including|with|after(?: adding)?) (?:tax|gst|vat))(?: please| pls)?$/i.test(
        text
      ))
  ) {
    const estimate = await require('./ai-assist-catalog').pendingCreationQuote(
      req,
      question,
      prefs
    );
    if (estimate) return estimate;
  }
  // A whole watchlist question is not a product named “what’s low”.
  if (
    readPrice &&
    /^(?:what(?:['’]?s| is) low (?:in|on) stock|(?:are we|am i) (?:running )?low on anything)(?: today| right now)?$/i.test(
      text
    )
  )
    return null;
  // Resolve "final rate" against the current quote before treating a word as an item.
  if (readPrice) text = text.replace(/^final rate (?:pls|please)$/i, 'final rate');
  const counterPrice =
    readPrice &&
    !/^final rate$/i.test(text) &&
    (/^what (?:will|would|does) (.+?) cost me$/i.exec(text) ||
      /^(.+?) (?:rate|selling rate|total price)(?: pls| please)?$/i.exec(text));
  const quoted =
    readPrice &&
    ((quotedCash && text) ||
      countedQuote(text) ||
      (counterPrice &&
      validStockName(counterPrice[1]) &&
      !/[,;+]|\b(?:how|what|show|set|give|update|change|buy|sell|pay|add|remove|edit|create|my|the|its|that|this|our|tax|exchange|interest|discount|conversion|growth|profit|margin|currency|gst|vat|return|purchase|buying|sales|daily|price|supplier|stock|and|or|then|today|yesterday)\b/i.test(
        counterPrice[1]
      )
        ? 'How much for ' + counterPrice[1] + ' including tax'
        : null));
  if (quoted) text = quoted;
  const rowRead =
    readPrice &&
    req.assistAccess.cloud &&
    req.body.conversation_id &&
    (comparisonRead || (await listedStockRow(req, prefs, text, previousTurn)));
  const combinedQuote = !rowRead && readPrice && availabilityQuote(text);
  if (combinedQuote)
    text =
      'How much for ' +
      combinedQuote.qty +
      ' ' +
      (combinedQuote.name || 'of them') +
      ' including tax';
  const requestedDetail =
    !rowRead && readPrice && (detailRequest(text) || conversationalDetails(text));
  if (
    requestedDetail &&
    (req.assistAccess.cloud || ['unknown', 'community'].includes(req.assistAccess.state))
  )
    return productDetail(req, prefs, question, requestedDetail);
  const taxQuestion = readPrice && taxPriceQuestion(text);
  if (taxQuestion) text = taxQuestion;
  // Tax normalization can turn “2 pieces how much” into an item lookup for “pieces”.
  // Read the original count and unit before resolving the expanded question.
  let fragment =
    readPrice &&
    req.body.conversation_id &&
    // Let the existing catalogue lookup try a numeric SKU before interpreting
    // it as a quantity. Preserve full unit and tax details for payable questions.
    !(productPrice.possibleCount(originalText) && /\bprice for\b/i.test(originalText)) &&
    ((taxQuestion && shortProductRead(originalText)) || shortProductRead(text));
  const spokenPrice = readPrice && req.body.conversation_id && spokenPriceReference(text);
  // A pending review can quote only the stored price, never the proposed price.
  const reviewPriceQuestion =
    /^(?:what(?:'s|s| is) )?(?:the|its) (?:current )?(?:selling )?price(?: now)?$/i.test(text);
  // A tax follow-up can also refer to a report. Only reuse a current product
  // or verified basket. The quote reader reloads prices and checks access.
  if (
    (!fragment || reviewPriceQuestion) &&
    readPrice &&
    req.assistAccess.cloud &&
    req.body.conversation_id &&
    (reviewPriceQuestion ||
      spokenPrice ||
      productPrice.taxFollowUp(text) ||
      productPrice.contextualTax(text) ||
      productPrice.payableFollowUp(text))
  ) {
    const last =
      previousTurn ||
      (await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      }));
    const products = require('./ai-assist-product-context');
    const basket = products.quotedBasket(req, last);
    const review = require('./ai-assist-item-tax').reviewContext(last);
    if (
      ['catalog_review', 'catalog_status'].includes(review?.intent) &&
      ['price', 'item_tax'].includes(review.catalog_kind)
    )
      fragment = { query: 'How much for it including tax', breakdown: true };
    else if (reviewPriceQuestion && products.productForRead(req, last) && !req.body.cart_review)
      fragment = { query: 'How much for 1 of them including tax', unit: true, qty: 1 };
    else if (!reviewPriceQuestion && (products.productForRead(req, last) || basket))
      fragment = spokenPrice?.qty
        ? {
            query: 'How much for ' + spokenPrice.qty + ' of them including tax',
            qty: spokenPrice.qty,
            keepDiscount: true,
          }
        : last.intent === 'price_estimate'
          ? {
              query: 'How much for them including tax',
              breakdown: true,
              whole: true,
              keepDiscount: true,
              taxFollowUp: productPrice.taxFollowUp(text),
            }
          : { query: 'How much for 1 of them including tax', unit: true, qty: 1 };
  }
  if (
    fragment?.askQuoteQuantity &&
    (req.assistAccess.cloud || ['community', 'unknown'].includes(req.assistAccess.state))
  ) {
    const data = {
      intent: 'price_estimate_help',
      answer: 'What quantity should I price? Enter one positive quantity, for example 3.',
    };
    let context;
    if (req.assistAccess.cloud) {
      requireItems(req, prefs);
      requireQuoteRead(req);
      const last = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      const id = require('./ai-assist-product-context').productForRead(req, last);
      if (/^[a-f0-9]{24}$/i.test(id || '') && !last.quote_basis) {
        context = {
          scope: { branch_id: String(req.tenantContext.branchId) },
          awaiting_quote_quantity: true,
          basket_context: [{ id }],
        };
      } else
        data.answer =
          'Which product and quantity should I price? Include the name or SKU and one positive quantity.';
    } else
      data.answer =
        'In an empty New Sale, enter one positive quantity and check the total with tax.\nRemove the item when you finish checking.';
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    await platform.saveMessage(req, conversation_id, 'assistant', { ...data, ...context });
    return { ...data, conversation_id };
  }
  if (fragment?.query) text = fragment.query;
  const quoteProfit = require('./ai-assist-quote-profit');
  if (quoteProfit.requested(text)) return quoteProfit.answer(req, question, prefs);
  let coverage = readPrice && orderCoverage(text);
  const estimate = combinedQuote?.name
    ? combinedQuote.qty + ' ' + combinedQuote.name
    : readPrice && estimateOnly(text);
  const target = coverage || (readPrice && stockTarget(text));
  if (target) text = 'Check availability for ' + target.qty + ' ' + target.name;
  if (readPrice && hiddenMenuList(text)) return hiddenMenuItems(req, question, prefs);
  const simulation =
    readPrice && (taxComparison.parse(text, true) || (await clarification.request(req, text)));
  let comparison = simulation?.scenario || selected?.comparison;
  // A hypothetical discount after an earnings question revises the estimate.
  // Explicit price requests and named products stay on the normal quote path.
  if (
    readPrice &&
    req.assistAccess.cloud &&
    req.body.conversation_id &&
    comparison?.mode === 'discount' &&
    Number.isFinite(comparison.rate) &&
    simulation.prompt === 'How much for them including tax' &&
    /^(?:please )?what if (?:we|i) (?:give|offer|apply) /i.test(text)
  ) {
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    if (prior?.quote_profit && prior.intent === 'price_estimate')
      return quoteProfit.answer(req, question, prefs, { previous: prior, rate: comparison.rate });
  }
  const count =
    readPrice && !simulation && req.body.conversation_id && productPrice.possibleCount(text);
  // A unit-price reference resets a previous multi-unit quote. Do not let
  // the named-price parser treat the possessive “its” as a catalog item.
  let detail =
    readPrice &&
    !priceReference(text).unit &&
    (simulation?.prompt ||
      (fragment?.unit ||
      fragment?.breakdown ||
      (fragment?.qty && productPrice.productPriceQuestion(originalText))
        ? text
        : productPrice.productPriceQuestion(text)));
  if (detail) text = detail;
  const why =
    readPrice &&
    req.assistAccess.cloud &&
    req.body.conversation_id &&
    /^why is (.{1,120}?) (?:on|in) (?:this|that|the) list$/i.exec(text);
  const check =
    !selected &&
    !req.body.cart_review &&
    (comparisonRead ||
      incomingRead(text) ||
      thresholdRead(text) ||
      stockQuestion(text) ||
      (why && { kind: 'stock', threshold: true, listed: why[1] }));
  const conversation = readPrice && (await stockConversation(req, originalText));
  const subject =
    conversation?.subject || (!selected && !req.body.cart_review && basketSubject(text));
  if (!check && !subject && !selected && !req.body.cart_review) {
    // A duplicate question can refer to a proposal or the last manual search.
    if (
      readPrice &&
      req.body.conversation_id &&
      /^(?:is (?:there|it|this|that) a duplicate|(?:any|check for) duplicates?|is there one already|already (?:added|listed|saved) ah)$/i.test(
        text
      )
    ) {
      const last = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      if (req.assistAccess.state === 'community') {
        if (manualSearchName(req, last)) return catalogPresence(req, 'it', prefs, question);
      } else if (
        req.assistAccess.cloud &&
        (await require('./ai-assist-catalog').pendingCreationName(req, last, prefs))
      )
        return catalogPresence(req, 'it', prefs, question);
    }
    const inquiry = productQuestion(text, question);
    // Keep an unsaved product's proposed price through a named stock check.
    if (
      inquiry &&
      !inquiry.catalog &&
      readPrice &&
      req.assistAccess.cloud &&
      req.body.conversation_id &&
      !countedItem(inquiry.name) &&
      / already available$/i.test(text)
    ) {
      const last = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      const pending = await require('./ai-assist-catalog').pendingCreationName(req, last, prefs);
      if (pending?.name?.toLowerCase() === inquiry.name.toLowerCase())
        return catalogPresence(req, inquiry.name, prefs, question);
    }
    if (inquiry && (inquiry.catalog || !req.assistAccess.cloud)) {
      const presence = await catalogPresence(req, inquiry.name, prefs, question, inquiry.counted);
      if (presence) return presence;
      coverage = orderCoverage('do we have ' + inquiry.name);
      if (coverage) inquiry.query = 'Check availability for ' + coverage.qty + ' ' + coverage.name;
    }
    if (inquiry) text = inquiry.query;
  }
  const availability =
    /^(?:do (?:we|you) have (?:enough (?:stock )?(?:for )?)?|(?:check|show) (?:stock )?availability (?:of|for) )(.+)$/i.exec(
      text
    ) || /^(?:are|is) (.+?) (?:available|in stock)$/i.exec(text);
  const alternatives =
    /^(?:(?:please )?(?:show|find|recommend|suggest) (?:an? |some )?)?(?:in-stock )?(?:substitutes?|alternatives?) (?:to|for) (.+)$/i.exec(
      text
    );
  const explicitBasket =
    /^(?:check|show) (?:stock )?availability (?:of|for) \d+(?:\.\d+)?\s+/i.test(text);
  if (!req.assistAccess.cloud) {
    // Let the controller keep the branch context for a follow-up like "just two".
    if (req.assistAccess.state === 'community' && communityCashRequest(question)) return;
    const wording = checkoutWording(text);
    const manualCash = readPrice && cashCount(text.toLowerCase().replace(/\s+/g, ' '));
    if (
      readPrice &&
      ['community', 'unknown'].includes(req.assistAccess.state) &&
      (manualCash || checkoutPrompt(wording) || checkoutSale(wording) || paymentQuestion(wording))
    ) {
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      const data = {
        intent: 'help',
        conversation_id,
        answer: paymentQuestion(wording)
          ? 'In New Sale, open Pay to see which methods are available at this outlet.'
          : manualCash
            ? 'In New Sale, select the item and set quantity to ' +
              manualCash.qty +
              '.\nCheck the total. Choose Pay → Cash after receiving payment.'
            : 'In New Sale, check the items, quantities and total. Select Pay.\nChoose the payment method and confirm after receiving payment. Nothing was charged here.',
      };
      await platform.saveMessage(req, conversation_id, 'assistant', data);
      return data;
    }
    // Unverified access permits manual guidance only. Never resolve a product or quote here.
    const guide =
      readPrice &&
      !simulation &&
      (fragment?.savedPrice ||
      currentPrice ||
      (reviewPriceQuestion && /\b(?:current|now)\b/i.test(question))
        ? 'Open Inventory → Items and search by name or SKU.\nCheck the selling price and tax. Nothing was changed here.'
        : fragment?.qty
          ? await manualQuantityGuide(fragment.qty, fragment.requestedUnits, req, originalText)
          : (await require('./ai-assist-item-tax').manualCorrection(req, originalText)) ||
            (await manualPriceFollowUp(req, text, fragment?.tender, spokenPrice)));
    const manualPrice =
      guide ||
      quoted ||
      (readPrice && productPrice.payableFollowUp(text)) ||
      (readPrice && comparison?.mode === 'discount') ||
      (readPrice &&
        !simulation &&
        (detail ||
          productPrice.possibleCount(text) ||
          isCounterBasket(basket(text)) ||
          (priceSubject(text) !== text && basket(text))));
    if (
      selected ||
      req.body.cart_review ||
      (req.assistAccess.state !== 'community' &&
        !(
          (manualPrice || coverage || estimate || fragment || onHandItem(text)) &&
          req.assistAccess.state === 'unknown'
        ))
    )
      return null;
    const { price, unit, includesTax } = priceReference(text);
    const stock =
      explicitBasket ||
      target ||
      check ||
      remainingStock(text) ||
      onHandItem(text) ||
      subject === 'availability' ||
      subject === 'alternatives' ||
      alternatives;
    if (
      !estimate &&
      !manualPrice &&
      !stock &&
      !unit &&
      subject !== 'price' &&
      !(price && includesTax)
    )
      return null;
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = {
      intent: 'help',
      ...manualCatalogGuide(stock),
      conversation_id,
    };
    if (estimate) {
      data.answer =
        'Open Items and check each selling price and tax.\nMultiply by the requested quantities and add the line totals. No bill was started.';
    } else if (explicitBasket && !target) {
      data.answer =
        'Open Inventory → Items for this branch.\nSearch for each product and compare its quantity on hand with the amount requested.';
    } else if (coverage) {
      data.answer =
        'Open Items and check the quantity available at this branch.\nCompare it with the requested ' +
        coverage.qty +
        (coverage.unit ? ' ' + coverage.unit : '') +
        ' before accepting the order.';
    } else if (target) {
      data.answer =
        'Open Inventory → Items and check the quantity on hand.\nSubtract it from ' +
        target.qty +
        ' to see how many more you need.';
    } else if (subject === 'alternatives' || alternatives) {
      data.answer =
        'Open Inventory → Items and look for another variant.\nCheck its pack size, price and available quantity at this outlet.';
    } else if (comparison?.mode === 'gross') {
      data.answer =
        'For a tax-inclusive amount, divide the total by 1 plus the tax rate as a decimal.\nSubtract that result from the total to get the tax.';
    } else if (comparison?.mode === 'percent' || comparison?.mode === 'discount') {
      data.answer =
        require('./ai-assist-cash-sales').discountGuide(question) ||
        'In New Sale, a bill discount reduces the total after item tax.\nRemove items after checking prices.';
    } else if (check?.manualPair || check?.names) {
      data.answer = check.incoming
        ? 'Open Purchase Orders and check ordered and partially received orders.\nFor each item, subtract the quantity received from the quantity ordered.'
        : check.replenish
          ? 'Check each item’s alert level in Low Stock.\nTo clear the alert, order enough to go above that level after counting stock on hand and incoming orders.'
          : check.gap
            ? 'Open Low Stock for this branch.\nFor each item, subtract stock on hand from its alert level to find the shortfall.'
            : 'Open Low Stock for this branch and check both items.\nItems at or below their alert level appear here.';
    } else if (check?.threshold) {
      const gap = check.gap;
      const guide = {
        answer: gap
          ? 'Open Low Stock for this branch and find the item.\nSubtract the quantity on hand from the alert level to see the shortfall.'
          : 'Open Low Stock for this branch and search for the item.\nCompare the quantity on hand with its alert level.',
      };
      data.answer = check.incoming
        ? 'Open Purchase Orders and check ordered and partially received orders.\nSubtract the quantity received from the quantity ordered for this item.'
        : guide.answer;
    } else if (check?.quantity && validQuantity(check.quantity)) {
      data.answer =
        'Open Inventory → Items and search by name or SKU.\nCompare the branch quantity with the ' +
        check.quantity +
        ' requested.';
    }
    if (quotedCash?.clarify || quotedCash?.electronic) data.answer = manualTenderGuide(quotedCash);
    else if (quotedCash) {
      data.answer =
        'In an empty New Sale, enter ' +
        cashQuestion[2] +
        ' and check the total with tax.\nSubtract the total from ' +
        cashQuestion[1] +
        ' for change. A negative result means more is due.';
    } else if (
      detail &&
      /^(?:what (?:tax|gst|vat)(?: rate)? is (?:set )?(?:on|for)|is (?:tax|gst|vat) included in) /i.test(
        originalText
      )
    ) {
      data.answer =
        'Open Inventory → Items and select the product.\nCheck the tax rate and tax type. Inclusive means tax is already in the price. Exclusive means it is added.';
    } else if (check?.names && /^compare /i.test(originalText)) {
      data.answer =
        'Open Inventory → Items for this branch.\nSearch for each product and compare their quantities on hand.';
    } else if (check?.reach && check?.threshold) {
      data.answer =
        'Open Low Stock for this branch.\nSubtract the quantity on hand from the alert level. A result of zero or less means there is no shortfall.';
    } else if (guide) data.answer = guide.clarify || guide.answer || guide;
    if (combinedQuote)
      data.answer =
        'Check the item quantity in Inventory → Items.\nIn New Sale, enter ' +
        combinedQuote.qty +
        ' to check the total with tax before payment.';
    const manualPriceGuide = Boolean(
      manualPrice && !guide?.clarify && !stock && !estimate && !coverage && !simulation
    );
    await platform.saveMessage(
      req,
      conversation_id,
      'assistant',
      check?.manualPair || check?.names
        ? { ...data, manualStockPairBranch: String(req.tenantContext.branchId) }
        : manualPriceGuide
          ? {
              ...data,
              manualPriceGuide,
              manualQuantity:
                guide?.manualQuantity ?? (guide ? undefined : manualQuoteQuantity(originalText)),
              manualPriceBranch: String(req.tenantContext.branchId),
              ...(itemTaxQuestion(originalText)
                ? { manualTaxBranch: String(req.tenantContext.branchId) }
                : {}),
            }
          : data
    );
    return data;
  }
  const local =
    !selected &&
    !req.body.cart_review &&
    ((availability &&
      inventoryLanguage.requestedLine(countedItem(availability[1].toLowerCase()))) ||
      inventoryLanguage.parse(text));
  const follow =
    selected || combinedQuote?.name
      ? null
      : selectedReplacement ||
        rowRead ||
        simulation?.resume ||
        (check
          ? check.names
            ? { ...check, lines: check.names.map((name) => '1 x ' + name).join('\n') }
            : check.name
              ? { ...check, lines: '1 x ' + check.name }
              : await stockReference(req, prefs, check)
          : (await followUp(req, text, subject, local, fragment, conversation)) ||
            (await switchProduct(req, prefs, text)));
  if (fragment?.tender && !follow?.refreshed)
    return {
      intent: 'price_estimate_help',
      answer: 'Check the price of the items first, then ask for the change.',
      conversation_id: req.body.conversation_id,
    };
  comparison ||= follow?.comparison;
  if (follow?.stockChoice) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = { intent: 'price_estimate_help', answer: follow.clarify, conversation_id };
    await platform.saveMessage(req, conversation_id, 'assistant', {
      ...data,
      basket_context: { stockChoice: follow.stockChoice },
    });
    return data;
  }
  if (local?.position !== undefined && (!follow || follow.clarify)) {
    requireItems(req, prefs);
    const messages = inventoryLanguage.labels(req, prefs, local.language);
    const answer =
      (follow?.invalidQuantity ? messages?.invalidQuantity : messages?.identify) ||
      follow?.clarify ||
      'Which product should I check? Give the item name or code.';
    return { intent: 'price_estimate_help', answer, conversation_id: req.body.conversation_id };
  }
  if (subject && !follow) {
    requireItems(req, prefs);
    if (subject === 'price' && !allowed(req.user, 'sales', 'read'))
      throw Object.assign(
        new Error('Your role needs sales read access to check checkout prices.'),
        { statusCode: 403 }
      );
    const purpose = {
      alternatives: 'find in-stock replacements for',
      availability: 'check availability for',
      price: 'price including tax',
    }[subject];
    const response = {
      intent: 'price_estimate_help',
      answer:
        'Which product should I ' +
        purpose +
        '? Search by name or SKU to check one unit, or type the quantities and product names.',
    };
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    await platform.saveMessage(req, conversation_id, 'assistant', response);
    return {
      ...response,
      conversation_id,
      basket_picker: {
        enquiry: subject,
        quantity: 1,
        query: '',
        line: 0,
        lines: [''],
        choices: [],
      },
    };
  }
  const onHand = follow
    ? follow.kind === 'stock'
    : selected
      ? selected.enquiry === 'stock'
      : local?.name || onHandItem(text);
  const stockQuery = follow
    ? follow.kind !== 'price'
    : selected
      ? selected.enquiry !== 'price'
      : Boolean(onHand || availability || alternatives);
  const wantsAlternatives = selected
    ? selected.enquiry === 'alternatives'
    : subject === 'alternatives' || Boolean(alternatives);
  const query = follow
    ? follow.lines
    : selected
      ? selected.items
      : onHand ||
        (availability || alternatives)?.[1].replace(/\s+in stock$/i, '') ||
        estimate ||
        basket(detail || taxQuestion || quoted || question);
  if (!query && !follow && !combinedQuote) return null;
  if (
    !selected &&
    availability &&
    !explicitBasket &&
    /\b(?:employees?|branches|payments?|transactions?|sales?|invoices?|expir(?:ed|ing)|low stock|overdue)\b/i.test(
      query
    )
  )
    return null;
  if (
    !allowed(req.user, 'item', 'read') ||
    (!stockQuery && !allowed(req.user, 'sales', 'read')) ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    throw Object.assign(
      new Error(
        stockQuery
          ? 'Your role needs item read access and AI Assist insights to check stock.'
          : 'Your role needs item and sales read access and AI Assist insights to check checkout prices.'
      ),
      { statusCode: 403 }
    );
  if (combinedQuote && !combinedQuote.name && !follow) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const result = {
      intent: 'price_estimate_help',
      answer: 'Which item should I check? Enter the product name or SKU with the quantity.',
      conversation_id,
    };
    await platform.saveMessage(req, conversation_id, 'assistant', result);
    return result;
  }
  if (follow?.cashItem || follow?.stockItem || follow?.quoteItem) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = { intent: 'price_estimate_help', answer: follow.clarify, conversation_id };
    await platform.saveMessage(req, conversation_id, 'assistant', {
      ...data,
      ...(follow.stockItem
        ? { awaiting_stock_quantity: true }
        : follow.quoteItem
          ? { awaiting_quote_quantity: true }
          : { awaiting_cash_quantity: true }),
      scope: { branch_id: String(req.tenantContext.branchId) },
      basket_context: [{ id: follow.stockItem || follow.cashItem || follow.quoteItem }],
    });
    return data;
  }
  const standalone =
    comparison?.mode === 'gross' &&
    (comparison.rate !== undefined || follow?.clarify || follow?.chooseQuantity);
  if (follow?.askMethod) {
    const answer = follow.inquiry ? await paymentAvailability(req, follow.inquiry) : follow.clarify;
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = { intent: 'price_estimate_help', answer, conversation_id };
    const { scope, basket_context, quote_basis } = follow.askMethod;
    await platform.saveMessage(req, conversation_id, 'assistant', {
      ...data,
      ...(follow.inquiry ? { scope } : { awaiting_quote_method: true }),
      quoted_price: {
        intent: 'price_estimate',
        scope,
        basket_context,
        ...(quote_basis ? { quote_basis } : {}),
      },
    });
    return data;
  }
  if (follow?.clarify && !standalone)
    return {
      intent: 'price_estimate_help',
      answer: follow.clarify,
      conversation_id: req.body.conversation_id,
    };
  const model = await dashboard.ensureContext(req);
  const branch = await req.db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        branch_name: 1,
        notification_range: 1,
        time_zone: 1,
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currencyDigits: 1,
        currency_digits: 1,
        roundOff: 1,
      },
    }
  );
  if (!branch) throw Object.assign(new Error('Choose an available outlet.'), { statusCode: 403 });
  if (standalone) {
    const { awaitRate, ...result } = clarification.split(branch, comparison);
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const data = {
      ...result,
      scope: { outlet: branch.branch_name, branch_id: String(branch._id) },
      conversation_id,
    };
    await platform.saveMessage(
      req,
      conversation_id,
      'assistant',
      awaitRate
        ? { ...data, basket_context: { branch: String(branch._id), gross: comparison } }
        : data
    );
    return data;
  }
  const lines = selected?.resolved
    ? selected.items
    : follow
      ? follow.lines
      : onHand && !/,|\sand\s/i.test(query)
        ? '1 x ' + onHand
        : await chatLines(req, query, {
            forSale: true,
            deferChoices: true,
            channel: 'pos',
            quoteOnly: Boolean(quoted),
            shortPlurals: Boolean(target || estimate),
          });
  const stockLanguage = local?.language || selected?.stockLanguage;
  const labels = onHand && inventoryLanguage.labels(req, prefs, stockLanguage);
  const threshold = follow?.threshold || selected?.threshold;
  const incoming = follow?.incoming || selected?.incoming;
  let response, context, basket_picker, replacements, basis;
  try {
    if (follow?.kind === 'sale')
      return await require('./ai-assist-cash-sales').reviewSelection(
        req,
        question,
        lines,
        follow.discountQuote,
        follow.method,
        follow.pieces
      );
    if (follow?.chooseQuantity) {
      // Rehydrate names and codes only after checking the current operator.
      // Never guess which previous item a singular reference denotes.
      const items = await drafts.resolveItems(model, lines, 'pos', true);
      const quantity = follow.chooseQuantity;
      basket_picker = {
        enquiry: follow.kind,
        quantity,
        query: '',
        line: 0,
        lines: [''],
        choices: items.map(({ item }) => publicChoice(drafts.choice(item, 'pos'))),
      };
      response = {
        intent: 'price_estimate_help',
        answer:
          follow.kind === 'availability'
            ? 'Which item should I check for ' + quantity + ' in stock?'
            : 'Which item should I price for a quantity of ' + quantity + '?',
      };
    } else if (onHand) {
      // "Chicken Stock" may itself be the full product name. Only retry the
      // shorter name when the outlet has no match for the complete phrase.
      const suffix =
        !selected &&
        !follow &&
        typeof lines === 'string' &&
        ((/ (?:item|product) (?:available|in stock)$/i.test(originalText) &&
          /^1 x (.+) (?:item|product)$/i.exec(lines)) ||
          (/^(?:please |(?:can|could) you )*how much (?!stock (?:of|for|is|do) ).+ stock (?:do|is)\b/i.test(
            text
          ) &&
            /^1 x (.+) stock$/i.exec(lines)));
      let snapshotItems;
      try {
        // An exact name such as "Salt and Pepper" takes priority over splitting the request.
        const compound =
          follow?.compoundName &&
          (await req.db
            .collection('items')
            .findOne(
              { ...(await outletItems(req.tenantContext)), name: follow.compoundName },
              { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } }
            ));
        snapshotItems = await drafts.resolveItems(
          model,
          compound ? '1 x ' + follow.compoundName : lines,
          'pos',
          !suffix
        );
      } catch (error) {
        if (!suffix || !Array.isArray(error.itemChoices)) throw error;
        // Ambiguous full names must still open the normal item picker.
        const retry = error.itemChoices.length ? lines : '1 x ' + suffix[1];
        snapshotItems = await drafts.resolveItems(model, retry, 'pos', true);
      }
      const requestedUnit =
        !follow &&
        !selected &&
        /^(?:please |can you |could you )*how many (bottles|boxes|cases|cans|packs|packets|cartons|bags|pieces) of /i.exec(
          text
        )?.[1];
      if (requestedUnit && snapshotItems.length === 1) {
        const saved = String(snapshotItems[0].item.unit || '')
          .trim()
          .toLowerCase();
        const aliases = drafts.sellingUnit(requestedUnit) || ['case', 'cases'];
        if (saved && !aliases.includes(saved)) return packageHelp(req, question);
      }
      context = snapshotItems.map(({ item }) => ({ id: String(item._id) }));
      const { snapshot, alert } = stockSnapshot(snapshotItems, branch);
      if (threshold && snapshotItems.length > 1) {
        const rows = snapshot.presentation.rows;
        rows.forEach((row, i) => {
          if (stockAlert(snapshotItems[i].item, branch, row[2])) row[2] = 'Low stock';
        });
        if (follow?.names || follow?.stockList?.comparison) {
          context[0].stockList = {
            ids: context.map((row) => row.id),
            branch: String(branch._id),
            comparison: true,
          };
        }
        snapshot.answer = snapshot.summary = rows
          .map(([name, qty, status]) =>
            [name, qty !== '—' && qty + ' on hand', status].filter(Boolean).join(' · ')
          )
          .join('\n');
      }
      if (
        threshold &&
        snapshotItems.length === 2 &&
        (follow?.replenish ||
          follow?.gap ||
          follow?.reach ||
          follow?.incoming ||
          follow?.compareLevel)
      ) {
        const answers = [];
        for (const line of snapshotItems) {
          const single = stockSnapshot([line], branch).snapshot;
          const detail = follow.incoming
            ? await onOrder(line.item, req, prefs, model)
            : await stockLevel(line.item, branch, single, follow, req, prefs, model);
          if (detail.incoming_checked) snapshot.incoming_checked = true;
          answers.push(detail.answer.replace(/\n/g, ' '));
        }
        snapshot.answer = snapshot.summary = answers.join('\n');
      }
      const report =
        incoming && snapshotItems.length === 1
          ? await onOrder(snapshotItems[0].item, req, prefs, model)
          : threshold && snapshotItems.length === 1
            ? await stockLevel(snapshotItems[0].item, branch, snapshot, follow, req, prefs, model)
            : snapshot;
      response = {
        ...(report.incoming_checked
          ? report
          : inventoryLanguage.localize(report, req, prefs, stockLanguage, alert)),
        scope: { outlet: branch.branch_name, branch_id: String(branch._id) },
      };
    } else if (stockQuery) {
      const items = await drafts.resolveItems(model, lines, 'pos', true);
      if (coverage?.unit) {
        const aliases = drafts.sellingUnit(coverage.unit) || ['case', 'cases'];
        const saved = String(items[0]?.item.unit || '')
          .trim()
          .toLowerCase();
        if (items.length !== 1 || !aliases.includes(saved)) return packageHelp(req, question);
      }
      context = items.map(({ item, qty }) => ({ id: String(item._id), qty }));
      const today = outletDay(branch);
      const rows = items.map((line) => availabilityRow(line, today));
      const usable = rows.filter((row) => !['Expired', 'Check expiry date'].includes(row[3]));
      const held = rows.length - usable.length;
      const unknown = usable.filter((row) => row[2] === '—').length;
      const short = usable.filter((row) => row[2] !== '—' && row[2] < row[1]).length;
      const answer =
        rows.length === 1
          ? follow?.quantity && rows[0][2] !== '—'
            ? rows[0][0] +
              ' · ' +
              rows[0][2] +
              ' on hand · ' +
              rows[0][1] +
              ' requested · ' +
              rows[0][3] +
              '.'
            : rows[0][0] + ' · ' + rows[0][3] + '.'
          : short || unknown || held
            ? [
                held &&
                  (held === 1
                    ? '1 item needs an expiry check.'
                    : held + ' items need expiry checks.'),
                short &&
                  (short === 1
                    ? '1 item is short.'
                    : short + ' of ' + rows.length + ' items are short.'),
                unknown &&
                  (unknown === 1
                    ? '1 item needs a stock check.'
                    : unknown + ' need a stock check.'),
              ]
                .filter(Boolean)
                .join(' ')
            : 'The requested quantities are in stock.';
      response = {
        intent: 'item_availability',
        answer,
        summary: answer,
        scope: { outlet: branch.branch_name, branch_id: String(branch._id) },
        presentation: {
          version: 1,
          title: 'Stock availability',
          layout: 'basketCheck',
          columns: ['Item', 'Requested', 'On hand', 'Availability'],
          rows,
        },
      };
      if (rows.length === 1 && (target || (short && !follow?.quantity))) {
        const [label, needed, available, status] = rows[0];
        response.answer = response.summary =
          label +
          ' · ' +
          status +
          (typeof available === 'number'
            ? '\n' + available + ' on hand. Target ' + needed + '.'
            : '');
      }
      if (coverage?.cashInquiry && rows.length === 1 && rows[0][3] === 'Available') {
        const [label, needed, available] = rows[0];
        response.answer = response.summary =
          label +
          ' · ' +
          available +
          ' on hand, enough for ' +
          needed +
          '.\nCheck Cash under Pay in New Sale. No sale was made.';
      }
      if (local?.quantity !== undefined && items.length === 1)
        inventoryLanguage.quantityReport(response, items[0].item, req, prefs, stockLanguage);
      const options = await stockAlternatives(
        model,
        items,
        wantsAlternatives && !follow?.shortagesOnly,
        today,
        unknown ? 0 : held + short
      );
      if (options.length) {
        for (const row of context) {
          const alternatives = options
            .filter((option) => option.original === row.id)
            .map((option) => option.id);
          if (alternatives.length) row.alternatives = alternatives;
          const planned = options.find((o) => o.original === row.id && o.recommended);
          if (planned) row.recommended = planned.id;
        }
        if (wantsAlternatives) {
          const first = options[0];
          const price = require('../utils/currency').format(first.price, branch);
          response.answer = response.summary =
            'Try ' +
            first.to +
            ' for ' +
            first.from +
            '.\n' +
            first.qty +
            ' × ' +
            price +
            ' at catalog price.';
        }
        replacements = {
          basket: context.map(({ id, qty }) => ({ id, qty })),
          options: options.map(({ original, id, from, to, qty, recommended }) => ({
            original,
            id,
            from,
            to,
            qty,
            recommended,
          })),
        };
        response.presentations = [
          response.presentation,
          {
            version: 1,
            title: 'In-stock alternatives',
            layout: 'basketCheck',
            columns: ['Requested item', 'Alternative', 'On hand', 'Unit price'],
            rows: options.map(({ from, to, stock, price }) => [
              from,
              to,
              stock,
              require('../utils/currency').format(price, branch),
            ]),
            note: 'Catalog prices exclude any checkout adjustments. Each option covers one requested line at the original count. Pack sizes may differ. To change the count, say “Use 4 of alternative 1”. Stock is shared across lines and is not reserved.',
          },
        ];
      } else if (wantsAlternatives && (!follow?.shortagesOnly || short || held)) {
        response.answer = response.summary = 'No eligible variant found for this quantity.';
      }
    } else {
      let availabilityRows;
      const quoteLines = (lines_text, measured) =>
        drafts.prepare(model, { lines_text }, true, 'pos', {
          requireStock: false,
          onResolved(items) {
            if (
              measured &&
              (items.length !== 1 ||
                items[0].item.name.toLowerCase() !== measured.name.toLowerCase())
            )
              throw new Error('Which exact item should I price?');
            checkQuoteUnit(
              items,
              measured?.units || fragment?.requestedUnits || follow?.requestedUnits
            );
            if (combinedQuote) {
              const today = outletDay(branch);
              availabilityRows = items.map((line) => availabilityRow(line, today));
            }
          },
        });
      let draft;
      try {
        draft = await quoteLines(lines);
      } catch (error) {
        const measured =
          !follow &&
          !selected &&
          !comparison &&
          !combinedQuote &&
          error.picker &&
          namedMeasure(originalText);
        // Try the full catalog name first, including a literal final "Now".
        const current =
          !follow &&
          !selected &&
          !comparison &&
          !combinedQuote &&
          error.picker &&
          !error.picker.choices.length &&
          currentPrice &&
          /^1 x (.+?) (?:right )?now$/i.exec(lines);
        if (current) {
          draft = await quoteLines('1 x ' + current[1]);
          detail = true;
        } else if (measured) {
          try {
            draft = await quoteLines(measured.qty + ' x ' + measured.name, measured);
          } catch (retry) {
            if (retry instanceof QuoteUnitMismatch) throw retry;
            throw error;
          }
        } else {
          if (!count || follow || error.picker?.query !== count || error.picker.choices.length)
            throw error;
          const last = await platform.previousAnswer(req, req.body.conversation_id, {
            requireLastMessage: true,
          });
          const id = require('./ai-assist-product-context').productForRead(req, last);
          if (!/^[a-f0-9]{24}$/i.test(id)) throw error;
          draft = await quoteLines(count + ' x @item:' + id);
          detail = true;
        }
      }
      context = draft.lines.map(({ item_id, qty }) => ({ id: item_id, qty }));
      if (follow?.comparedRate && !comparison) context[0].comparedRate = follow.comparedRate;
      const quote = priceBasket(branch, draft.lines);
      const { currency, header, tax, rows } = quote;
      if (!comparison)
        basis =
          draft.lines.length === 1
            ? quoteBasis(branch, draft.lines[0], currency)
            : { lines: basketBasis(branch, draft.lines, currency), rate: 0 };
      const label = currency.currencyCode || branch.currency || '';
      const money = require('../utils/currency');
      const format = (value) =>
        [
          label,
          money
            .fromMinor(money.toMinor(value, currency), currency)
            .toFixed(currency.currencyDigits),
        ]
          .filter(Boolean)
          .join(' ');
      const total = format(header.salesTotalForDoc);
      if (comparison) {
        response = taxComparison.report(branch, draft.lines, comparison, format, quote);
        if (
          response.intent === 'price_estimate' &&
          context.length > 1 &&
          comparison.mode === 'discount'
        )
          basis = { lines: basketBasis(branch, draft.lines, currency), rate: comparison.rate };
        if (
          response.intent === 'price_estimate' &&
          context.length === 1 &&
          ['discount', 'rate', 'inclusive', 'gross'].includes(comparison.mode)
        ) {
          const line = draft.lines[0];
          context[0].quote = {
            mode: comparison.mode,
            ...(comparison.rate != null ? { rate: comparison.rate } : {}),
            ...(comparison.mode === 'discount'
              ? { basis: quoteBasis(branch, line, currency) }
              : {}),
          };
        }
        if (comparison.mode === 'percent' && response.suggestions) {
          context = {
            branch: String(branch._id),
            percentage: { ...context[0], rate: comparison.rate },
          };
          if (!prefs.store_conversations) delete response.suggestions;
        }
        response.scope = { outlet: branch.branch_name, branch_id: String(branch._id) };
      } else {
        const explainUnit =
          (detail ||
            (quoted && counterPrice && /\brate(?: pls| please)?$/i.test(originalText)) ||
            selected?.taxDetail ||
            follow?.catalogReview ||
            follow?.switched ||
            follow?.refreshed ||
            conversation?.subject === 'price') &&
          draft.lines.length === 1;
        let answer = explainUnit
          ? productPrice.explain(draft.lines[0], format, tax, total) +
            (follow?.catalogReview?.pending
              ? '\nThe ' +
                (follow.catalogReview.kind === 'price' ? 'price' : 'tax') +
                ' change is awaiting confirmation.'
              : '')
          : 'The total including tax is ' + total + '.';
        if (availabilityRows?.length === 1) {
          const [name, qty, stock, status] = availabilityRows[0];
          answer =
            name +
            ' · ' +
            (stock === '—' ? '' : stock + ' on hand · ') +
            qty +
            ' requested · ' +
            status +
            '.\nEstimated total including tax ' +
            total +
            '.';
        }
        response = {
          intent: 'price_estimate',
          answer,
          summary: answer,
          scope: { outlet: branch.branch_name, branch_id: String(branch._id) },
          presentation: {
            version: 1,
            title: 'Price estimate',
            layout: 'basketCheck',
            // Keep the structured rows for API clients even when the chat
            // already states the item's price, tax and total in full.
            ...(explainUnit &&
            draft.lines[0].qty === 1 &&
            !availabilityRows?.length &&
            !header.roundOffForDoc &&
            !comparison &&
            !fragment?.tender &&
            !follow?.catalogReview?.pending
              ? { summaryComplete: true }
              : {}),
            columns: ['Item', 'Qty', 'Tax', 'Line total'],
            rows: rows.map((row) => [row.name, row.quantity, format(row.tax), format(row.total)]),
            stats: [
              ['Tax amount', format(tax)],
              ['Estimated total', total],
            ],
            ...(header.roundOffForDoc
              ? { note: 'Outlet rounding adjustment ' + format(header.roundOffForDoc) + '.' }
              : {}),
          },
        };
      }
      if (fragment?.taxFollowUp && response.intent === 'price_estimate') {
        if (comparison?.mode === 'discount')
          response.answer = response.summary =
            response.answer + '\nTax before the bill discount is ' + format(tax) + '.';
        else if (!comparison && draft.lines.length > 1)
          response.answer = response.summary = 'Tax ' + format(tax) + ' · Total ' + total + '.';
      }
      const cashTender = quotedCash || fragment?.tender;
      if (cashTender && response.intent === 'price_estimate') {
        const payable =
          comparison?.mode === 'discount'
            ? priceBasket(branch, draft.lines, comparison.rate).header.salesTotalForDoc
            : header.salesTotalForDoc;
        response.answer = response.summary = await changeEstimate(
          req,
          cashTender,
          payable,
          currency,
          format
        );
      }
    }
  } catch (error) {
    context = undefined;
    if (error instanceof QuoteUnitMismatch) {
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      const data = { intent: 'price_estimate_help', answer: error.message, conversation_id };
      await platform.saveMessage(req, conversation_id, 'assistant', {
        ...data,
        scope: { branch_id: String(branch._id) },
        awaiting_quote_quantity: true,
        basket_context: [{ id: error.itemId }],
      });
      return data;
    }
    if ((follow || selected?.resolved) && error.unavailableLine)
      return {
        intent: 'price_estimate_help',
        answer:
          labels?.unavailable ||
          'A previously selected item is unavailable at this outlet. Choose an active product before continuing.',
        conversation_id: req.body.conversation_id,
      };
    if (follow?.kind === 'sale') throw error;
    if (
      !error.picker &&
      !/today.s price|catalog discount|catalog price|unique item|sellable item|item lines|quantity/i.test(
        error.message
      )
    )
      throw error;
    const picker = error.picker;
    if (coverage?.unit && picker) return packageHelp(req, question);
    // A missing stock lookup is still an availability question. Keep the
    // pending product review so the next reply can continue it.
    if (
      !selected &&
      typeof onHand === 'string' &&
      / irukk?a$/i.test(text) &&
      picker &&
      !picker.choices.length
    )
      return catalogPresence(req, onHand, prefs, question);
    if (
      !selected &&
      availability &&
      /^do (?:we|you) have /i.test(text) &&
      picker &&
      !picker.choices.length
    ) {
      const missing = productQuestion(text, question, true);
      if (
        missing?.catalog &&
        !countedItem(missing.name) &&
        !/\b(?:any|enough|pending|unpaid|open|due|left|low|new|old|missing|more|other|no)\b/i.test(
          missing.name
        )
      )
        return catalogPresence(req, missing.name, prefs, question);
      return null;
    }
    response = { intent: 'price_estimate_help', answer: error.message };
    if (picker) {
      const enquiry = onHand
        ? 'stock'
        : wantsAlternatives
          ? 'alternatives'
          : stockQuery
            ? 'availability'
            : 'price';
      basket_picker = {
        enquiry,
        query: picker.query,
        line: picker.line,
        quantity: picker.quantity,
        lines: picker.lines,
        choices: picker.choices.map(publicChoice),
      };
    }
    if ((detail || selected?.taxDetail) && picker)
      context = { taxDetail: true, branch: String(branch._id) };
    if (threshold && picker) context = { threshold: true, incoming, branch: String(branch._id) };
    if (!incoming && labels && picker && picker.lines.length === 1) {
      basket_picker.actionLabel = labels.title;
      response.answer = picker.choices.length ? labels.choose(picker.query) : labels.search;
      if (picker.choices.length)
        response.suggestions = picker.choices
          .slice(0, 5)
          .map((choice) => labels.question(choice.code || choice.name));
      if (stockLanguage) context = { ...context, stockLanguage, branch: String(branch._id) };
    } else if (selected?.resolved && picker?.choices?.length) {
      response.answer =
        'Which item should I use for ' + picker.quantity + ' × ' + picker.query + '?';
    } else if (onHand && picker?.choices?.length) {
      response.answer = 'Which item should I check for ' + picker.query + '?';
      response.suggestions = picker.choices
        .slice(0, 5)
        .map(
          (choice) =>
            (incoming ? 'How many ' : threshold ? 'Check reorder level for ' : 'Check stock for ') +
            picker.lines
              .map((line, index) =>
                index === picker.line
                  ? choice.code || choice.name
                  : line.replace(/^\d+(?:\.\d+)? x /, '')
              )
              .join(', ') +
            (incoming ? ' are on order?' : '')
        );
    } else if (picker?.choices?.length) {
      response.answer =
        'Which item should I use for ' + picker.quantity + ' × ' + picker.query + '?';
      response.suggestions = picker.choices
        .slice(0, 5)
        .map(
          (choice) =>
            (wantsAlternatives
              ? 'Find alternatives for '
              : stockQuery
                ? 'Check availability for '
                : 'Calculate the total for ') +
            picker.lines
              .map((line, index) =>
                index === picker.line
                  ? picker.quantity + ' x ' + (choice.code || choice.name)
                  : line
              )
              .join(', ')
        );
    }
  }
  if (comparison && basket_picker?.enquiry === 'price') {
    context = { branch: String(branch._id), comparison };
    // Text-only clients need the comparison terms on each suggestion.
    if (response.suggestions)
      response.suggestions = response.suggestions.map((s) =>
        taxComparison.suggestion(comparison, s.replace(/^Calculate the total for /, ''))
      );
  }
  // Suggestions leave the current order intact. Keep the draft only while every
  // line still matches the original item and quantity in order.
  if (
    follow?.checkout &&
    Array.isArray(context) &&
    ['price_estimate', 'item_availability'].includes(response.intent) &&
    context.map(({ qty, id }) => qty + ' x ' + id).join('\n') === req.body.checkout_draft.lines_text
  )
    response.checkout_draft_active = true;
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(
    req,
    conversation_id,
    'assistant',
    context
      ? {
          ...response,
          basket_context:
            follow?.stockList && Array.isArray(context) && context.length === 1
              ? [{ ...context[0], stockList: follow.stockList }]
              : context,
          ...(basis ? { quote_basis: basis } : {}),
          ...(follow?.catalogReview &&
          response.intent === 'price_estimate' &&
          !comparison &&
          Array.isArray(context) &&
          context.length === 1 &&
          context[0].id === follow.catalogReview.itemId
            ? follow.catalogReview.kind === 'price'
              ? { priceReviewId: follow.catalogReview.id }
              : { taxReviewId: follow.catalogReview.id }
            : {}),
          ...(detail &&
          !comparison &&
          response.intent === 'price_estimate' &&
          Array.isArray(context) &&
          context.length === 1 &&
          itemTaxQuestion(question)
            ? { itemTaxQuestion: true }
            : {}),
        }
      : response
  );
  return {
    ...response,
    conversation_id,
    ...(basket_picker ? { basket_picker } : {}),
    ...(replacements ? { replacements } : {}),
  };
}

module.exports = {
  communityCashRequest,
  currentCostQuestion,
  thresholdRead,
  comparedStock,
  fromChat,
  basket,
  search,
  selection,
};
