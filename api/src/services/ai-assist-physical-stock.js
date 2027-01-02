'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { ObjectId } = require('mongodb');
const inventory = require('./mobile-inventory');
const platform = require('./ask-posnic-platform.service');
const access = require('./ai-assist-access');
const { allowed } = require('./ai-assist-operator');
const { activeCatalog } = require('./ask-posnic-catalog');

const picker = require('./ai-assist-item-picker');

function trackedItems(c) {
  return {
    license: c.license,
    branch_id: c.branchId,
    ...activeCatalog(),
    demo_pack: { $exists: false },
    track_inventory: { $in: [true, 'true'] },
    itemid: { $exists: true, $nin: [null, ''] },
    name: { $type: 'string', $ne: '' },
    branch_access: {
      $not: { $elemMatch: { branch_id: { $nin: [c.branchId, String(c.branchId)] } } },
    },
  };
}

const reasons = { damage: 'Damage', loss: 'Loss', count: 'Physical count' };
function fail(message, statusCode = 403) {
  throw Object.assign(new Error(message), { statusCode });
}

async function authorize(req, prefs, write) {
  if (
    !req.assistAccess.cloud ||
    !allowed(req.user, 'item', 'read') ||
    !platform.capabilityAllowed(prefs, write ? 'actions' : 'insights', req.user)
  )
    fail('Inventory access is required.');
  if (write) {
    await access.requireMode(req, 'write');
    if (!prefs.allowed_actions.includes('stock_count') || !allowed(req.user, 'item', 'write'))
      fail('Enable inventory counts and check your item permissions.');
  }
  const c = await inventory.access(req, write);
  if (
    !req.user.branch_access?.some((b) => String(b.branch_id) === String(c.branchId)) ||
    c.branch.isActive === false ||
    ['inactive', 'deleted', 'suspended'].includes(c.branch.status)
  )
    fail('Current branch unavailable.');
  return c;
}

// A report of damaged units reduces on-hand stock. It must not withdraw
// the product from sale or replace the quantity with a physical count.
function reportedDamage(text) {
  if (
    /\b(?:if|or|unless|not|never|don't|instead|tomorrow|except|mat|nahi)\b|नहीं|வேண்டாம்|\?/iu.test(
      text
    )
  )
    return null;
  const q = text
    .replace(/^(?:so|well|uh|um|right)[,\s]+/i, '')
    .replace(/\s*[\u2014,]\s*(?:uh|um|right)\s*[\u2014,]\s*/gi, ' ')
    .replace(/^(?:we had|there was)\s+(?:some\s+)?damage[,\s\u2014:-]+/i, '');
  const loss =
    /^(?:(?:i|we) (?:have|need|want) to )?(?:please )?(?:log|record|report|document|note) (?:a |the )?loss of (.+)$/i.exec(
      q
    );
  if (loss) {
    const row = /^(\S+) (.+)$/.exec(loss[1]);
    if (!row) return null;
    const count = /^\d+(?:\.\d{1,3})?$/.test(row[1])
      ? row[1]
      : require('./ai-assist-order-lines').spokenNumber(row[1]);
    const damaged =
      /^(?:broken|damaged) (.+)$/i.exec(row[2]) ||
      /^(.+?), (?:they were|it was|they got|it got) (?:broken|damaged)$/i.exec(row[2]);
    if (count === undefined || !damaged) return null;
    const goods = damaged[1];
    if (/[,;]|\b(?:and|then|but|except)\b/i.test(goods)) return null;
    return { mode: 'damage', value: String(count), goods, trailingUnits: / units?$/i.test(goods) };
  }
  const entry =
    /^(?:document|report|log|record|note)(?:\s+that)?\s+(\d+(?:\.\d{1,3})?)\s+(.+?)\s+(?:(?:was|were|got|is|are)\s+)?(?:broken|damaged|lost (?:due to|because of) damage)$/i.exec(
      q
    );
  const trailing =
    /^(\d+(?:\.\d{1,3})?)\s+(.+?)\s+(?:was|were|got|is|are)\s+(?:broken|damaged)[,\s\u2014:-]+(?:need to\s+)?(?:record|document|log|write off)\s+(?:the\s+)?(?:damage|loss|it)$/i.exec(
      q
    );
  const hindi =
    /^(?:मुझे\s+)?(\d+(?:\.\d{1,3})?)\s+(?:damaged|broken|खराब|क्षतिग्रस्त)\s+(.+?)\s+(?:ka|ki|का|की)\s+(?:loss|damage|नुकसान|हानि)\s+(?:record|दर्ज)\s+(?:karo|kijiye|करें|करो|करनी है|करना है)।?$/iu.exec(
      q
    );
  const tamil =
    /^(\d+(?:\.\d{1,3})?)\s+(?:சேதமடைந்த|உடைந்த)\s+(.+?)(?:[-\s]+(?:வை|ஐ))?\s+(?:இழப்பாக|சேதமாக|இழப்பை)\s+பதிவு\s+(?:செய்யவும்|செய்|செய்யுங்கள்|செய்ய வேண்டும்)$/u.exec(
      q
    );
  const match = entry || trailing || hindi || tamil;
  return match ? { mode: 'damage', value: match[1], goods: match[2] } : null;
}

