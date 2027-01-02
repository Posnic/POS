'use strict';

const { policy, toMinor, fromMinor } = require('../utils/currency');
const velocity =
  /\b(?:fast(?:est)?[- ](?:moving|selling)|fast movers?|top[- ]selling|best[- ]selling)(?:\s+(?:items?|products?|skus?|stock))?\b/i;
const currencies = new Set(Intl.supportedValuesOf('currency'));
// These ISO codes also read as quantities, products or ordinary words in chat.
function unambiguousCode(label) {
  return !/^(?:all|kgs|cup|pen)$/i.test(label) && currencies.has(label.toUpperCase());
}
// A digit and a letter are both word characters. Separate a recognized
// currency suffix before applying the outlet's whole-word currency checks.
function separateCurrency(text) {
  return text.replace(/(\d(?:k|lakhs?|lacs?)?)([a-z]{3,}|rs)\b/gi, (full, number, label) => {
    const code = label.toUpperCase();
    if (unambiguousCode(code)) return number + ' ' + code;
    if (/^rs$/i.test(label)) return number + ' rupees';
    if (/^(?:rupees?|dollars?|euros?|pounds?)$/i.test(label)) return number + ' ' + label;
    return full;
  });
}
function budgetAmount(text) {
  const match =
    /^(₹|rs\.?|[a-z]{3}|\$|€|£)?\s*\d[\d,.]*(?:\s*(?:k|lakhs?|lacs?))?(?:\s*(rupees?|rs|dollars?|euros?|pounds?|[a-z]{3}))?$/i.exec(
      text
    );
  return (
    !!match &&
    match
      .slice(1)
      .every((label) => !label || label.length !== 3 || label === 'rs.' || unambiguousCode(label))
  );
}
function moneyMention(text) {
  return (
    /(?:₹|€|£|\$|\brs\.?)\s*\d|\d\s*(?:rs|rupees?|dollars?|euros?)\b/i.test(text) ||
    (text.match(/\b[A-Za-z]{3}(?=\s*\d)/g) || []).some((word) => currencies.has(word.toUpperCase()))
  );
}
const follow =
  /^(?:and |what about |how about |make it |instead )?(?:a )?(?:budget(?: of)? |under |below |less than |up to |no more than |within |with |only )?(?:₹|rs\.?|inr|usd|\$|€|£)?\s*\d[\d,.]*(?:\s*(?:k|lakhs?|lacs?))?(?:\s*(?:rupees?|rs|inr))?$/i;
