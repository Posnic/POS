'use strict';

function unitCost(text) {
  const match =
    /^(?:(?:unit cost|cost|price)\s*(?:is\s*)?)?(?:rs\.?|inr|₹|\$)?\s*(\d{1,8}(?:\.\d{1,2})?)(?:\s*(?:each|per unit|rs|inr))?$/i.exec(
      text.trim()
    );
  return match ? Number(match[1]) : null;
}

async function purchaseCurrency(model) {
  const { ObjectId } = require('mongodb');
  const { currencyCode } = require('../utils/currency-label');
  const branches = await model.getCollection('branches');
  const branch = await branches.findOne(
    { _id: new ObjectId(String(model.branchId)), license: new ObjectId(String(model.licenseId)) },
    { projection: { currency: 1 } }
  );
  return currencyCode(branch?.currency);
}

function costMatchesCurrency(text, currency) {
  // A dollar sign is ambiguous outside a USD outlet. Do not assume conversion.
  const rupees = /₹|\b(?:inr|rs\.?)\s*(?=\d)|\d\s*(?:rs|inr)\b/i.test(text);
  const dollars = /\$\s*\d/.test(text);
  return (!rupees || currency === 'INR') && (!dollars || currency === 'USD');
}

const otherPurchaseTopics =
  /\b(?:report|history|low[- ]stock|reorder|all items|orders?|last month|pdf|document|file|attachment|spreadsheet|csv)\b/i;

function purchaseLine(text) {
  const match =
    /^(?:(?:please|can you|could you)\s+)*(?:(?:make|create|prepare|record)\s+(?:a\s+|an\s+)?purchase(?: order)?(?:\s+(?:for|of))?|buy|purchase)\s+([\s\S]+?)\s*[?!]?$/i.exec(
      text.trim()
    );
  if (!match || otherPurchaseTopics.test(match[1])) return null;
  return match[1].trim();
}