// A count replaces the balance. Damage and loss remove the stated quantity.
// Keep the unit with the request until the outlet item has been resolved.
function labelledStock(q) {
  const labelled =
    /^(?:(?:record|set|enter|save|log) )?((?:physical |stock |inventory )?count|stocktake|damage|loss)(?: for)? (sku [^\s:=]+)(?:\s*[:=]\s*|\s+(?:is|to)\s+)(\d+(?:\.\d{1,3})?)(?:\s+([\p{L}\p{M}]+))?$/iu.exec(
      q
    );
  if (labelled) {
    const [, action, goods, value, unit] = labelled;
    const mode = /^(damage|loss)$/i.test(action) ? action.toLowerCase() : 'count';
    return { mode, goods, value, unit };
  }
  const tail =
    /^(sku [^\s:=]+)\s*:\s*(\d+(?:\.\d{1,3})?)(?:\s+([\p{L}\p{M}]+))?\s+(lost|damaged|broken)$/iu.exec(
      q
    );
  if (tail)
    return {
      mode: /^lost$/i.test(tail[4]) ? 'loss' : 'damage',
      goods: tail[1],
      value: tail[2],
      unit: tail[3],
    };
  return null;
}

function parse(text) {
  const q = text
    .trim()
    .replace(/^(?:(?:please|can you|could you)\s+)*/i, '')
    .replace(/[.?!]$/, '');
  // A store-wide count has no measured quantity yet. Only open the count form.
  if (
    /^count (?:all |the |our )*(?:items|products|stock|inventory) (?:in|at) (?:this|the|our|my) (?:store|shop|outlet|branch)(?: (?:exactly )?as (?:they are|it is))?(?: right now| now| today)?$/i.test(
      q
    )
  )
    return { mode: 'count' };
  const labelled = labelledStock(q);
  if (labelled) return labelled;
  const reported = reportedDamage(q);
  if (reported) return reported;
  const damage =
    /^(?:record|adjust|mark|report|remove|write off|log)\s+(?:(damaged?|lost|loss)(?:\s+stock)?(?:\s+of)?\s+)?(\d+(?:\.\d{1,3})?)\s+(.+?)(?:\s+(?:as\s+)?(damaged|lost))?$/i.exec(
      q
    );
  if (damage && (damage[1] || damage[4]) && !(damage[1] && damage[4]))
    return {
      mode: /^lo/i.test(damage[1] || damage[4]) ? 'loss' : 'damage',
      value: damage[2],
      goods: damage[3],
    };
  const count =
    /^(?:i counted|we counted|counted|(?:record|save|enter) (?:a )?(?:physical |stock |inventory )?count(?: of)?)\s+(\d+(?:\.\d{1,3})?)\s+(.+)$/i.exec(
      q
    );
  if (count) return { mode: 'count', value: count[1], goods: count[2] };
  const reverse =
    /^(?:(?:record|set|enter) )?(?:physical |stock |inventory )?count (?:for |of )?(.+?)\s*(?:is |to |[:=]\s*)(\d+(?:\.\d{1,3})?)$/i.exec(
      q
    );
  if (reverse) return { mode: 'count', value: reverse[2], goods: reverse[1] };
  if (
    /^(?:record|adjust|report|remove|log|write off) (?:damaged stock|damage|stock loss|lost stock|physical inventory counts?|physical counts?|stock counts?)$/i.test(
      q
    )
  )
    return { mode: /count/i.test(q) ? 'count' : /lost|loss/i.test(q) ? 'loss' : 'damage' };
  return null;
}