function sentence(text) {
  const value = text.trim();
  let end = value.length;
  while (end && '.!?'.includes(value[end - 1])) end--;
  return value.slice(0, end).trimEnd();
}
// Accept a complete amount only in the context of a purchase plan.
// Preserve currency and strict comparisons for the existing minor-unit checks.
function capReply(question) {
  const value = sentence(question).toLowerCase().replace(/\s+/g, ' ');
  // Keep strict limits intact. "Under" excludes the amount, whereas
  // "don't go above" allows spending exactly that much.
  // Strip conversational framing only when it leads into a spending limit.
  // Keep bare quantity edits and minimums out of the replacement budget.
  const framed = value
    .replace(/^(?:(?:actually|instead|sorry),?|no,) /, '')
    .replace(/^(?:please|pls) /, '')
    .replace(/^(?:can|could|would) (?:we|you|i) /, '')
    .replace(/^(?:please|pls) /, '')
    .replace(/ (?:please|pls)$/, '')
    .replace(/ instead$/, '')
    .replace(
      /^(?:keep|make|set|change) (?:it|that|(?:the |my |our )?(?:total|budget)) (?:to )?/,
      ''
    );
  const limit =
    /^(?:under|below|within|less than|up to|at most|no more than|not more than|max(?:imum)?|around|about|roughly|approximately) /;
  const body = (limit.test(framed) ? framed : value)
    .replace(/^(?:please |pls )/, '')
    .replace(/ (?:please|pls)$/, '')
    .replace(
      /^(?:(?:don['’]?t|do not) (?:go (?:over|above)|exceed|spend more than)|not (?:over|above|more than)) /,
      'no more than '
    )
    .replace(/^(?:i|we) have (.+) for (?:this|that)$/, '$1')
    .replace(/^(.+) is all (?:i|we) have$/, '$1')
    .replace(/^(?:(?:i|we) (?:only )?(?:have|can spend)|(?:my|our) budget is|budget of) /, '')
    .replace(/^(?:just|only|max(?:imum)?(?: of)?|at most) /, '')
    .replace(/ (?:only|max(?:imum)?)$/, '');
  const prefix =
    /^(under|below|less than|no more than|up to|within|around|about|roughly|approximately) /.exec(
      body
    )?.[0] || '';
  const raw = body.slice(prefix.length);
  let amount;
  if (budgetAmount(raw)) {
    amount = separateCurrency(raw);
  } else {
    const spoken = require('./ai-assist-spoken-amount').spokenAmount(raw);
    if (
      !spoken ||
      (!spoken.rupees &&
        body === value &&
        !prefix &&
        !/\b(?:hundred|thousand|lakhs?|lacs?|crores?)\b/.test(raw))
    )
      return;
    amount = spoken.amount + (spoken.rupees ? ' rupees' : '');
  }
  if (/^(?:around|about|roughly|approximately) /.test(prefix)) return { approximate: true };
  return { text: prefix + amount };
}
function followAmount(text) {
  return follow.test(sentence(text));
}
// Bind relative amounts only to the immediately preceding plan. Parse the
// whole utterance, so a product, supplier or payment cannot become a cap.
function revision(question) {
  const text = sentence(question)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:actually|no|instead|please),? /, '')
    .replace(/ please$/, '')
    .replace(/^(?:what|how) about (.+) instead$/, 'make it $1')
    .replace(/ instead$/, '');
  const cap =
    /^(?:(?:i|we) only have|what if (?:i|we) (?:have|spend)|can (?:i|we) do (?:it|that) for) (.+?)(?: now)?$/.exec(
      text
    );
  const scale =
    /^(double|halve) (?:it|that|(?:(?:my|our|the) )?(?:purchase |restocking )?budget)$/.exec(text);
  if (scale) return { operation: scale[1] };
  const change =
    /^(increase|raise|reduce|lower|cut|decrease|change|set|make) (?:it|that|(?:(?:my|our|the) )?(?:purchase |restocking )?budget) (?:(to|by) )?(.+)$/.exec(
      text
    );
  const adjustment =
    /^(add|subtract|take off) (.+?) (to|from) (?:it|that|(?:(?:my|our|the) )?budget)$/.exec(text);
  const more = /^(?:i|we) can spend (?:another|an extra) (.+)$/.exec(text);
  const difference =
    /^(?:(?:(?:what if (?:i|we)|can (?:i|we)) spend|make (?:it|that)) )(.+?) (more|less)$/.exec(
      text
    );
  let operation, amount;
  if (difference) {
    operation = difference[2] === 'more' ? 'add' : 'subtract';
    amount = difference[1];
  } else if (change) {
    const [, verb, preposition, value] = change;
    if (['change', 'set', 'make'].includes(verb)) {
      if (preposition === 'by' || (!preposition && verb !== 'make')) return;
      operation = 'set';
    } else {
      if (!preposition) return;
      const increase = verb === 'increase' || verb === 'raise';
      operation =
        preposition === 'by' ? (increase ? 'add' : 'subtract') : increase ? 'raiseTo' : 'lowerTo';
    }
    amount = value;
  } else if (adjustment) {
    const increase = adjustment[1] === 'add';
    if (increase !== (adjustment[3] === 'to')) return;
    operation = increase ? 'add' : 'subtract';
    amount = adjustment[2];
  } else if (more) {
    operation = 'add';
    amount = more[1];
  } else if (cap) {
    operation = 'set';
    amount = cap[1];
  } else return;
  const percent = /^(\d{1,6})(?:\.(\d{1,2}))?\s*(?:%|percent|per cent)$/.exec(amount);
  if (percent)
    return {
      operation,
      points: Number(percent[1]) * 100 + Number((percent[2] || '').padEnd(2, '0')),
    };
  const normalized = separateCurrency(amount.replace(/(\d)\s*rs\.?$/, '$1 rupees'));
  if (budgetAmount(normalized)) return { operation, amount: normalized };
}

function revisionGuide({ operation, points }) {
  if (points !== undefined) {
    if (
      !points ||
      (operation !== 'add' && operation !== 'subtract') ||
      (operation === 'subtract' && points >= 10000)
    )
      return 'Use a positive total budget in the outlet currency.\nCheck item quantities and costs in Low Stock.';
    const multiplier = (10000 + (operation === 'add' ? points : -points)) / 10000;
    return (
      'Multiply your current budget by ' +
      multiplier +
      '.\nIn Low Stock, check quantities and costs against the new limit.'
    );
  }
  const instruction =
    {
      add: 'Add the extra amount to your current budget.',
      subtract: 'Subtract the amount from your current budget.',
      double: 'Multiply your current budget by two.',
      halve: 'Divide your current budget by two.',
    }[operation] || 'Use the new amount as your total budget.';
  return instruction + '\nIn Low Stock, check quantities and costs against the new limit.';
}

function revisedLimit(change, previous, currency) {
  const code = currency.currencyCode;
  const invalid = {
    error:
      'Enter the new total budget in ' + code + '. Use one positive amount in the outlet currency.',
  };
  if (!previous || !code || previous.currency !== code) return invalid;
  if (change.operation === 'set' && change.amount) return parse(change.amount, currency);
  if (!Number.isSafeInteger(previous.limit) || previous.limit <= 0) return invalid;
  const { operation, points, amount } = change;
  const old = BigInt(previous.limit);
  let result;
  if (operation === 'double') result = old * 2n;
  else if (operation === 'halve') {
    if (old % 2n) return invalid;
    result = old / 2n;
  } else {
    let delta;
    if (points !== undefined) {
      if (!points || !['add', 'subtract'].includes(operation)) return invalid;
      const scaled = old * BigInt(points);
      if (scaled % 10000n) return invalid;
      delta = scaled / 10000n;
    } else {
      const value = parse(amount, currency);
      if (value.error || !value.limit) return invalid;
      delta = BigInt(value.limit);
    }
    if ((operation === 'raiseTo' && delta <= old) || (operation === 'lowerTo' && delta >= old))
      return invalid;
    result = operation === 'add' ? old + delta : operation === 'subtract' ? old - delta : delta;
  }
  return result > 0n && result <= BigInt(Number.MAX_SAFE_INTEGER)
    ? { limit: Number(result) }
    : invalid;
}

// A budget reply must name money or spending. A bare number after
// inventory could just as easily be an item count or reorder point.
const spending =
  /^(?:(?:i|we) (?:only )?(?:have|can spend|have got)|(?:my|our) budget is|budget(?: of)?)\s+/i;
// These questions refer to a previous plan, never to a new spending limit.
function costQuestion(text) {
  const value = measureText(text);
  if (
    /^(?:how much (?:will|would|does) (?:that|it|this|the plan) cost|what (?:will|would|does) (?:it|that|this|the plan) cost|what(?:'s|’s| is) the (?:total )?cost)$/.test(
      value
    )
  )
    return 'planned';
  if (
    /^(?:how much (?:to (?:buy|order|restock|refill) |for )(?:all of (?:it|them)|everything|them)|how much (?:do (?:i|we) need to spend|money (?:do (?:i|we) need)) to restock|what(?:'s|’s| is) (?:the )?(?:full|total) (?:restocking|reorder|replenishment) cost|how much (?:will|would|does) (?:it|that) cost to (?:cover|buy|order|restock|fund) (?:everything|it all|all of (?:it|them)))$/.test(
      value
    )
  )
    return 'total';
}
function measureText(text) {
  return sentence(text)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:and|so) /, '')
    .replace(/ please$/, '');
}
function budgetMeasure(text) {
  const value = measureText(text);
  const cost = costQuestion(text);
  if (cost) return cost;
  if (
    /^(?:is (?:it|that|this|the budget) enough for (?:everything|all of (?:it|them))|can (?:i|we) afford (?:everything|all of (?:it|them)))$/.test(
      value
    )
  )
    return 'total';
  if (
    /^(?:how much(?: money| cash| of (?:my|our|the) budget)? (?:is|(?:do|will|would) (?:i|we) have) (?:still )?(?:left|unspent|unused|remaining)(?: in (?:my|our|the) budget)?|what(?:'s|’s| is) (?:my|our|the) remaining budget)$/.test(
      value
    )
  )
    return 'left';
  if (
    /^(?:how much (?:am i|are we) spending|how much (?:will|would) (?:i|we) spend|is (?:it|that|this) within (?:the |my |our )?budget)$/.test(
      value
    )
  )
    return 'planned';
  if (/^(?:(?:which|what) supplier is (?:this|that|it) for|who are we buying from)$/.test(value))
    return 'supplier';
  if (
    /^(?:how much (?:more|extra|additional)(?: money| cash| funding| budget)?(?: (?:do (?:i|we) need|is needed|would (?:i|we) need))?(?: to (?:spend|(?:cover|buy|order|restock|fund) (?:everything|it all|the rest|all of (?:it|them))))?|how much (?:are we|am i) short(?: by)?|what(?:'s|’s| is) (?:the|our|my) (?:budget |funding )?(?:gap|shortfall)(?: in (?:money|rupees))?)$/.test(
      value
    )
  )
    return 'extra';
  // Quantities in an explanation request must never replace the budget.
  if (
    /^(?:how did you calculate (?:this|that|it|the quantity)|explain (?:this|that|the (?:plan|quantity|calculation))|why (?:that quantity|only \d+))$/.test(
      value
    )
  )
    return { breakdown: true };
  const match =
    /^(?:why (?:only \d+|(?:buy|order|restock)) (.+)|how (?:many|much)(?: (.+?))? (?:is|are) (?:already )?on order)$/.exec(
      value
    );
  if (match) return { breakdown: true, product: match[1] || match[2] };
}

// A bare name or barcode answers only the immediately preceding clarification.
// A named switch is scoped to the last explained plan, never to the whole catalog.
function explanationChoice(question, previous) {
  const context = previous?.budget_selection?.explanation;
  if (previous?.intent !== 'purchase_budget' || !previous.scope?.budget || !context) return;
  const text = productKey(sentence(question));
  const change = /^(?:what|how) about (.+)$/.exec(text);
  if (!change && !context.pending) return;
  const key = (change?.[1] || text).replace(/^barcode\s*:?\s+/, '');
  if (!key || /^(?:cancel|stop|yes|no|confirm|approve|ok|thanks|order these|order them)$/.test(key))
    return;
  const ids = context.options.filter((o) => o.keys.includes(key)).map((o) => o.id);
  if (ids.length) return { breakdown: true, ids, product: key };
}

function allocationContext(measure, lines, previous) {
  const focus = previous?.budget_selection?.explanation?.focus;
  const ids = measure.ids || (!measure.product && focus ? [focus] : null);
  const options = lines.map(({ r }) => ({
    id: String(r.item_id),
    keys: [r.item_name, r.barcode_id].map(productKey).filter(Boolean),
  }));
  const matches = lines.filter(
    (_, i) =>
      (!ids || ids.includes(options[i].id)) &&
      (!measure.product || options[i].keys.includes(measure.product))
  );
  const context =
    matches.length === 1
      ? { focus: String(matches[0].r.item_id), options }
      : { pending: true, options };
  return { matches, context };
}

function explainAllocation(matches, amount, left) {
  if (!matches.length)
    return 'That product is outside the current restock plan. Check the item name or barcode.';
  if (matches.length !== 1) {
    const codes = matches
      .slice(0, 3)
      .map(({ r }) => r.barcode_id)
      .filter(Boolean);
    return (
      'Which product in the plan? Reply with its barcode.' +
      (codes.length ? '\n' + codes.join(' · ') + (matches.length > 3 ? ' …' : '') : '')
    );
  }
  const [{ r, need, buy, unit }] = matches;
  const stock =
    r.item_name +
    (r.barcode_id && r.barcode_id !== r.item_name ? ' (' + r.barcode_id + ')' : '') +
    ' · Target ' +
    r.target +
    ' · ' +
    r.current_quantity +
    ' on hand · ' +
    r.incoming +
    ' on order.';
  if (!unit) return stock + '\nNeed ' + need + '. Check the purchase cost before budgeting.';
  const cost =
    'Need ' +
    need +
    ' · Plan ' +
    buy +
    ' × ' +
    amount(unit) +
    ' = ' +
    amount(buy * unit) +
    ' before tax and shipping.';
  return [
    stock,
    cost,
    buy < need && need - buy + ' still short · ' + amount(left) + ' left in the budget.',
  ]
    .filter(Boolean)
    .join('\n');
}

function fundingAnswer(measure, lines, limit, left, code, money, excluded) {
  const amount = (n) => code + ' ' + money(n);
  const missing = lines.filter((l) => !l.unit).length;
  const known = lines.reduce((sum, l) => sum + (l.unit ? l.full : 0), 0);
  const note = [
    missing && 'Check ' + missing + (missing === 1 ? ' missing cost.' : ' missing costs.'),
    excluded && excluded + ' excluded.',
  ]
    .filter(Boolean)
    .join(' ');
  if (!lines.length) return 'No eligible items to restock.' + (note ? ' ' + note : '');
  if (measure.breakdown) return explainAllocation(measure.matches, amount, left);
  if (measure === 'supplier') {
    const suppliers = [
      ...new Set(
        lines.filter((line) => line.buy > 0).map((line) => line.r.supplier_name || 'Unassigned')
      ),
    ];
    if (!suppliers.length) return 'No units are planned. No order was created.';
    return (
      'Planned purchases from ' +
      suppliers.slice(0, 3).join(', ') +
      (suppliers.length > 3 ? ' and ' + (suppliers.length - 3) + ' more' : '') +
      '.\nNo order was created.'
    );
  }
  if (measure === 'planned')
    return (
      amount(limit - left) +
      ' planned before tax and shipping.\n' +
      amount(left) +
      ' left from ' +
      amount(limit) +
      '.' +
      (note ? ' ' + note : '')
    );
  if (measure === 'left')
    return (
      amount(left) +
      ' unallocated from ' +
      amount(limit) +
      '.\n' +
      amount(limit - left) +
      ' planned before tax and shipping.' +
      (note ? ' ' + note : '')
    );
  if (!Number.isSafeInteger(known))
    return 'The total is too large to quote reliably. Check the individual costs.';
  if (missing === lines.length)
    return 'No usable purchase costs. Check the costs before estimating the budget.';
  const total = amount(known) + (missing || excluded ? ' for priced items' : ' to cover the plan');
  const extra = amount(Math.max(0, known - limit)) + ' more than budget';
  const gap =
    known > limit
      ? extra
      : missing || excluded
        ? 'Cannot confirm the full budget'
        : 'Within budget';
  return (
    (measure === 'total' ? total + ' · ' + gap : gap + ' · ' + total) +
    '.\nBefore tax and shipping.' +
    (note ? ' ' + note : '')
  );
}

function shortfallRequest(text) {
  if (budgetMeasure(text)) return true;
  const value = sentence(text);
  return (
    /^(?:(?:which|what) (?:items|products|skus) (?:are|remain)|what(?:'s|’s| is)) (?:still )?(?:short|unfunded|not covered|left to (?:order|buy))$/i.test(
      value
    ) ||
    /^show (?:me )?(?:the )?(?:remaining )?(?:shortages|shortfalls|unfunded items)$/i.test(value)
  );
}
const stockList =
  /^(?:show|list)(?: me)? (?:them|those|these|the list|(?:those|these|the) (?:items|products|skus))(?: please)?[?!.]*$/i;
function stockCap(text) {
  const request = require('./ai-assist-request-prefix')
    .conversationalBody(text)
    .replace(/^(?:can|could|would) you (?:please )?/, '');
  const order =
    /^(?:(?:order|reorder|restock|replenish|buy)|(?:prepare|draft|make|create|raise) (?:a |the )?(?:purchase orders?|pos?|orders?) for) (.+?) ((?:under|below|less than|within|up to|no more than|max(?:imum)?|with) .+)$/.exec(
      request
    );
  const spend = /^spend (up to .+?) on (.+)$/.exec(request);
  if (!order && !spend) return;
  const subject = order ? order[1] : spend[2];
  const cap = (order ? order[2] : spend[1])
    .replace(/^with (?:a )?budget of /, 'within ')
    .replace(/^max(?:imum)? /, 'up to ');
  if (!followAmount(cap) || !moneyMention(cap)) return;
  if (/^(?:all )?(?:the )?low[ -]stock(?: items| products| skus)?$/.test(subject)) return { cap };
  if (
    /^(?:all (?:of )?)?(?:these|those|them)(?: items| products| skus)?$|^(?:everything|all|all items|all products) (?:on|in|from) (?:that|this|the) list$/.test(
      subject
    )
  )
    return { cap, listed: true };
}

// A budget must not silently include products absent from the displayed report.
function currentStockList(report, rows, branch) {
  const ids = report?.stock_item_ids;
  const table = report?.presentation;
  if (
    report?.intent !== 'low_stock' ||
    !report.scope?.restock_all ||
    report.scope.branch_id !== String(branch) ||
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length !== table?.stats?.[0]?.[1] ||
    ids.length !== table?.rows?.length ||
    new Set(ids).size !== ids.length
  )
    return false;
  const displayed = new Map(ids.map((id, i) => [id, table.rows[i]]));
  return rows.every((row) => {
    const saved = displayed.get(String(row.item_id));
    return (
      saved &&
      saved[0] === row.item_name &&
      saved[1] === row.current_quantity &&
      saved[2] === row.reorder_point
    );
  });
}

// Keep a list-based budget tied to the same stock gaps when only the cap
// changes. An outlet-wide budget, by contrast, can use the latest inventory.
function stockBasis(rows) {
  const gaps = rows.map((r) => [
    String(r.item_id),
    r.item_name,
    r.current_quantity,
    r.reorder_point,
    r.incoming,
  ]);
  gaps.sort(([a], [b]) => a.localeCompare(b));
  return require('node:crypto').createHash('sha256').update(JSON.stringify(gaps)).digest('hex');
}

function spendingReply(text) {
  const value = sentence(text);
  const prefix = spending.exec(value);
  const amount =
    prefix &&
    value
      .slice(prefix[0].length)
      .replace(/ to spend$/i, '')
      .trimEnd();
  if (amount)
    return followAmount(amount) && (moneyMention(amount) || /\b(?:spend|budget)\b/i.test(value));
  return followAmount(value) && moneyMention(value);
}
// Extract a single stated cap only from a complete, unqualified planning
// question. Preserve strict comparisons for the minor-unit conversion below.
function spokenCap(text) {
  const request = sentence(text).replace(/\s+/g, ' ');
  const amount =
    /^what (?:can|should) (?:i|we) (?:order|buy|purchase) for (?:my|our|the) (?:shop|store) ((?:within|under|up to|with) .+)$/i.exec(
      request
    )?.[1] ||
    /^(?:what|which (?:items|products|skus)) (?:can|should) (?:i|we) (?:reorder|restock|replenish|buy|purchase) (?:for|if (?:i|we) (?:only )?have) (.+)$/i.exec(
      request
    )?.[1] ||
    /^(?:(?:i|we) (?:only )?have|(?:(?:i|we) )?got) (.+?)(?: to spend| for (?:restocking|replenishment|purchases))?[,?.!]? what (?:can|should) (?:i|we) (?:buy|order|purchase|reorder|restock)$/i.exec(
      request
    )?.[1] ||
    /^(?:(?:i|we) (?:only )?have |only )?(.+?) (?:left for|to spend on) (?:stock|inventory|restocking|purchases)$/i.exec(
      request
    )?.[1] ||
    /^(?:(?:i|we) (?:only )?have|(?:(?:i|we) )?got) (.+) to (?:restock|reorder|replenish)$/i.exec(
      request
    )?.[1] ||
    /^(?:stock up|need (?:stock|inventory)) ((?:within|with|up to|under|below|max) .+)$/i
      .exec(request)?.[1]
      ?.replace(/^max /i, 'up to ') ||
    /^what (?:stock|inventory) can (?:i|we) (?:get|buy|order) for (.+)$/i.exec(request)?.[1] ||
    /^(?:buy (?:stock|inventory)|reorder|restock|replenish) for (.+)$/i.exec(request)?.[1] ||
    /^(?:can (?:i|we) (?:replenish|restock) (?:stock|inventory)|(?:make|prepare|suggest) (?:a )?(?:restocking|replenishment|purchasing) plan) for (.+)$/i.exec(
      request
    )?.[1];
  if (!amount) return;
  const normalized = amount.replace(/(\d)\s*rs\.?$/i, '$1 rupees');
  if (moneyMention(normalized) && followAmount(normalized)) return normalized;
}
function budgetQuestion(text) {
  if (spokenCap(text)) return true;
  // Recognize the cap independently of a supplier or a pack rule. The planner
  // still resolves both against the full request before allocating funds.
  if (
    moneyMention(text) &&
    /\b(?:from|for supplier|packs? of|cases? of|multiples? of|moq|minimum)\b/i.test(text)
  ) {
    const rules = lotScope(text);
    if (rules && spokenCap(supplierScope(rules.text).text)) return true;
  }
  if (!moneyMention(text)) return false;
  const request = sentence(text);
  const parts = request.split(/[.!?]\s+|,\s+(?=what\b)/i);
  if (
    parts.length === 2 &&
    spendingReply(parts[0]) &&
    /^what (?:can|should) (?:i|we) (?:order|reorder|restock|buy|purchase)$/i.test(parts[1])
  )
    return true;
  return false;
}
// Money and a replenishment goal disambiguate an allocation from a stock count.
function allocationTopic(text) {
  return (
    /\b(?:stock|inventory|restock\w*|reorder\w*|replenish\w*|procurement|shelves|shortages?)\b/i.test(
      text
    ) &&
    /\b(?:allocat\w*|afford\w*|to spend|spending power|funds?|stretch|earmark\w*|available cash)\b/i.test(
      text
    ) &&
    moneyMention(text)
  );
}
function matches(text) {
  if (budgetQuestion(text)) return true;
  if (
    !/\b(?:budget|spending limit|cap|spend|afford)\b/i.test(text) &&
    (!moneyMention(text) ||
      !/\b(?:purchas\w*|restock\w*|reorder\w*|replenish\w*|buy|buying|procurement)\b/i.test(text))
  )
    return false;
  return (
    /\b(?:stock|inventory|purchas(?:e|es|ing)|restock\w*|reorder\w*|replenish\w*|buy|buying|procurement)\b/i.test(
      text
    ) &&
    (/\b(?:budget|spending limit|spend up to|cap)\b/i.test(text) ||
      /\b(?:with|under|below|within|up to|afford|worth|spend|less than|no more than)\s*(?:a\s+)?(?:₹|rs\.?\s*\d|[A-Za-z]{3}\s*\d|\d|\$|€|£)/i.test(
        text
      ))
  );
}
function parse(text, currency, previous) {
  const code = currency.currencyCode;
  if (!code) return { error: 'Set the outlet currency before planning purchases.' };
  const clean = separateCurrency(spokenCap(text) || text)
    .replace(/^(i|we) only have /i, '$1 have ')
    .replace(/(\d)\s*rs\b/gi, '$1 rupees')
    .replace(/\bcreate\s+(?=(?:draft\s+)?purchase orders?\b)/i, 'prepare ')
    .replace(velocity, 'all products')
    .replace(/\b(?:for\s+)?(?:the\s+)?(?:next|last|past|previous)\s+\d+\s+(?:days?|weeks?)\b/gi, '')
    .trim();
  const amounts = clean.match(/\d(?:[\d,]*\d)?(?:\.\d+)?/g) || [];
  if (
    !amounts.length &&
    previous &&
    previous.currency === code &&
    !matches(text) &&
    Number.isSafeInteger(previous.limit) &&
    previous.limit > 0
  )
    return { limit: previous.limit };
  const invalid = {
    error:
      'Enter one positive purchase budget in ' +
      code +
      ' for this outlet. Use digits and the outlet currency.',
  };
  if (
    /\b(?:only|from|for)\s+(?!a budget|the next|next|this outlet|replenishment|restocking|reordering$|inventory|stock|purchasing|purchase|all items|all products|₹|\d|inr\b|rs\b)/i.test(
      clean
    ) ||
    (/\b(?:except|excluding|only|just)\b/i.test(clean) && !followAmount(text.trim()))
  )
    return {
      error:
        'I can allocate a budget across the whole outlet. Remove the filter to plan for all tracked items.',
    };
  if (
    /[-−+%/()]|\b(?:million|crores?|thousand|hundred|billion|between|excluding|only for|except|specific|categories|category|suppliers?|branches|outlets|brand|discount|promotions?|send|confirm|place|create|submit|record)\b/i.test(
      clean
    )
  )
    return invalid;
  if (!amounts.length && matches(text)) return { ...invalid, missing: true };
  if (amounts.length !== 1 || /\.\d/.test(clean.replace(amounts[0], ''))) return invalid;
  const amount = amounts[0];
  if (
    clean.slice(0, clean.indexOf(amount)).endsWith('.') &&
    !/rs\.$/i.test(clean.slice(0, clean.indexOf(amount)))
  )
    return invalid;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d\d)*,\d{3})(?:\.\d+)?$/.test(amount))
    return invalid;
  const labels = {
    INR: /₹|\b(?:rs|rupees?)\b/i,
    EUR: /€|\beuros?\b/i,
    USD: /\$|\bdollars?\b/i,
    GBP: /£|\bpounds?\b/i,
  };
  if (Object.entries(labels).some(([key, re]) => key !== code && re.test(clean))) return invalid;
  const codes = clean.match(/\b[A-Za-z]{3}(?=\d|\b)/g) || [];
  if (
    codes.some(
      (c) =>
        (c.toLowerCase() !== 'all' || c === 'ALL') &&
        c.toUpperCase() !== code &&
        currencies.has(c.toUpperCase())
    )
  )
    return invalid;
  // A purchase review has one outlet-wide cap for this order window. Never
  // reinterpret a minimum, recurring allowance or unit price as that cap.
  if (
    /\b(?:each|per|apiece|daily|weekly|monthly|yearly|every|a (?:day|week|month|year|piece|unit)|annually)\b/i.test(
      clean
    )
  )
    return {
      error:
        'Enter one total budget in ' +
        code +
        ' for this purchase plan, across all selected products.',
    };
  if (
    /\b(?:(?:or|and) (?:more|higher|above|greater|over)|upwards?|at (?:a )?minimum|minimum spend|starting (?:at|from)|(?:more|greater) than or equal to)\b/i.test(
      clean
    )
  )
    return {
      error:
        'What is the maximum total you can spend in ' +
        code +
        '? A minimum is not a spending limit.',
    };
  if (/\p{Sc}/u.test(clean.replace(/[₹€£$]/g, ''))) return invalid;
  const suffix = clean.slice(clean.indexOf(amount) + amount.length);
  const scale = /^\s*(k|lakhs?|lacs?)\b/i.exec(suffix);
  const rest = suffix.slice(scale?.[0].length || 0);
  if (/^[a-z]/i.test(rest) && !/^(?:inr|rs|rupees?)\b/i.test(rest)) return invalid;
  if (/\b(?:k|lakhs?|lacs?|crore|cr|mn|bn|paise?|paisa|cents?|minimum|exclusive)\b/i.test(rest))
    return invalid;
  // Shift the decimal before converting to minor units. For example, 0.0035
  // lakh is 350 rupees, even though the coefficient has four decimal places.
  const power = scale ? (scale[1].toLowerCase() === 'k' ? 3 : 5) : 0;
  const n = amount.replace(/,/g, '');
  if (n.length > 16 || (n.split('.')[1] || '').length > currency.currencyDigits + power)
    return invalid;
  let cap;
  try {
    cap = toMinor(n + 'e' + power, currency);
  } catch {
    return invalid;
  }
  // The signed review and edited draft both use an inclusive minor-unit cap.
  // Bind the comparison to the money amount, not a stock threshold elsewhere.
  const prefix = clean
    .slice(0, clean.indexOf(amount))
    .replace(/\s+/g, ' ')
    .replace(/(?:[₹€£$]|\b(?:rs\.?|[A-Za-z]{3}))\s*$/i, '')
    .trim();
  if (/[<>≤≥]/.test(clean)) return invalid;
  if (
    /\b(?:no|not)\s+(?:less than|under|below)$|\b(?:over|above|at least|more than|greater than)$/i.test(
      prefix
    ) &&
    !/\b(?:no|not)\s+(?:more than|over|above)$/i.test(prefix)
  )
    return invalid;
  const strict =
    /\b(?:under|below|less than)$/i.test(prefix) &&
    !/\b(?:at|equal to)\s+or\s+(?:under|below)$/i.test(prefix);
  const limit = cap - (strict ? 1 : 0);
  return Number.isSafeInteger(limit) && limit > 0 ? { limit, strict } : invalid;
}

// Community can validate the entered amount without loading stock or planning an order.
async function manualAmountGuide(req, question, change) {
  const cap = !change && spokenCap(question);
  if (cap) return manualRestock(req, cap);
  const amount = change ? change.amount : capReply(question)?.text;
  if (!amount) return;
  return parse(amount, await budgetCurrency(req)).error;
}

async function manualRestock(req, cap) {
  const currency = await budgetCurrency(req);
  const { limit, error } = parse(cap, currency);
  if (error) return error;
  const maximum =
    currency.currencyCode + ' ' + fromMinor(limit, currency).toFixed(currency.currencyDigits);
  return (
    'Open Low Stock and select Restock beside each item.\nKeep the combined purchase cost at or below ' +
    maximum +
    '.'
  );
}

async function budgetCurrency(req) {
  const { branchId, licenseId } = req.tenantContext;
  const outlet = await req.db.collection('branches').findOne(
    { _id: branchId, license: licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currency_text: 1,
        currency_type: 1,
      },
    }
  );
  return policy(outlet || {});
}