// Extract item and supplier spans separately. Only normalize the command
// grammar. The catalog, supplier scope and costs are checked by the same
// review flow as a typed "Buy ... from ..." request.
function supplierOrder(text) {
  const { startsWithQuantity } = require('./ai-assist-order-lines');
  const request = text
    .trim()
    .replace(/[?!.।]+$/u, '')
    .replace(/\s*[\u2014,]\s*(?:uh|um|yeah|erm)\s*[\u2014,]\s*/gi, ' ')
    .replace(/^so,\s+/i, '')
    .replace(/,\s*please$/i, '')
    .replace(/^(?:can|could|would)\s+(?:we|you)\s+/i, '')
    .replace(
      /^(?:(?:i|we) (?:need|want) to )?(?:please\s+)?(?:create|make|prepare|draft)\s+(?:(?:a|an)\s+)?(?:po\s+)?(?:purchase order|po)\s+/i,
      'Prepare a purchase order '
    );
  // Resolve an unspecified vendor before the line parser treats "a" or "one"
  // as a unit count. This never selects the first supplier automatically.
  if (
    /^prepare a purchase order (?:for|from|with|to)\s+(?:(?:a|one|the)\s+)?(?:(?:specific|particular|single|chosen|selected)\s+)?(?:supplier|vendor)$/i.test(
      request
    )
  )
    return { chooseSupplier: true, lines: null };
  // A translated supplier name must still resolve to a real vendor in this outlet.
  const requested =
    /^(?:कृपया )?(.{1,100}?) से (.{1,180}?) (?:का|की) (?:एक )?(?:क्रय आदेश|खरीद आदेश|purchase order) (?:बनाना होगा|बनाएं|बनाएँ|बनाओ|तैयार करें)$/iu.exec(
      request
    ) ||
    /^(.{1,100}?) (?:மூலம்|இடமிருந்து) (.{1,180}?) (?:வாங்கும் ஆர்டர்|கொள்முதல் ஆணை) (?:தயாரிக்க வேண்டும்|தயாரிக்கவும்|உருவாக்கவும்)$/u.exec(
      request
    );
  if (requested) {
    if (/(?:^| )(?:मत|नहीं|कल|अगर|क्या|कैसे|வேண்டாம்|நாளை|எப்படி|என்றால்)(?: |$)/u.test(request))
      return null;
    const lines = requested[2].replace(/^[०-९௦-௯]+(?= )/u, (digits) =>
      digits.replace(/./gu, (d) => String(d.charCodeAt(0) - (d >= '௦' ? 0x0be6 : 0x0966)))
    );
    if (!startsWithQuantity(lines) || otherPurchaseTopics.test(lines)) return null;
    return { name: requested[1].trim(), lines };
  }
  const local =
    /^(.+?)\s+(?:ke liye|के लिए)\s+(.+?)\s+(?:ka|ki|का|की)\s+(?:purchase order|po|खरीद आदेश)\s+(?:(?:draft|prepare|तैयार)\s+)?(?:karo|banao|करें|करो|बनाओ)$/iu.exec(
      request
    ) ||
    /^(.+?)(?:-|\s)(?:க்கு|க்காக)\s+(.+?)\s+(?:ஆர்டர் செய்ய\s+)?(?:po|கொள்முதல் ஆணை)\s+(?:தயாரிக்கவும்|தயார் செய்யவும்|உருவாக்கவும்)$/iu.exec(
      request
    );
  if (local && startsWithQuantity(local[2]) && !otherPurchaseTopics.test(local[2]))
    return { name: local[1].trim(), lines: local[2].trim() };
  const directed =
    /^prepare a purchase order\s+(?:for|of)\s+(.+?)(?:,\s*|\s+)(?:to send to|going to|to|with|from)\s+(?:(?:supplier|vendor)\s+)?(.+)$/i.exec(
      request
    );
  if (directed && startsWithQuantity(directed[1]) && !otherPurchaseTopics.test(directed[1]))
    return { name: directed[2].trim(), lines: directed[1].trim() };
  const supplierFirst =
    /^prepare a purchase order\s+(?:for|from|with|to)\s+(?:(?:supplier|vendor)\s+)?(.+?)(?:,\s*|\s+)(?:for|of|with)\s+(.+)$/i.exec(
      request
    );
  if (
    supplierFirst &&
    startsWithQuantity(supplierFirst[2]) &&
    !otherPurchaseTopics.test(supplierFirst[2])
  )
    return { name: supplierFirst[1].trim(), lines: supplierFirst[2].trim() };
  const named =
    /^(?:(?:please|can you|could you)\s+)*(?:create|make|prepare|draft)\s+(?:a\s+)?(?:purchase order|po)\s+(?:for|from|with)\s+(?:supplier\s+)?(.+?)[?!.]*$/i.exec(
      request
    );
  const lines = purchaseLine(request);
  const from = lines && /^([\s\S]+)\s+from\s+(?:supplier\s+)?(.+?)\s*[?!.]*$/i.exec(lines);
  if (
    !from &&
    named &&
    !otherPurchaseTopics.test(named[1]) &&
    !startsWithQuantity(named[1]) &&
    !/^(?:\d|(?:one|two|three|four|five|six|seven|eight|nine|ten|all)\b)|\b(?:low[- ]stock|reorder)\b|@/i.test(
      named[1]
    )
  )
    return { name: named[1].trim(), lines: null };
  return from ? { name: from[2].trim(), lines: from[1].trim() } : null;
}

// Only a short name or explicit vendor reply can continue a supplier prompt.
// Let independent questions and commands follow their ordinary routes.
function supplierReply(text) {
  const value = text.trim();
  if (
    /^(?:show|list|find|how|what|when|which|where|why|who|can|could|tell|give|cancel|stop|create|add|edit|delete|return|refund|print|sell|pay|buy|order|prepare|draft|make|check|open|view|review|compare|sales|stock|inventory|purchase|report|help)\b/i.test(
      value
    )
  )
    return null;
  // Preserve legal names such as "Supplier One". Only a label with a
  // colon explicitly separates the name from the rest of the reply.
  const name = value.replace(/^(?:supplier|vendor)\s*:\s*/i, '');
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &.'’(),/-]{0,159}$/u.test(name) ? name : null;
}