// Anchor to a count review. An adjustment, stock availability request or
// product/date filter must never silently become an unfiltered review.
function varianceQuery(text) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/[-\s]+/g, ' ');
  if (!/\b(?:inventory|stock|stocktake|stocktaking|counts?|counted)\b/.test(q)) return null;
  const remainder = q
    .replace(
      /\b(?:please|can|could|you|show|tell|me|find|identify|list|review|check|compare|what|which|how many|did|we|have|had)\b/g,
      ''
    )
    .replace(
      /\b(?:any|the|in|on|of|at|during|from|and|between|our|my|this|outlet|shop|are|is|were|there|only)\b/g,
      ''
    )
    .replace(
      /\b(?:latest|last|physical|inventory|stock|stocktake|stocktaking|counts?|counted|actual|expected|recorded|system|vs|versus|items?|products?)\b/g,
      ''
    )
    .replace(
      /\b(?:not match|discrepanc(?:y|ies)|differences?|variances?|mismatches?|shortages?|surplus(?:es)?|overages?)\b/g,
      ''
    );
  if (remainder.trim()) return null;
  const kind = varianceKind(q);
  if (!kind || (/\bnot\b/.test(q) && !q.includes('not match'))) return null;
  const latest = /\b(?:last|latest) (?:physical |stock |inventory )*(?:count|stocktake)\b/.test(q);
  return { kind, limit: latest ? 1 : 100 };
}
function varianceKind(q) {
  const shortage = /\bshortages?\b/.test(q),
    surplus = /\b(?:surplus(?:es)?|overages?)\b/.test(q);
  if ((shortage || surplus) && /\b(?:counts?|stocktake|stocktaking)\b/.test(q))
    return shortage === surplus ? 'all' : shortage ? 'short' : 'over';
  if (
    /\b(?:discrepanc(?:y|ies)|differences?|variances?|mismatches?|not match)\b/.test(q) ||
    (/\b(?:expected|recorded|system)\b/.test(q) && /\b(?:actual|counted)\b/.test(q))
  )
    return 'all';
  return null;
}

function varianceChange(text) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:please )?(?:show (?:me )?|what about |how about |and )?(?:the )?(?:only |just )?/,
      ''
    )
    .replace(/ (?:only|please)$/, '');
  if (/^(?:reset|clear) (?:all )?filters$/.test(q)) return { kind: 'all', limit: 100 };
  if (/^shortages?$/.test(q)) return { kind: 'short' };
  if (/^(?:overages?|surplus(?:es)?)$/.test(q)) return { kind: 'over' };
  if (/^(?:both|all (?:differences|variances|discrepancies))$/.test(q)) return { kind: 'all' };
  if (/^all (?:physical |stock )?counts$/.test(q)) return { limit: 100 };
  const match =
    /^(?:last|latest) (?:(?:([1-9]\d?|100) )?(?:physical |stock )?counts?|stocktake)$/.exec(q);
  return match ? { limit: Number(match[1] || 1) } : null;
}
function refineVariance(previous, change) {
  if (
    !previous ||
    !['all', 'short', 'over'].includes(previous.kind) ||
    !Number.isInteger(previous.limit) ||
    previous.limit < 1 ||
    previous.limit > 100
  )
    return null;
  return { kind: previous.kind, limit: previous.limit, ...change };
}