function manualPlanGuide(question) {
  if (supplierFollow.test(question.trim()))
    return 'In Low Stock, check the supplier on each item.\nCompare the matching items’ purchase costs against the same budget.';
  const rules = lotScope(question);
  if (!rules)
    return 'Enter one whole pack size and one minimum per product.\nFor example, use packs of 3 and a minimum of 6.';
  if (rules.lot) {
    const { minimum, multiple } = rules.lot;
    const constraints = [
      minimum > 1 && 'at least ' + minimum + ' units',
      multiple > 1 && 'multiples of ' + multiple,
    ].filter(Boolean);
    return (
      'Check shortages in Low Stock. Plan for ' +
      (constraints.join(' in ') || 'single units') +
      '.\nCompare whole-pack costs with your budget before ordering.'
    );
  }
  if (/^(?:under|below|less than) /i.test(capReply(question)?.text || ''))
    return 'In Low Stock, multiply planned quantities by purchase costs.\nKeep the total strictly below your limit.';
  return 'Open Low Stock and start with sold-out items.\nCheck quantities and costs against your budget.';
}

function validLot(lot) {
  return (
    lot &&
    Object.keys(lot).length === 2 &&
    [lot.minimum, lot.multiple].every((n) => Number.isSafeInteger(n) && n >= 1 && n <= 1000000)
  );
}