async function orderSupplier(
  model,
  { name, id, chooseSupplier },
  { suggest = false, selection } = {}
) {
  const { ObjectId } = require('mongodb');
  const { withBranchScope } = require('./branch-scope');
  const branch = await require('./data-sharing').scopeBranch('suppliers', model.branchId, {
    branchId: model.branchId,
    licenseId: model.licenseId,
  });
  const filter = id ? { _id: new ObjectId(id) } : { $or: [{ name }, { company_name: name }] };
  const suppliers = await model.getCollection('suppliers');
  const find = (criteria) =>
    suppliers
      .find(
        withBranchScope(
          { ...criteria, license: model.licenseId, is_deleted: { $ne: true } },
          branch
        ),
        { projection: { name: 1, company_name: 1 } }
      )
      .collation({ locale: 'en', strength: 2 })
      .sort({ company_name: 1, name: 1, _id: 1 })
      .limit(13)
      .toArray();
  const exact = chooseSupplier ? (suggest ? await find({}) : []) : await find(filter);
  const choice = (row) => ({ id: String(row._id), name: row.company_name || row.name });
  if (!chooseSupplier && !selection && exact.length === 1) {
    const current = choice(exact[0]);
    if (id && current.name !== name)
      throw Object.assign(
        Error('The selected supplier changed. Review the supplier before continuing.'),
        { code: 'SUPPLIER_SELECTION' }
      );
    return current;
  }
  let matches = exact;
  // Partial names can suggest candidates but never resolve an order automatically.
  if (!chooseSupplier && !id && !exact.length && suggest && name.length >= 3 && name.length <= 80) {
    const prefix = new RegExp('^' + name.replace(/[.*+?^$()|[\]\\]/g, '\\$&'), 'i');
    matches = await find({ $or: [{ name: prefix }, { company_name: prefix }] });
  }
  const candidates = matches.map(choice);
  const usable =
    suggest &&
    !id &&
    candidates.length > 0 &&
    candidates.length <= 12 &&
    candidates.every((c) => typeof c.name === 'string' && c.name.trim() && c.name.length <= 160) &&
    new Set(candidates.map((c) => c.name.trim().toLowerCase())).size === candidates.length;
  const code = 'SUPPLIER_SELECTION';
  if (selection) {
    const current =
      usable && candidates.find((c) => c.id === selection.id && c.name === selection.name);
    if (current) return current;
    if (usable)
      throw Object.assign(
        Error('That supplier selection changed. Choose again from the current matches.'),
        {
          code,
          picker: { version: 1, choices: candidates },
        }
      );
    throw Object.assign(
      Error('That supplier selection changed. Start the purchase again to check the supplier.'),
      { code }
    );
  }
  if (chooseSupplier)
    throw Object.assign(
      Error(
        usable
          ? 'Which supplier should I use? Choose one or enter the full supplier name.'
          : 'Which supplier should I use? Enter the full supplier name for this outlet.'
      ),
      {
        code,
        ...(usable ? { picker: { version: 1, choices: candidates } } : {}),
      }
    );
  const reason = exact.length
    ? 'Several suppliers match ' + name + '.'
    : 'No active supplier matches ' + name + ' in this outlet.';
  if (usable)
    throw Object.assign(Error(reason + ' Choose a supplier to continue.'), {
      code,
      picker: { version: 1, choices: candidates },
    });
  throw Object.assign(
    Error(reason + ' Check the full company name on a new purchase order request.'),
    { code }
  );
}