async function discrepancies(req, question, prefs, filter) {
  const selection = filter || varianceQuery(question);
  if (!selection) fail('Specify a physical count variance report.', 400);
  const c = await authorize(req, prefs, false);
  const { kind, limit } = selection;
  const ops = await req.db
    .collection('inventory_operations')
    .find({ license: c.license, branch_id: c.branchId, state: 'complete', mode: 'count' })
    .sort({ updatedAt: -1, _id: -1 })
    .limit(limit)
    .toArray();
  const rows = [];
  let short = 0,
    over = 0;
  const invalid = () => fail('A count has incomplete records. Review it in Stock Counts.', 409);
  for (const op of ops) {
    if (
      !(op.updatedAt instanceof Date) ||
      !Number.isFinite(+op.updatedAt) ||
      !Array.isArray(op.lines) ||
      !op.lines.length
    )
      invalid();
    const seen = new Set();
    for (const line of op.lines) {
      const id = String(line?.itemId);
      const r = op.results?.[id];
      if (
        !/^[a-f0-9]{24}$/i.test(id) ||
        seen.has(id) ||
        typeof line.name !== 'string' ||
        !line.name.trim() ||
        !Number.isSafeInteger(r?.actualOpening) ||
        !Number.isSafeInteger(r.actualClosing) ||
        r.actualClosing < 0 ||
        r.actualClosing !== line.quantity
      )
        invalid();
      seen.add(id);
      const diff = r.actualClosing - r.actualOpening;
      if (!Number.isSafeInteger(diff)) invalid();
      if (!diff || (kind === 'short' && diff > 0) || (kind === 'over' && diff < 0)) continue;
      if (diff < 0) short++;
      else over++;
      if (rows.length < 500)
        rows.push([
          op.updatedAt.toISOString().slice(0, 10),
          line.name,
          r.actualOpening / 1000,
          r.actualClosing / 1000,
          diff / 1000,
        ]);
    }
  }
  const title =
    kind === 'short'
      ? 'Count shortages'
      : kind === 'over'
        ? 'Count surpluses'
        : 'Inventory discrepancies';
  const window =
    ops.length === 1
      ? 'the latest completed physical count'
      : 'the latest ' + ops.length + ' completed physical counts';
  const total = short + over;
  return {
    intent: 'inventory_variance',
    count_filter: selection,
    answer: ops.length
      ? title +
        ' · ' +
        total +
        ' matching ' +
        (total === 1 ? 'line' : 'lines') +
        ' in ' +
        window +
        '.'
      : 'No completed physical counts at this outlet.',
    presentation: {
      version: 1,
      title,
      layout: 'visitHistory',
      paginate: true,
      stats: [
        ['Counts reviewed', ops.length],
        ...(kind === 'over' ? [] : [['Shortage lines', short]]),
        ...(kind === 'short' ? [] : [['Surplus lines', over]]),
      ],
      columns: ['Date (UTC)', 'Product', 'Expected', 'Counted', 'Difference'],
      rows,
      note:
        (total > 500 ? 'Showing the first 500 differences. ' : '') +
        'Recorded at count time. Negative values indicate shortages. Drafts and cancelled counts are excluded.',
    },
  };
}