// A stated rule applies to each product, never to a supplier's total invoice.
// Convert complete pack sizes only. A partial number such as "two hundred"
// must never turn into an order for two units.
function spokenLots(question) {
  const perPack =
    /^(?:change|make|set) (?:that|it|the pack size) (?:to )?(\d+) per (?:pack|case)[?!.]*$/i.exec(
      question.trim()
    );
  if (perPack) return 'packs of ' + perPack[1];
  return question.replace(
    /\b((?:packs? of|cases? of|multiples? of|moq(?: of)?|minimum(?: of)?)\s+)([a-z]+(?:[ -][a-z]+)??)(?=\s+(?:units?|per|each|and|with|within|under|from|for)\b|[,;?!]|\.$|$)/gi,
    (original, prefix, words) => {
      const n = require('./ai-assist-order-lines').spokenNumber(words);
      return n ? prefix + n : original;
    }
  );
}
const numericLotFollow =
  /^(?:(?:in|with|use|make it) )?(?:packs? of|cases? of|multiples? of|moq(?: of)?|minimum(?: of)?) \d+(?: units?)?(?: per (?:item|sku|product)| each)?[?!.]*$/i;
const lotFollow = { test: (text) => numericLotFollow.test(spokenLots(text)) };
function lotScope(question, previous) {
  if (
    /\b(?:packs? of|cases? of|multiples? of|moq(?: of)?|minimum(?: of)?)\s+(?:[\w-]+\s+){1,4}(?:point\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine)|(?:half|quarter))\b/i.test(
      question
    )
  )
    return null;
  question = spokenLots(question);
  const editing = previous && numericLotFollow.test(question.trim());
  if (editing) question = question.trim().replace(/^(?:use|make it) /i, '');
  const lot = { minimum: 1, multiple: 1, ...previous?.lot },
    seen = new Set();
  const text = question
    .replace(
      /(?:\b(?:in|with|and)\s+)?\b(packs? of|cases? of|multiples? of|moq(?: of)?|minimum(?: of)?)\s+(\d+)(?!\s*(?:rupees?|dollars?|total|in total|per order|per supplier|[₹$€£]))(?:\s+units?)?(?:\s+(?:per (?:sku|product|item)|each))?(?=\s|[?!,;.]?(?:\s|$))/gi,
      (_, rule, digits) => {
        const key = /^(?:moq|minimum)/i.test(rule) ? 'minimum' : 'multiple';
        lot[key] = seen.has(key) ? 0 : Number(digits);
        seen.add(key);
        return ' ';
      }
    )
    .replace(/\s+([,;])/g, '$1')
    .replace(/[,;]\s*$/, '')
    .trim();
  if (/\b(?:moq|minimum|packs? of|cases? of|multiples? of)\b/i.test(text) || !validLot(lot))
    return null;
  return { text: editing ? '' : text, lot: seen.size ? lot : previous?.lot };
}