async function pickerSupplier(model, value) {
  if (
    !value ||
    typeof value.id !== 'string' ||
    !/^[a-f0-9]{24}$/.test(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 160
  )
    throw Object.assign(Error('Choose the supplier again.'), { statusCode: 400 });
  try {
    return await orderSupplier(model, { id: value.id, name: value.name });
  } catch (error) {
    if (error.code !== 'SUPPLIER_SELECTION') throw error;
    throw Object.assign(Error('The supplier changed. Start the purchase again.'), {
      statusCode: 409,
    });
  }
}

async function startSupplierOrder(model, supplier, preferences, options) {
  const data = { intent: 'purchase_line', link: '#/receivings/new' };
  try {
    if (supplier.chooseSupplier && !preferences.store_conversations)
      return {
        ...data,
        answer:
          'Chat history is off. Include the supplier, items, quantities and costs in one message, for example “Buy 2 x SKU @ 10 from Acme”.',
      };
    data.pending_supplier = await orderSupplier(model, supplier, options);
    const name = data.pending_supplier.name;
    data.answer = preferences.store_conversations
      ? 'Which items and quantities should I order from ' +
        name +
        '? Include the unit cost if you know it.'
      : 'Chat history is off. Include the lines and supplier together, for example “Buy 2 x SKU @ 10 from ' +
        name +
        '”.';
    return data;
  } catch (error) {
    if (error.code !== 'SUPPLIER_SELECTION') throw error;
    return {
      ...data,
      answer: error.message,
      ...(error.picker ? { supplier_picker: error.picker } : {}),
      ...(preferences.store_conversations ? { awaiting_supplier: true } : {}),
    };
  }
}

async function purchaseLines(req, text) {
  const { chatLines } = require('./ai-assist-order-lines');
  const { parse } = require('./ask-posnic-sale-draft.service');
  const amount = String.raw`(?:rs\.?|inr|₹|\$)?\s*(\d{1,8}(?:\.\d{1,2})?)(?:\s*(each|per unit))?`;
  const priced = new RegExp('\\s+(?:@\\s*|at\\s+)' + amount + '$', 'i');
  // Split a priced clause only after its cost. Catalog names may contain "and".
  const boundary = new RegExp(
    '(\\s+(?:@\\s*|at\\s+)' + amount + ')(?:,\\s*(?:and\\s+)?|\\s+and\\s+)',
    'gi'
  );
  const clauses = text.replace(boundary, '$1\n').split('\n');
  const lines = [];
  for (const clause of clauses) {
    const price = priced.exec(clause);
    const description = price ? clause.slice(0, price.index) : clause;
    const rows = parse(await chatLines(req, description, { deferChoices: true }));
    if (rows.length > 1 && price && !price[2])
      throw Error(
        'Give a unit cost for each product, or say “each” if the same cost applies to all products.'
      );
    for (const row of rows)
      lines.push({ qty: row.qty, item: row.query, cost: price ? Number(price[1]) : null });
  }
  if (lines.length > 30) throw Error('Enter up to 30 purchase lines.');
  return lines;
}

function expiryFilter(text) {
  if (require('./assist-directory').expiryDirections(text)) return null;
  if (
    !/\b(expiring|expired|expiry|expires?|expiration|best[ -]before|use[ -]by)\b/i.test(text) ||
    !/\b(items?|products?|inventory|stock|skus?)\b/i.test(text) ||
    /\b(?:set|update|edit|delete|how to|how do|change|disable|enable)\b/i.test(text)
  )
    return null;
  const days = /\b(\d+)\s+days?\b/i.exec(text);
  if (days && Number(days[1]) > 365) return null;
  const calendar = /\b(this|next|last) (month|week)\b/i.exec(text);
  const expired = /\bexpired\b/i.test(text);
  if (calendar) {
    const [, when, unit] = calendar.map((value) => value.toLowerCase());
    return {
      status: expired || when === 'last' ? 'expired' : 'upcoming',
      period: when === 'this' && unit === 'week' ? 'week' : when + '_' + unit,
    };
  }
  const day = /\b(yesterday|tomorrow|today)\b/i.exec(text)?.[1].toLowerCase();
  if (day) return { status: day === 'yesterday' ? 'expired' : 'all', period: day };
  if (days && (expired || /\b(?:past|last)\b/i.test(text)))
    return { status: 'expired', period: 'past_days', days: Number(days[1]) };
  if (expired) return { status: 'expired', period: 'all' };
  return {
    status: 'upcoming',
    period: 'window',
    days: Number(days?.[1] ?? 30),
  };
}

function expiryFollowup(question) {
  const period =
    /^(?:(?:and|what about|how about|show me|for)\s+)*(today|tomorrow|yesterday|(?:last|this|next) (?:week|month)|(?:last|past|next) \d+ days?)[?.!]*$/i.exec(
      question.trim()
    );
  return period ? expiryFilter('items expiring ' + period[1]) : null;
}

function canReadExpiry(req, preferences) {
  return (
    require('./ask-posnic-platform.service').capabilityAllowed(preferences, 'insights', req.user) &&
    require('./ai-assist-operator').allowed(req.user, 'item', 'read')
  );
}

async function expiryAnswer(req, preferences, expiry) {
  if (!canReadExpiry(req, preferences))
    throw Object.assign(new Error('Item read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const platform = require('./ask-posnic-platform.service');
  const report = await require('../services/item-expiry-reminders').report({
    db: req.db,
    user: req.user,
    tenantContext: req.tenantContext,
    query: expiry,
  });
  const from = report.from || (expiry.status === 'upcoming' ? report.today : null);
  const yesterday = require('moment-timezone')
    .utc(report.today)
    .subtract(1, 'day')
    .format('YYYY-MM-DD');
  const through =
    expiry.status === 'expired' && report.through > yesterday ? yesterday : report.through;
  const range =
    from && from === through
      ? 'on ' + from
      : from
        ? 'from ' + from + ' through ' + through
        : 'before ' + report.today;
  const count = report.total;
  const summary = count
    ? count +
      ' in-stock ' +
      (count === 1 ? 'item has' : 'items have') +
      ' recorded expiry dates ' +
      range +
      '.'
    : 'No in-stock items have recorded expiry dates ' + range + '.';
  const lines = report.rows.map(
    (row) => row.name + ' · ' + row.quantity + ' on hand · ' + row.expiryDate
  );
  return {
    intent: 'expiry_report',
    expiry_query: expiry,
    ...(!from || from <= through
      ? { link: '#/expiryreport/range/' + (from || 'any') + '/' + through }
      : {}),
    scope: { ...platform.scope(req), from, through, timezone: report.timezone },
    answer: [summary, ...lines].join('\n'),
    ...(count
      ? {
          summary,
          presentation: {
            version: 1,
            title: 'Stock by expiry date',
            paginate: true,
            stats: [
              ['In-stock items', count],
              ['Earliest expiry', report.rows[0].expiryDate],
            ],
            columns: ['Item', 'SKU', 'On hand', 'Expiry date'],
            rows: report.rows.map((row) => [
              row.name || 'Unnamed item',
              row.sku,
              row.quantity,
              row.expiryDate,
            ]),
            ...(count > lines.length
              ? {
                  note:
                    'Showing ' +
                    lines.length +
                    ' of ' +
                    count +
                    ' items. Open the expiry report for the full list.',
                }
              : {}),
          },
        }
      : {}),
  };
}

module.exports = {
  purchaseCurrency,
  costMatchesCurrency,
  unitCost,
  purchaseLine,
  supplierOrder,
  supplierReply,
  orderSupplier,
  pickerSupplier,
  startSupplierOrder,
  purchaseLines,
  expiryFilter,
  expiryFollowup,
  canReadExpiry,
  expiryAnswer,
};