// A partial adjustment is a question, not a prepared inventory operation.
// Only the immediately preceding, server-scoped answer can supply its fields.
function partialOrder(text) {
  const m =
    /^(?:record|log|adjust|report|enter|save) (damage|damaged stock|loss|lost stock|stock loss|physical count|stock count|inventory count) (?:of |for )?(.+)$/i.exec(
      text.trim().replace(/\.$/, '')
    );
  if (!m) return null;
  const mode = /count/i.test(m[1]) ? 'count' : /lo/i.test(m[1]) ? 'loss' : 'damage';
  if (/^\d+(?:\.\d{1,3})?$/.test(m[2])) return { mode, value: m[2] };
  if (/\sfor\s/i.test(text) && /^[\p{L}][\p{L}\p{M}\p{N} &.'’(),_/-]{0,159}$/u.test(m[2]))
    return { mode, goods: m[2] };
  if (/^(?:sku|barcode|plu) [\p{L}\p{M}\p{N}_./-]+$/iu.test(m[2])) return { mode, goods: m[2] };
  return null;
}

function quantityCorrection(reply) {
  return /^(?:(?:actually,?|make that|no,|i meant)\s+)?(\d+(?:\.\d{1,3})?)(?:\s+([\p{L}\p{M}]+))?[.!]?$/iu.exec(
    reply.trim()
  );
}

function completeOrder(pending, text) {
  const reply = text.trim();
  if (/^(?:cancel|stop|no|never ?mind)[.!]?$/i.test(reply)) return { cancel: true };
  // A rejected quantity can only be corrected against the same product.
  if (pending.product) {
    const correction = quantityCorrection(reply);
    if (!correction) return null;
    return { ...pending, value: correction[1], unit: correction[2] };
  }
  if (
    /^(?:count|counted|record|adjust|report|log|remove|write|sell|show|add|create|transfer|move|buy|order|return|price|stock|help|today|yesterday|thanks|confirm|approve|yes|ok|what|find|list|how|can|could|is|do|we|i|sales|invoice|purchase|refund|print|inventory|open|check|compare|pay|prepare|edit|delete|view|review|where|why|when|who|give|tell)\b/i.test(
      reply
    ) ||
    /\b(?:if|or|unless|except|instead|not|never|don't|tomorrow|only|and)\b/i.test(reply)
  )
    return null;
  const number = /^(\d+(?:\.\d{1,3})?)(?:\s+(.+))?$/u.exec(reply);
  const label = number ? number[2] : reply;
  if (label && !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &.'’(),_/-]{0,159}$/u.test(label)) return null;
  if (!number && /^[+.\d-]/.test(reply)) return null;
  if (pending.goods && number) {
    if (label && !/^[\p{L}\p{M}]+$/u.test(label)) return null;
    return { ...pending, value: number[1], unit: label };
  }
  if (number && label) {
    const measured =
      /^(packs?|pieces?|bottles?|bags?|cartons?|kg|g|ml|litres?)(?: of (.+))?$/iu.exec(label);
    if (measured) return { ...pending, value: number[1], unit: measured[1], goods: measured[2] };
  }
  return { ...pending, ...(number && { value: number[1] }), ...(label && { goods: label }) };
}

async function conversation(req, text, prefs, previous) {
  let order = parse(text) || partialOrder(text);
  const remember = prefs.store_conversations;
  if (
    !order &&
    remember &&
    previous?.intent === 'physical_stock' &&
    previous.stock_input &&
    !req.body.stock_selection
  ) {
    order = completeOrder(previous.stock_input, text);
  }
  if (!order) return null;
  const intent = 'physical_stock';
  if (
    !req.assistAccess.cloud &&
    req.assistAccess.state === 'community' &&
    platform.capabilityAllowed(prefs, 'help', req.user)
  ) {
    return {
      intent: 'help',
      answer: 'Recording stock changes in chat requires Posnic Cloud.\nNo stock changed.',
      cloud_offer: 'signup',
    };
  }
  let data, stock_input;
  if (order.cancel || (order.expires && order.expires <= Date.now())) {
    data = {
      intent,
      answer: order.cancel
        ? 'Stock adjustment cancelled. No stock changed.'
        : 'The stock request expired. Enter the adjustment again.',
    };
  } else if (!order.goods || order.value === undefined) {
    await authorize(req, prefs, true);
    const count = order.mode === 'count';
    const units = count ? 'Enter the total you counted.' : 'Enter how many units to remove.';
    if (!remember || (!order.goods && order.value === undefined)) {
      data = {
        intent,
        stock_form: order.mode,
        answer: 'Which product and quantity should I record? ' + units,
      };
    } else if (!order.goods) {
      data = {
        intent,
        answer:
          'Which product? Enter its name or SKU.\n' +
          reasons[order.mode] +
          ' · ' +
          order.value +
          ' ' +
          (order.unit || 'units') +
          '. No stock changed.',
      };
    } else {
      data = { intent, answer: reasons[order.mode] + ' · ' + order.goods + '\n' + units };
    }
    if (remember) stock_input = { ...order, expires: order.expires || Date.now() + 600000 };
  } else {
    data = await fromChat(req, text, prefs, order, (goods, product) => {
      if (remember && !req.body.stock_selection)
        stock_input = {
          mode: order.mode,
          goods,
          product,
          expires: order.expires || Date.now() + 600000,
        };
    });
    if (!stock_input && order.expires && data.stock_form)
      stock_input = { mode: order.mode, expires: order.expires };
  }
  if (!remember || (!stock_input && !req.body.conversation_id)) return data;
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question: text,
  });
  if (!conversation_id) return data;
  await platform.saveMessage(req, conversation_id, 'assistant', {
    intent,
    stock_input,
    answer: data.stock_review
      ? 'Inventory review requested. Check Stock Counts for the recorded status.'
      : data.answer,
  });
  // Keep keyboard focus in chat when only the quantity is missing.
  if (stock_input?.product) return { intent, answer: data.answer, conversation_id };
  return { ...data, conversation_id };
}

async function fromChat(req, text, prefs, order = parse(text), retryQuantity) {
  if (!order) return null;
  const c = await authorize(req, prefs, true);
  const { mode, value, goods } = order;
  const intent = 'physical_stock';
  const prompt = (answer) => ({ intent, answer, stock_form: mode });
  const verifyAccess = require('./ai-assist-verified-read').beforeWrite(req, prefs);
  if (!goods)
    return prompt(
      'Which product and quantity should I record? ' +
        (mode === 'count' ? 'Enter the total you counted.' : 'Enter how many units to remove.')
    );
  const quantity = Math.round(Number(value) * 1000);
  if (!Number.isSafeInteger(quantity) || quantity > 999999999 || (mode !== 'count' && !quantity))
    return prompt('Check the quantity. Use up to three decimal places.');
  const measured = /^([\p{L}\p{M}]+)\s+of\s+((?:sku|barcode|plu)\s+.+)$/iu.exec(goods);
  const unit =
    order.unit || (measured && !/^(?:units?|items?)$/i.test(measured[1]) ? measured[1] : null);
  const selector = measured ? measured[2] : goods.replace(/^(?:units?|items?) of /i, '').trim();
  const code = /^(?:sku|barcode|plu)\s+(.+)$/i.exec(selector);
  const selected = req.body?.stock_selection;
  const changed = () =>
    prompt('The selected product changed. Search again before reviewing stock.');
  if (selector === 'selected product' && !selected) return changed();
  if (
    selected !== undefined &&
    (!selected ||
      selector !== 'selected product' ||
      typeof selected.id !== 'string' ||
      !/^[a-f0-9]{24}$/i.test(selected.id))
  )
    return changed();
  const filter = selected
    ? { _id: new ObjectId(selected.id) }
    : code
      ? picker.exactCodes(code[1])
      : order.trailingUnits
        ? { name: { $in: [selector, selector.replace(/ units?$/i, '')] } }
        : { name: selector };
  const rows = await req.db
    .collection('items')
    .find({ ...trackedItems(c), ...filter })
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .maxTimeMS(2000)
    .toArray();
  const p = rows[0];
  const original = order.product;
  if (
    original &&
    (rows.length !== 1 ||
      String(p._id) !== original.id ||
      String(p.itemid) !== original.code ||
      p.name !== original.name ||
      (p.unit || 'units') !== original.unit)
  )
    return changed();
  if (
    selected &&
    (!p ||
      selected.code !== String(p.itemid) ||
      selected.name !== p.name ||
      selected.unit !== (p.unit || 'units'))
  )
    return changed();
  if (
    rows.length !== 1 ||
    !p.name ||
    p.branch_access?.some((b) => String(b.branch_id) !== String(c.branchId))
  )
    return prompt('Choose a single tracked product at this outlet by exact name or SKU.');
  const detail = async (answer) => {
    await verifyAccess();
    retryQuantity?.(selector, {
      id: String(p._id),
      code: String(p.itemid),
      name: p.name,
      unit: p.unit || 'units',
    });
    return prompt(answer);
  };
  if (
    order.trailingUnits &&
    p.name !== selector &&
    p.unit &&
    !/^(?:units?|pcs?|pieces?|each|ea|nos?)$/i.test(String(p.unit).trim())
  )
    return detail('This item is stocked in ' + p.unit + '. Enter the quantity in that unit.');
  if (
    unit &&
    unit.toLowerCase() !==
      String(p.unit || 'units')
        .trim()
        .toLowerCase()
  )
    return detail(
      'This item is stocked in ' + (p.unit || 'units') + '. Enter the quantity in that unit.'
    );
  const before = Math.round(Number(p.available_quantity) * 1000);
  if (
    p.available_quantity == null ||
    String(p.available_quantity).trim() === '' ||
    !Number.isSafeInteger(before)
  )
    return prompt('Check this product’s current balance in Items first.');
  const after = mode === 'count' ? quantity : before - quantity;
  if (after < 0)
    return detail('Only ' + before / 1000 + ' on hand. Check the quantity before removing stock.');
  const id = String(p._id),
    revision = inventory.revision(p);
  const line = { itemId: id, quantity, revision };
  let review;
  try {
    review = await inventory.prepare(
      { ...req, body: { id: randomUUID(), mode, lines: [line], reason: reasons[mode] } },
      { review: { itemId: id, revision, session: access.session(req) }, verifyAccess }
    );
  } catch (e) {
    if ([400, 409].includes(e.status)) await verifyAccess();
    if (e.status === 409 && /unfinished/.test(e.message))
      return { intent, answer: e.message, open_counts: true };
    if ([400, 409].includes(e.status)) return prompt(e.message);
    throw e;
  }
  await verifyAccess();
  const manager =
    review.approvalRequired &&
    !['owner', 'admin', 'super_admin'].includes(
      String(req.user.usertype || req.user.role).toLowerCase()
    );
  return {
    intent,
    stock_review: review.operationId,
    manager,
    stock_snapshot: snapshot(c, mode, { ...review.lines[0], sku: p.itemid, unit: p.unit }),
    answer: manager
      ? 'Manager approval required in Stock Counts.'
      : 'Review the inventory change. Stock has not changed.',
    presentation: {
      version: 1,
      title: reasons[mode] + ' · ' + c.branch.branch_name,
      layout: 'visitHistory',
      columns: ['Product', 'On hand', 'Change', 'After'],
      rows: [[p.name + ' · ' + p.itemid, before / 1000, (after - before) / 1000, after / 1000]],
      note:
        (mode === 'count'
          ? 'Physical count sets the balance to ' + after / 1000
          : 'Remove ' + quantity / 1000) +
        ' ' +
        (p.unit || 'units') +
        '. Review expires in 10 minutes.',
    },
  };
}

// Quantities stay in thousandths throughout review and confirmation.
function snapshot(c, mode, line) {
  const { itemId, name, sku, unit, quantity, expected } = line;
  return {
    version: 1,
    branch: String(c.branchId),
    outlet: c.branch.branch_name,
    itemId,
    name,
    sku: String(sku),
    unit: unit || 'units',
    mode,
    quantity,
    before: expected,
    after: mode === 'count' ? quantity : expected - quantity,
  };
}

async function decide(req, res) {
  res.set('Cache-Control', 'private, no-store');
  try {
    const prefs = await platform.getPreferences(req);
    const c = await authorize(req, prefs, true);
    const verifyAccess = require('./ai-assist-verified-read').beforeWrite(req, prefs);
    const { id, action } = req.params;
    if (!['cancel', 'confirm'].includes(action)) fail('Invalid action.', 400);
    const doc = await req.db.collection('inventory_operations').findOne({
      _id: id,
      license: c.license,
      branch_id: c.branchId,
      userId: c.userId,
      'assistReview.session': access.session(req),
    });
    if (!doc) fail('This inventory review is unavailable.', 404);
    const reviewed = snapshot(c, doc.mode, doc.lines[0]);
    if (
      action === 'confirm' &&
      (doc.lines.length !== 1 || !isDeepStrictEqual(req.body?.stock_snapshot, reviewed))
    )
      fail('The inventory preview changed. Request a fresh review.', 409);
    const result =
      action === 'cancel'
        ? await inventory.cancel(
            { ...req, body: { reason: 'Cancelled in AI Assist' } },
            { verifyAccess }
          )
        : await inventory.confirm(req, { verifyAccess });
    if (result.state === 'cancelled') {
      await verifyAccess();
      return res.json({
        type: 'success',
        data: { reference: id, answer: 'Inventory review cancelled.', state: result.state },
      });
    }
    const l = result.lines[0];
    if (
      action !== 'confirm' ||
      result.state !== 'complete' ||
      result.operationId !== id ||
      result.mode !== doc.mode ||
      result.lines.length !== 1 ||
      l.itemId !== reviewed.itemId ||
      !result.applied.includes(l.itemId) ||
      l.actualOpening !== reviewed.before ||
      l.actualClosing !== reviewed.after
    )
      fail('Stock changed. Check the current balance and prepare a new review.', 409);
    const logs = await req.db
      .collection('stocklogs')
      .find(
        { license: c.license, branch_id: c.branchId, reference: id, stocklog: true },
        {
          projection: {
            view_item_id: 1,
            action: 1,
            opening_balance: 1,
            closing_balance: 1,
            count: 1,
          },
        }
      )
      .limit(2)
      .toArray();
    await verifyAccess();
    const log = logs[0];
    if (
      logs.length !== 1 ||
      !new ObjectId(l.itemId).equals(log.view_item_id) ||
      log.action !== doc.mode ||
      log.opening_balance !== l.actualOpening / 1000 ||
      log.closing_balance !== l.actualClosing / 1000 ||
      log.count !== String((l.actualClosing - l.actualOpening) / 1000)
    )
      fail(
        'Stock log could not be reconciled. Check Stock Counts before starting another adjustment.',
        409
      );
    return res.json({
      type: 'success',
      data: {
        reference: id,
        stock_snapshot: reviewed,
        state: result.state,
        answer:
          reasons[result.mode] +
          ' recorded for ' +
          l.name +
          '. Balance changed from ' +
          l.actualOpening / 1000 +
          ' to ' +
          l.actualClosing / 1000 +
          '.',
      },
    });
  } catch (e) {
    const status = e.statusCode || e.status;
    return res.status(status || 503).json({
      type: 'error',
      message: status
        ? e.message
        : 'Could not verify the adjustment. Retry this review to reconcile its stock log.',
    });
  }
}
async function search(req, res) {
  try {
    const c = await authorize(req, await platform.getPreferences(req), true);
    const find = (filter, limit = 9) =>
      req.db
        .collection('items')
        .find(
          { ...trackedItems(c), ...filter },
          { projection: { name: 1, itemid: 1, unit: 1, item_weight_machine_based: 1 } }
        )
        .sort({ name: 1, _id: 1 })
        .limit(limit)
        .maxTimeMS(2000)
        .toArray();
    const data = await picker.searchPage(req.body?.query, req.body?.after, find, (p) => ({
      id: String(p._id),
      name: p.name,
      code: String(p.itemid),
      unit: p.unit || 'units',
      fractional: [true, 'true', 1, '1'].includes(p.item_weight_machine_based),
    }));
    return res.json({ type: 'success', data });
  } catch (e) {
    const status = e.statusCode || e.status;
    return res
      .status(status || 503)
      .json({ type: 'error', message: status ? e.message : 'Could not search stock.' });
  }
}
module.exports = {
  quantityCorrection,
  conversation,
  fromChat,
  decide,
  search,
  parse,
  varianceQuery,
  varianceChange,
  refineVariance,
  discrepancies,
};