// Unit benefit is one fully covered SKU. Within each urgency tier, ascending
// total cost maximises completed lines. Only then spend spare funds on partials.
function allocate(rows, limit, currency, lot = { minimum: 1, multiple: 1 }) {
  const lines = rows
    .map((r) => {
      const price = r.unit_cost;
      const need = Math.ceil(r.qty_ordered);
      const qty = Math.ceil(Math.max(need, lot.minimum) / lot.multiple) * lot.multiple;
      const unit =
        price > 0 && price <= Number.MAX_SAFE_INTEGER / currency.factor
          ? toMinor(price, currency)
          : 0;
      const valid =
        unit > 0 && fromMinor(unit, currency) === price && Number.isSafeInteger(qty * unit);
      return {
        r,
        need,
        qty,
        unit: valid ? unit : 0,
        full: valid ? qty * unit : Infinity,
        urgent: r.current_quantity + r.incoming <= 0,
        buy: 0,
      };
    })
    .sort(
      (a, b) =>
        Number(b.urgent) - Number(a.urgent) ||
        a.full - b.full ||
        String(a.r.item_id).localeCompare(String(b.r.item_id))
    );
  let left = limit;
  for (const line of lines) {
    if (line.full <= left) {
      line.buy = line.qty;
      left -= line.full;
    }
  }
  for (const line of lines) {
    if (!line.buy && line.unit) {
      line.buy = Math.min(
        line.qty,
        Math.floor(Math.floor(left / line.unit) / lot.multiple) * lot.multiple
      );
      if (line.buy < lot.minimum) line.buy = 0;
      left -= line.buy * line.unit;
    }
  }
  if (left < 0 || lines.reduce((n, l) => n + l.buy * l.unit, 0) !== limit - left)
    throw new Error('Purchase budget did not reconcile.');
  return { lines, left };
}

// Compare like units among shortages only. Include ties and exclude dormant products.
function eligible(rows, fast) {
  if (!fast) return rows;
  const best = new Map();
  for (const r of rows) best.set(r.unit, Math.max(best.get(r.unit) || 0, r.sold));
  return rows.filter((r) => r.sold > 0 && r.sold === best.get(r.unit));
}

// A supplier constraint is resolved against the same scoped shortages
// used for the draft. Never widen an unknown or ambiguous name to all items.
const supplierClause =
  /(?:^|\s)(?:only\s+)?(?:from(?:\s+supplier)?|for\s+supplier)\s+(.+?)(?=\s+(?:within|under|below|less than|no more than|with|up to|for the next|for next|budget|spending limit)\s+|[?!.]*$)/i;
function supplierSwitch(question) {
  const text = sentence(question).replace(/\s+/g, ' ');
  return (
    /^(?:(?:keep (?:the )?)?same budget (?:for|with|but use)|switch supplier to) (.+)$/i.exec(
      text
    )?.[1] ||
    /^(?:what|how) about (.+? (?:supply|supplies|distributors?|traders?|wholesale)) instead$/i.exec(
      text
    )?.[1]
  );
}
const supplierOnly =
  /^(?:(?:only\s+)?(?:from(?:\s+supplier)?|for\s+supplier)\s+.+|(?:include\s+)?all suppliers)[?!.]*$/i;
const supplierFollow = { test: (text) => supplierOnly.test(text) || !!supplierSwitch(text) };
function supplierScope(question, prior) {
  const replacement = prior && supplierSwitch(question);
  if (replacement) return { text: '', supplier: replacement };
  const text = question.trim();
  if (/^(?:include\s+)?all suppliers[?!.]*$/i.test(text)) return { text: '' };
  const match = supplierClause.exec(text);
  if (!match) return { text, supplier: prior?.supplier };
  return { text: text.replace(match[0], ' ').trim(), supplier: match[1].trim() };
}
function scopedRows(rows, supplier) {
  if (supplier === undefined) return rows;
  if (typeof supplier !== 'string' || !supplier.trim() || supplier.length > 120) return null;
  const key = (name) =>
    String(name || '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  const target = key(supplier);
  const matched = rows.filter((row) => key(row.supplier_name) === target);
  if (
    !matched.length ||
    !matched[0].supplier_id ||
    matched.some((row) => row.supplier_id !== matched[0].supplier_id)
  )
    return null;
  return matched;
}

function snapshot(model, lines, limit, code, fast, plan, supplier, lot, alertFilter) {
  const key = require('../db/tenant-context').currentSecret(
    'SESSION_SECRET',
    process.env.ASK_POSNIC_ACTION_SECRET || undefined
  );
  return require('crypto')
    .createHmac('sha256', key)
    .update(
      JSON.stringify([
        'purchase-budget-v1',
        ...(alertFilter ? ['alert', alertFilter, lines.map((l) => l.need)] : []),
        model.licenseId,
        model.branchId,
        ...(supplier ? ['supplier', supplier] : []),
        ...(lot ? ['lot', lot.minimum, lot.multiple] : []),
        limit,
        code,
        fast,
        plan.from,
        plan.to,
        plan.coverage_days,
        lines.map((l) => l.r.planning_fingerprint),
      ])
    )
    .digest('hex');
}

function validBuy(amount, { qty, unit, r }, lot) {
  return (
    Number.isSafeInteger(amount) &&
    amount >= 0 &&
    amount <= qty &&
    (!amount ||
      ((!lot || (amount >= lot.minimum && amount % lot.multiple === 0)) &&
        unit &&
        !!r.supplier_name))
  );
}

async function select(model, result, budget) {
  const { limit, currency: code, fast, version, quantities, supplier, lot } = budget || {};
  if (
    version !== 1 ||
    (lot !== undefined && !validLot(lot)) ||
    Object.keys(budget).length !== (supplier === undefined ? 6 : 7) + (lot === undefined ? 0 : 1) ||
    !Number.isSafeInteger(limit) ||
    limit <= 0 ||
    typeof fast !== 'boolean' ||
    !Array.isArray(quantities) ||
    !quantities.length ||
    quantities.length > 500 ||
    result.count !== result.rows.length
  )
    throw Error('Refresh the purchase budget and select quantities.');
  const branch = await (
    await model.getCollection('branches')
  ).findOne({ _id: model.branchId, license: model.licenseId });
  if (!branch) throw Error('Select an active outlet.');
  const currency = policy(branch);
  if (code !== currency.currencyCode || currency.currencyDigits !== 2)
    throw Error('Check the outlet currency before preparing purchase orders.');
  const scoped = scopedRows(result.rows, supplier);
  if (!scoped) throw Error('Supplier assignments changed. Refresh the purchase budget.');
  // Existing clients send only the signed selection. Match the exact live
  // allocation before interpreting any quantities in their original row order.
  let lines;
  for (const alertFilter of [undefined, 'positive', 'below', 'all']) {
    const rows = alertFilter ? alertGaps(scoped, alertFilter) : scoped;
    const candidate = allocate(eligible(rows, fast), limit, currency, lot).lines;
    if (
      candidate.length === quantities.length &&
      budget.snapshot ===
        snapshot(model, candidate, limit, code, fast, result.plan, supplier, lot, alertFilter)
    ) {
      lines = candidate;
      break;
    }
  }
  if (!lines) throw Error('Demand, stock, supplier or costs changed. Refresh the purchase budget.');
  const selected = [];
  let left = limit;
  for (const [i, { r, qty, unit }] of lines.entries()) {
    const amount = quantities[i];
    if (!validBuy(amount, { qty, unit, r }, lot))
      throw Error('Check quantities, suppliers and costs before preparing orders.');
    if (!amount) continue;
    left -= amount * unit;
    if (left < 0) throw Error('The selected quantities exceed the purchase budget.');
    selected.push({ ...r, qty_ordered: amount });
  }
  if (!selected.length) throw Error('Choose at least one product to order.');
  return selected;
}

function quantityEdit(question) {
  const text = sentence(question)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^(?:please|actually|instead),? /, '')
    .replace(/ please$/, '');
  if (
    /\b(?:budget|rupees?|inr|dollars?|usd|cost|price|payment|discount|tax)\b|[₹$€£%]/.test(text) ||
    revision(text)
  )
    return;
  const edit =
    /^(increase|raise|reduce|decrease|lower|cut|set|change|make) (.+?) (by|to) (\d+)(?: units?)?$/.exec(
      text
    );
  if (edit) {
    const [, verb, name, how, n] = edit;
    if (how === 'by' && /^(?:set|change|make)$/.test(verb)) return;
    return {
      name: name.replace(/^(?:the )?(?:buy )?quantity (?:of|for) /, ''),
      amount: Number(n),
      direction: how === 'to' ? 0 : /^(increase|raise)$/.test(verb) ? 1 : -1,
    };
  }
  const extra = /^(?:add|order|buy) (\d+) (more|less|fewer)(?: (?:of )?(.+))?$/.exec(text);
  if (extra)
    return { name: extra[3], amount: Number(extra[1]), direction: extra[2] === 'more' ? 1 : -1 };
  const remove = /^remove (.+?) from (?:this |the |my )?(?:purchase |restock(?:ing)? )?plan$/.exec(
    text
  );
  if (remove) return { name: remove[1], amount: 0, direction: 0 };
}

function quantityGuide({ name, direction, amount }) {
  if (!name && direction && amount > 0 && Number.isSafeInteger(amount)) {
    const units = amount === 1 ? ' unit' : ' units';
    return (
      'In Low Stock, find the product and plan for ' +
      amount +
      units +
      (direction < 0 ? ' fewer.' : ' more.') +
      '\nCheck the new total against your budget before ordering.'
    );
  }
  return 'In Low Stock, check the product’s required quantity and purchase cost.\nAdjust the quantity within your budget before ordering.';
}

function productKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

// Only a direct answer to the last product question may complete this edit.
// Match the exact choices from that plan before rechecking live stock and costs.
function quantityChoice(question, previous) {
  const pending = previous?.budget_selection?.pending;
  if (previous?.intent !== 'purchase_budget' || !previous.scope?.edited || !pending) return;
  const name = productKey(sentence(question)).replace(/^barcode\s*:?\s+/, '');
  if (
    !name ||
    /^(?:cancel|stop|never mind|nevermind|no|yes|confirm|approve|ok|thanks|order these|order them)$/.test(
      name
    )
  )
    return;
  if (!Array.isArray(pending.choices) || !pending.choices.includes(name)) return;
  return { name, amount: pending.amount, direction: pending.direction };
}

function requestProduct(edit, lines, error) {
  const choices = [
    ...new Set(
      lines.flatMap(({ r }) => [productKey(r.item_name), productKey(r.barcode_id)]).filter(Boolean)
    ),
  ];
  return { error, pending: { amount: edit.amount, direction: edit.direction, choices } };
}

function editBuy(lines, edit, left, lot) {
  if (!edit.name || /^(?:it|that|this|them)$/.test(edit.name))
    return requestProduct(
      edit,
      lines,
      'Which product should change? Reply with its name or barcode.'
    );
  const matches = lines.filter(({ r }) =>
    [r.item_name, r.barcode_id].some((v) => productKey(v) === edit.name)
  );
  if (matches.length !== 1)
    return requestProduct(
      edit,
      matches.length ? matches : lines,
      matches.length
        ? 'Several rows match. Use the product’s barcode.'
        : 'Use the exact name or barcode from this plan.'
    );
  const line = matches[0];
  const { buy, qty, unit, r } = line;
  const amount = edit.direction ? buy + edit.direction * edit.amount : edit.amount;
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > qty)
    return { error: 'Choose a Buy quantity from 0 to ' + qty + ' for ' + r.item_name + '.' };
  if (amount && lot && (amount < lot.minimum || amount % lot.multiple))
    return {
      error:
        'Use multiples of ' +
        lot.multiple +
        ' with a minimum of ' +
        lot.minimum +
        ', or set the quantity to 0.',
    };
  if (amount && (!unit || !r.supplier_name))
    return { error: 'Check the supplier and purchase cost for ' + r.item_name + ' first.' };
  const balance = left - (amount - buy) * unit;
  if (balance < 0)
    return { error: 'That exceeds the budget. Reduce another quantity or raise the limit first.' };
  line.buy = amount;
  return { left: balance, summary: r.item_name + ' · Buy ' + amount };
}

function alertGaps(rows, filter) {
  const { orderQuantity } = require('./ai-assist-order-quantities');
  const gaps = [];
  for (const row of rows) {
    if (
      filter === 'at' ||
      row.current_quantity >= row.reorder_point ||
      (filter === 'positive' && row.current_quantity <= 0)
    )
      continue;
    const need = orderQuantity(row.reorder_point - row.current_quantity - row.incoming);
    if (need > 0) gaps.push({ ...row, qty_ordered: need });
  }
  return gaps;
}

// Price the current alert gaps only. The normal purchasing plan can also
// include demand above alert levels and is not a quote for the watchlist.
async function alertEstimate(model, settings, currency, filter) {
  const code = currency.currencyCode;
  const clarify = (answer) => ({ intent: 'clarification', answer, source: 'Low Stock' });
  if (!code) return clarify('Set the outlet currency before estimating purchase costs.');
  const result = await require('./ask-posnic-reorder.service').read(model, settings);
  if (result.count !== result.rows.length)
    return clarify(
      'The reorder report is too large for a reliable total. Review the full list in Low Stock.'
    );
  const gaps = alertGaps(result.rows, filter);
  const { lines } = allocate(gaps, 0, currency);
  const missing = lines.filter((l) => !l.unit).length;
  const total = lines.reduce((sum, l) => sum + (l.unit ? l.full : 0), 0);
  if (!Number.isSafeInteger(total))
    return clarify(
      'Check the individual purchase costs. The total is too large to quote reliably.'
    );
  const money = (n) => code + ' ' + fromMinor(n, currency).toFixed(currency.currencyDigits);
  const note = [
    missing && missing + ' missing or invalid purchase cost' + (missing === 1 ? '' : 's') + '.',
    result.excluded && result.excluded + ' invalid records excluded.',
  ]
    .filter(Boolean)
    .join(' ');
  const basis = 'Whole units after incoming orders, before tax and shipping.';
  const answer = !lines.length
    ? note
      ? 'No priced shortage found.'
      : 'No additional units needed to reach the alert levels.'
    : missing === lines.length
      ? 'Check purchase costs before estimating the total.'
      : money(total) + (note ? ' for priced items only.' : ' to reach the alert levels.');
  return {
    // A read-only reorder report has no spending limit or editable purchase plan.
    intent: 'reorder_suggestions',
    period: 'alert_cost',
    answer: [answer, lines.length && basis, note].filter(Boolean).join('\n'),
    source: 'Current outlet stock, reorder levels, open orders and purchase costs',
    scope: { branch_id: String(model.branchId), stockCost: filter },
    link: filter === 'all' ? '#/lowstockitems' : '#/lowstockitems/filter/' + filter,
    ...(lines.length
      ? {
          presentation: {
            version: 1,
            layout: 'stockPlanning',
            title: 'Cost to reach alert levels',
            paginate: true,
            columns: [
              'Item',
              'On hand',
              'Incoming',
              'Alert level',
              'Units needed',
              'Unit cost',
              'Estimate',
            ],
            rows: lines.map(({ r, qty, unit, full }) => [
              r.item_name,
              r.current_quantity,
              r.incoming,
              r.reorder_point,
              qty,
              unit ? money(unit) : 'Check cost',
              unit ? money(full) : '—',
            ]),
            warning: [basis, note].filter(Boolean).join(' '),
          },
        }
      : {}),
  };
}

async function plan(req, model, settings, question, prior, saved) {
  const { branchId, licenseId } = req.tenantContext;
  const branch = await req.db.collection('branches').findOne({ _id: branchId, license: licenseId });
  if (!branch || (prior && prior.branch_id !== String(branchId)))
    throw Object.assign(new Error('Reopen the plan in its original outlet.'), { statusCode: 403 });
  const currency = policy(branch),
    code = currency.currencyCode;
  if (prior?.stockCost && question && costQuestion(question))
    return alertEstimate(model, settings, currency, prior.stockCost);
  const previous = prior?.budget || prior?.pendingBudget;
  const choice = prior?.budget && explanationChoice(question, saved);
  const measure = prior?.budget && (choice || budgetMeasure(question));
  const change = previous && !choice && revision(question);
  const edit =
    prior?.budget && !choice && (quantityEdit(question) || quantityChoice(question, saved));
  const rules = lotScope(change || edit || measure?.breakdown ? '' : question, previous);
  if (!rules)
    return {
      intent: 'clarification',
      source: 'Purchase planning',
      answer: 'Specify one whole pack size and one minimum quantity per product.',
    };
  const { lot } = rules;
  const request = supplierScope(rules.text, previous);
  // A numeric SKU may answer a pending product choice. Keep its existing limit.
  const reply = previous && !edit && !choice && !measure && capReply(question);
  const {
    limit,
    strict,
    error,
    missing: needsAmount,
  } = change
    ? revisedLimit(change, previous, currency)
    : reply?.approximate
      ? {
          error:
            'What is the most you can spend in ' + code + '? I’ll keep the plan within that limit.',
        }
      : parse(reply?.text || request.text, currency, prior?.budget);
  const clarify = (answer) => ({ intent: 'clarification', answer, source: 'Purchase planning' });
  if (prior?.budget && budgetMeasure(question) && /\brupees\b/i.test(question) && code !== 'INR')
    return clarify('This plan uses ' + code + '. Check the budget in the outlet currency.');
  if (error) {
    if ((change || reply) && previous.currency === code) {
      // A failed adjustment is never a new limit or an order review. Keep
      // the filters so the owner can answer with an absolute replacement.
      const pendingBudget = {
        currency: code,
        fast: previous.fast,
        ...(lot ? { lot } : {}),
        ...(request.supplier ? { supplier: request.supplier } : {}),
      };
      return {
        ...clarify(error),
        scope: { ...settings, branch_id: String(branchId), pendingBudget },
      };
    }
    if (needsAmount) {
      const fast = velocity.test(request.text);
      const pendingBudget = {
        currency: code,
        fast,
        ...(lot ? { lot } : {}),
        ...(request.supplier ? { supplier: request.supplier } : {}),
      };
      return {
        ...clarify(
          'How much can you spend in ' + code + '? I’ll prepare a restocking plan for review.'
        ),
        scope: { ...settings, branch_id: String(branchId), pendingBudget },
      };
    }
    return clarify(error);
  }
  if (previous && previous.currency !== code)
    return clarify('The outlet currency has changed. Start a new purchase plan.');
  const result = await require('./ask-posnic-reorder.service').read(model, settings);
  if (result.count !== result.rows.length)
    return clarify(
      'More than 500 items need stock. Review the full reorder list before allocating this budget.'
    );
  const alertFilter = prior?.stockCost;
  const rows = alertFilter ? alertGaps(result.rows, alertFilter) : result.rows;
  const listedBasis = prior?.listedStock || prior?.listedBasis ? stockBasis(rows) : undefined;
  if (
    (prior?.listedStock && !currentStockList(saved, rows, branchId)) ||
    (prior?.listedBasis && prior.listedBasis !== listedBasis)
  )
    return clarify(
      'Show the full current Low Stock list for this outlet first, then repeat the budget. No order was created.'
    );
  if (alertFilter && !rows.length)
    return clarify(
      result.excluded
        ? 'Check excluded stock records before planning purchases.'
        : 'No additional units needed to reach the alert levels. No order was created.'
    );
  const scoped = scopedRows(rows, request.supplier);
  if (!scoped)
    return clarify(
      'I could not identify one supplier with items to restock here. Check the supplier name and item assignments in this outlet.'
    );
  const supplier = request.supplier === undefined ? undefined : scoped[0].supplier_name;
  const fast =
    velocity.test(request.text) ||
    prior?.budget?.fast === true ||
    prior?.pendingBudget?.fast === true;
  const { lines, left: available } = allocate(eligible(scoped, fast), limit, currency, lot);
  let left = available,
    adjustment;
  const gaps = !!prior?.budget && (!!measure || shortfallRequest(question));
  const current = lines.length
    ? snapshot(model, lines, limit, code, fast, result.plan, supplier, lot, alertFilter)
    : null;
  const basis =
    current && require('node:crypto').createHash('sha256').update(current).digest('hex');
  const restore = prior?.edited && (!question || gaps);
  if (!question && saved?.budget_selection?.pending)
    return clarify(
      'Choose the product and quantity before reviewing orders. No order was created.'
    );
  if (edit || restore) {
    if (
      !basis ||
      (saved?.budget_selection?.basis ?? saved?.budget_basis) !== basis ||
      saved?.presentation?.rows?.length !== lines.length
    )
      return clarify(
        'The plan changed or expired. Request a fresh purchase plan before editing quantities.'
      );
    if (prior.edited) {
      left = limit;
      for (const [i, line] of lines.entries()) {
        const amount = saved.budget_selection?.quantities?.[i];
        if (!validBuy(amount, line, lot) || amount * line.unit > left)
          return clarify('Refresh the purchase plan before changing quantities.');
        left -= amount * line.unit;
        line.buy = amount;
      }
    }
    if (edit) {
      adjustment = editBuy(lines, edit, left, lot);
      if (!adjustment.error) left = adjustment.left;
    }
  }
  const filter = fast
    ? 'Top sellers among products that need stock, ranked separately by unit. Ties included. '
    : '';
  const money = (n) => fromMinor(n, currency).toFixed(currency.currencyDigits);
  const lotNote = lot
    ? 'Order at least ' +
      lot.minimum +
      ' per product in multiples of ' +
      lot.multiple +
      '. Orders may exceed the quantity needed. '
    : '';
  const capNote = strict
    ? 'To stay under ' +
      code +
      ' ' +
      money(limit + 1) +
      ', the maximum is ' +
      code +
      ' ' +
      money(limit) +
      '. '
    : '';
  const full = lines.filter((l) => l.buy === l.qty).length;
  const missing = lines.filter((l) => !l.unit).length;
  const unassigned = lines.filter((l) => l.buy && !l.r.supplier_name).length;
  const partial = lines.filter((l) => l.buy && l.buy < l.qty).length;
  const explanation = measure?.breakdown && allocationContext(measure, lines, saved);
  // Save quantities in allocation order before the read-only shortage view sorts its rows.
  const edited = !!(restore || edit);
  const selection =
    edited || gaps
      ? {
          basis,
          ...(explanation && { explanation: explanation.context }),
          quantities: lines.map((l) => l.buy),
          ...(adjustment?.pending && { pending: adjustment.pending }),
        }
      : undefined;
  const outstanding = lines.filter((l) => l.buy < l.need);
  if (gaps) {
    // Keep the complete allocation for reconciliation, but put gaps first.
    // This is a read-only recomputation, never a reordered approval snapshot.
    lines.sort((a, b) => Number(b.buy < b.need) - Number(a.buy < a.need));
  }
  const compact = lines.length && !fast && !result.excluded;
  const constraints = [
    alertFilter && (alertFilter === 'positive' ? 'Low stock with units left' : 'To alert levels'),
    supplier,
    lot?.multiple > 1 && 'Multiples of ' + lot.multiple,
    lot?.minimum > 1 && 'Minimum ' + lot.minimum + ' per item',
    lot && lines.some((l) => l.buy > l.need) && 'Extra units planned',
  ]
    .filter(Boolean)
    .join(' · ');
  const supplierNote = unassigned
    ? unassigned === 1
      ? 'Assign a supplier to 1 item. '
      : 'Assign suppliers to ' + unassigned + ' items. '
    : '';
  const gapSummary = outstanding
    .slice(0, 3)
    .map(
      ({ r, need, buy, unit }) => r.item_name + ' × ' + (need - buy) + (unit ? '' : ' (check cost)')
    )
    .join(', ');
  return {
    selection,
    scope: {
      ...result.plan,
      ...(alertFilter ? { stockCost: alertFilter } : {}),
      ...(listedBasis ? { listedBasis } : {}),
      ...(gaps ? { shortfalls: true } : {}),
      ...(edited ? { edited: true } : {}),
      branch_id: String(branchId),
      outlet: branch.branch_name,
      budget: {
        currency: code,
        limit,
        fast,
        ...(lot ? { lot } : {}),
        ...(supplier ? { supplier } : {}),
      },
    },
    ...(!adjustment?.pending &&
    !gaps &&
    currency.currencyDigits === 2 &&
    lines.some((l) => l.unit && l.r.supplier_name)
      ? {
          budget_review: {
            version: 1,
            snapshot: current,
            products: lines.map(({ r }) => ({ id: r.item_id, supplier: r.supplier_name })),
          },
        }
      : {}),
    source: 'Outlet purchase costs, tracked stock, synced sales and incoming orders',
    link: '#/purchaseorders',
    answer: adjustment
      ? adjustment.error
        ? adjustment.error + '\nPlan unchanged. No order was created.'
        : adjustment.summary +
          ' · ' +
          code +
          ' ' +
          money(limit - left) +
          ' planned · ' +
          money(left) +
          ' left.\nNo order was created.'
      : measure
        ? fundingAnswer(
            explanation ? { ...measure, matches: explanation.matches } : measure,
            lines,
            limit,
            left,
            code,
            money,
            result.excluded
          )
        : gaps
          ? outstanding.length
            ? (gapSummary.length > 95
                ? outstanding.length + ' products still short. See the first rows below.'
                : 'Still short · ' +
                  gapSummary +
                  (outstanding.length > 3 ? ' and ' + (outstanding.length - 3) + ' more' : '')) +
              '\n' +
              code +
              ' ' +
              money(left) +
              ' remains. No order was created.'
            : 'All current needs fit the plan. No order was created.'
          : compact
            ? (constraints ? constraints + '\n' : '') +
              (strict ? capNote.trimEnd() + '\n' : '') +
              code +
              ' ' +
              money(limit - left) +
              (strict && constraints ? '' : ' of ' + money(limit)) +
              ' planned · ' +
              money(left) +
              (strict && constraints ? ' left. ' : ' left.\n') +
              (missing
                ? 'Check ' + missing + (missing === 1 ? ' missing cost. ' : ' missing costs. ')
                : '') +
              supplierNote +
              'No order was created.'
            : lotNote +
              capNote +
              (supplier ? 'Supplier · ' + supplier + '. ' : '') +
              filter +
              (lines.length
                ? 'Estimated spend ' +
                  code +
                  ' ' +
                  money(limit - left) +
                  ' of ' +
                  money(limit) +
                  '. ' +
                  full +
                  ' fully covered, ' +
                  partial +
                  ' partly funded and ' +
                  (lines.length - full - partial) +
                  ' deferred.'
                : 'No eligible items need replenishment.') +
              ' ' +
              money(left) +
              ' ' +
              code +
              ' remains. No order was created.' +
              (supplierNote ? ' ' + supplierNote.trimEnd() : '') +
              (missing
                ? ' ' +
                  missing +
                  (missing === 1 ? ' item needs' : ' items need') +
                  ' a valid purchase cost.'
                : '') +
              (result.excluded ? ' ' + result.excluded + ' invalid stock records excluded.' : ''),
    ...(lines.length
      ? {
          presentation: {
            version: 1,
            layout: 'stockPlanning',
            // The API keeps the allocation. A simple balance reply needs no
            // second table unless an unresolved cost or supplier needs review.
            ...(['planned', 'left', 'supplier'].includes(measure) &&
            !missing &&
            !unassigned &&
            !result.excluded &&
            !lines.some((line) => line.buy > line.need)
              ? { summaryComplete: true }
              : {}),
            paginate: true,
            currency: code,
            currencyDigits: currency.currencyDigits,
            warning:
              lotNote +
              'Estimate before tax and shipping. ' +
              (capNote || 'Budget ' + money(limit) + ' ' + code + '. ') +
              result.excluded +
              ' stock records excluded.',
            title:
              (fast ? 'Fast-moving products · ' : 'Purchase plan · ') +
              code +
              (supplier ? ' · ' + supplier : ''),
            stats: [
              ['Budget', money(limit)],
              ['Estimated spend', money(limit - left)],
              ['Unallocated', money(left)],
              ['Fully covered', full + ' / ' + lines.length],
            ],
            columns: ['Item', 'Need', 'Buy', 'Unit cost', 'Spend', 'Status'],
            rows: lines.map(({ r, need, qty, buy, unit }) => [
              r.item_name +
                (r.barcode_id && r.barcode_id !== r.item_name ? ' · ' + r.barcode_id : '') +
                (r.unit ? ' (' + r.unit + ')' : ''),
              need,
              buy,
              unit ? money(unit) : '—',
              money(buy * unit),
              !unit ? 'Check cost' : !buy ? 'Deferred' : buy < qty ? 'Partial' : 'Covered',
            ]),
            note:
              'Next ' +
              settings.coverage_days +
              ' days based on ' +
              settings.lookback_days +
              ' days of sales, reorder levels, stock and incoming orders. Whole units, stockouts first, then lowest full-line cost. Remaining funds cover partial lines. Check supplier prices, tax and shipping before ordering.',
          },
        }
      : {}),
  };
}
module.exports = {
  select,
  stockList,
  stockCap,
  spendingReply,
  capReply,
  revision,
  revisionGuide,
  manualAmountGuide,
  manualPlanGuide,
  manualRestock,
  quantityEdit,
  quantityChoice,
  explanationChoice,
  quantityGuide,
  budgetQuestion,
  shortfallRequest,
  budgetMeasure,
  costQuestion,
  allocationTopic,
  matches,
  followAmount,
  supplierFollow,
  lotFollow,
  plan,
  allocate,
  parse,
};
