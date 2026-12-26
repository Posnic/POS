'use strict';

const { purchaseScope, purchaseProductScope } = require('./purchase-visibility');
const BaseModel = require('../models/base.model');
const { canRead } = require('./ai-assist-stock-received');
const { allowed } = require('./ai-assist-operator');
const platform = require('./ask-posnic-platform.service');

const returns = require('../models/receiving-return.model');
const money = require('../utils/currency');
const { quantity } = require('./business-stock-facts');

const { ObjectId } = require('mongodb');
const { chatLines, startsWithQuantity } = require('./ai-assist-order-lines');
const { parse } = require('./ask-posnic-sale-draft.service');

// Parse the purchase target independently of the item list. Keep product
// names intact for matching against delivered lines, including local labels.
function purchasePhrase(question) {
  const text = question
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[.?!।]+$/u, '');
  const first =
    /^(?:from|on) ((?:(?:the|my|our) )?(?:last|latest|most recent) (?:purchase(?: receipt)?|supplier delivery)),? (?:please )?(?:send back|return) (.+)$/i.exec(
      text
    );
  if (first) return 'Return ' + first[2] + ' from ' + first[1];
  const spanish =
    /^(?:devolver|devuelve|devuélvele al proveedor) (.+) de (?:la )?(?:última|ultima|anterior) compra$/iu.exec(
      text
    );
  if (spanish) {
    const counts = {
      un: 1,
      uno: 1,
      una: 1,
      dos: 2,
      tres: 3,
      cuatro: 4,
      cinco: 5,
      seis: 6,
      siete: 7,
      ocho: 8,
      nueve: 9,
      diez: 10,
    };
    const goods = spanish[1].replace(
      /^(un|uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez) /i,
      (_, value) => counts[value.toLowerCase()] + ' '
    );
    return 'Return ' + goods + ' from the latest purchase';
  }
  const local = [
    /^(?:पिछली|आखिरी|अंतिम) खरीद से (.+) वापस (?:करें|करो|भेजें|भेजो)$/u,
    /^(?:கடைசி|முந்தைய) கொள்முதலில் இருந்து (.+) (?:திருப்பி|திரும்ப) (?:அனுப்பவும்|அனுப்பு|கொடுக்கவும்)$/u,
  ];
  for (const pattern of local) {
    const match = pattern.exec(text);
    if (match) return 'Return ' + match[1] + ' from the latest purchase';
  }
  return text;
}

function requestDetails(question) {
  const match =
    /^(?:please\s+)?(?:(?:i (?:want|need) to|can you|could you)\s+)?(?:return|send back)\s+(?:(.+?)\s+(?:from|on)\s+)?(?:(all)\s+)?(?:(?:the|my|our)\s+)?(?:(?:last|latest|most recent)\s+(?:purchase(?: receipt)?|supplier delivery)|(?:purchase(?: receipt)?|supplier delivery)\s+(?:(?:no\.?|number|id)\s+)?#?([\w][\w./-]{0,78}[\w-]|[\w]))(?:\s+to (?:the |my )?supplier)?[?.!]*$/i.exec(
      purchasePhrase(question)
    );
  if (!match) return null;
  const description = match[1];
  return {
    reference: match[3],
    all: (!description && Boolean(match[2])) || /^all(?: items| goods)?$/i.test(description || ''),
    description,
  };
}

async function receiptTranslations(req, items) {
  const ids = items.map((item) => String(item.item_id)).filter((id) => ObjectId.isValid(id));
  if (!ids.length) return new Map();
  const db = await BaseModel.getDb();
  const rows = await db
    .collection('items')
    .find(
      {
        ...(await purchaseProductScope(req.tenantContext)),
        _id: { $in: ids.map((id) => new ObjectId(id)) },
      },
      { projection: { 'translations.name': 1 } }
    )
    .toArray();
  return new Map(
    rows.map((row) => [
      String(row._id),
      Array.isArray(row.translations)
        ? row.translations
            .map((value) => value?.name)
            .filter((name) => typeof name === 'string' && name.trim())
        : [],
    ])
  );
}

function candidates(items, query, translations, exactOnly = false) {
  const norm = (text) =>
    String(text ?? '')
      .trim()
      .toLowerCase();
  const key = norm(query);
  if (!key) return [];
  const exact = items.filter((item) =>
    [
      item.item_id,
      item.item_name,
      item.item_sku,
      item.barcode_id,
      ...(translations.get(String(item.item_id)) || []),
    ].some((value) => norm(value) === key)
  );
  if (exact.length || exactOnly) return exact;
  return items.filter((item) => norm(item.item_name).includes(key));
}

async function prepareReturn(req, request, receipt, preferences, data) {
  const name = receipt.receiving_id || String(receipt._id);
  const status = receipt.receiving_status;
  const currency = money.snapshot(receipt);
  const lines = [],
    rows = [],
    credits = [];
  let totalMinor = 0;
  // Confirmation requires a unique original row per product. Never offer
  // an unpostable credit or apply the requested quantity to multiple lines.
  const ids = receipt.items.map((item) => String(item.item_id));
  if (new Set(ids).size !== ids.length) {
    data.answer =
      'A product appears more than once on purchase ' +
      name +
      '. Review the individual lines in Purchases.';
    return;
  }
  const translations = request.all ? new Map() : await receiptTranslations(req, receipt.items);
  const revision = returns.reviewRevision(receipt);
  if ((request.parts || request.selectedPurchase) && request.revision !== revision) {
    data.answer =
      'Purchase ' +
      name +
      ' changed while you were choosing items. Review the current quantities and prices before starting again.';
    return;
  }
  let parts = request.parts;
  if (!request.all && !parts) {
    try {
      const lookupItem = (text) => {
        const matches = candidates(receipt.items, text, translations, true);
        return matches.length ? { _id: matches.length === 1 ? matches[0].item_id : text } : null;
      };
      parts = parse(await chatLines(req, request.description, { lookupItem }));
    } catch (error) {
      data.answer = error.message;
      return;
    }
  }
  // Preserve every candidate set across turns. A renamed translation must
  // never redirect another line of an already reviewed basket.
  const matches = (parts || []).map((part) => candidates(receipt.items, part.query, translations));
  // The receipt can retain a hidden product name. Avoid exposing it in
  // choices or quantity errors, and never silently select another match.
  if (matches.some((group) => group.some((item) => !translations.has(String(item.item_id))))) {
    data.answer =
      'A selected purchase item is unavailable at this outlet. Check the purchase before returning stock.';
    return;
  }
  const choices = matches.map((group) => group.map((item) => String(item.item_id)));
  if (request.parts && JSON.stringify(choices) !== JSON.stringify(request.choices)) {
    data.answer =
      'Item matches changed on purchase ' +
      name +
      '. Start the return again to check the products.';
    return;
  }
  const selected = new Map();
  for (const [index, part] of (parts || []).entries()) {
    const found = part.selectedId
      ? matches[index].filter((row) => String(row.item_id) === part.selectedId)
      : matches[index];
    if (found.length !== 1) {
      if (!found.length)
        data.answer =
          'No item matches “' +
          part.query +
          '” on purchase ' +
          name +
          '. Open the receipt to check its lines.';
      else if (!preferences.store_conversations) {
        data.answer =
          'Several lines match “' +
          part.query +
          '” on purchase ' +
          name +
          '. Choose the item in the purchase form.';
      } else {
        data.answer = 'Which ' + part.query + ' on purchase ' + name + ' should be returned?';
        const options = found.map((item) => ({
          id: String(item.item_id),
          label: 'Choose ' + item.item_name,
        }));
        for (const option of options) {
          if (
            found.filter(
              (item) => ('Choose ' + item.item_name).toLowerCase() === option.label.toLowerCase()
            ).length > 1
          )
            option.label += ' (' + option.id + ')';
        }
        data.suggestions = options.map((option) => option.label);
        data.purchase_return_choice = {
          receipt: String(receipt._id),
          revision,
          choices,
          parts,
          index,
          options,
        };
      }
      return;
    }
    const id = String(found[0].item_id);
    selected.set(id, (selected.get(id) || 0) + quantity(part.qty));
  }
  for (const item of receipt.items) {
    const id = String(item.item_id);
    if (!request.all && !selected.has(id)) continue;
    const ordered = quantity(item.item_quantity);
    const available = Math.min(
      ordered,
      quantity(item.qty_received ?? (status === 'Partial' ? 0 : item.item_quantity))
    );
    const delivered = request.all ? available : selected.get(id);
    if (delivered > available) {
      data.answer =
        'Only ' +
        available / 1000 +
        ' of ' +
        item.item_name +
        ' is available to return on purchase ' +
        name +
        '.';
      return;
    }
    if (!delivered) continue;
    const credit = returns.allocate(returns.lineGross(item), delivered, ordered, currency).returned;
    credits.push(money.toMinor(credit, currency));
    totalMinor += credits.at(-1);
    lines.push({
      item_id: String(item.item_id),
      return_quantity: delivered / 1000,
      item_quantity: (ordered - delivered) / 1000,
    });
    rows.push([
      item.item_name || String(item.item_id),
      delivered / 1000,
      credit.toFixed(currency.currencyDigits),
    ]);
  }
  if (lines.length) {
    const db = await BaseModel.getDb();
    const selectedIds = lines
      .map((line) => line.item_id)
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const count = await db.collection('items').countDocuments({
      ...(await purchaseProductScope(req.tenantContext)),
      _id: { $in: selectedIds },
    });
    if (count !== lines.length) {
      data.answer =
        'A selected purchase item is unavailable at this outlet. Check the purchase before returning stock.';
      return;
    }
    const format = (minor) => (minor / currency.factor).toFixed(currency.currencyDigits);
    const stats = [['Total return credit', format(totalMinor)]];
    const due = returns.dueFields(receipt)[0];
    let split = null;
    if (due || String(receipt.payment_status).toLowerCase() === 'paid') {
      const outstanding = due ? Math.max(0, money.toMinor(receipt[due], currency)) : 0;
      const applied = Math.min(totalMinor, outstanding);
      split = { applied, excess: totalMinor - applied };
      stats.push(
        ['Applied to balance', format(applied)],
        ['Excess credit', format(split.excess)],
        ['Remaining due', format(outstanding - applied)]
      );
    }
    const unit = currency.currencyCode || currency.currencySymbol;
    const expected = { digits: currency.currencyDigits, unit, credits, split };
    data.presentation = {
      version: 1,
      title: 'Return purchase ' + name + (unit ? ' · ' + unit : ''),
      stats,
      columns: ['Item', 'Return quantity', 'Return amount'],
      rows,
    };
    const reference =
      receipt.receiving_number && receipt.receiving_number !== name
        ? ' (' + receipt.receiving_number + ')'
        : '';
    data.answer =
      'Confirm the goods going back to ' +
      (receipt.supplier_name || 'the supplier') +
      ' for purchase ' +
      name +
      reference +
      '.';
    const review = { answer: data.answer, presentation: data.presentation };
    const draft = await platform.createDraft(req, 'purchase_return', {
      id: String(receipt._id),
      revision,
      lines,
      expected,
      review,
    });
    data.purchase_action_id = draft.id;
    data.purchase_return_token = draft.token;
  }
}

async function latestReturnCandidate(req, preferences) {
  if (
    !canRead(req) ||
    !allowed(req.user, 'receiving', 'write') ||
    !platform.capabilityAllowed(preferences, 'actions', req.user)
  )
    return null;
  const db = await BaseModel.getDb();
  const row = await db.collection('receivings').findOne(await purchaseScope(req.tenantContext), {
    sort: { date: -1, _id: -1 },
    projection: { _id: 1, receiving_id: 1, receiving_number: 1 },
  });
  return row ? { id: String(row._id), number: row.receiving_id || row.receiving_number } : null;
}

async function review(req, question, preferences, request) {
  if (
    !canRead(req) ||
    !allowed(req.user, 'receiving', 'write') ||
    !platform.capabilityAllowed(preferences, 'actions', req.user)
  )
    throw Object.assign(
      new Error('Purchase read and write access and AI Assist actions are required.'),
      { statusCode: 403 }
    );
  const { branchId } = req.tenantContext;
  const db = await BaseModel.getDb();
  const filter = await purchaseScope(req.tenantContext);
  if (request.receipt) filter._id = new ObjectId(request.receipt);
  const purchases = db.collection('receivings');
  if (request.choosePurchase) {
    // A supplier return needs a source document. Offer recent purchases without
    // targeting one by default or assuming the entire delivery is being returned.
    const candidates = await purchases
      .find(
        {
          ...filter,
          receiving_status: { $in: ['Received', 'Partial', 'PartialReturn'] },
          stock_movement_pending: { $exists: false },
        },
        { projection: { receiving_id: 1, receiving_number: 1 } }
      )
      .sort({ date: -1, _id: -1 })
      .limit(3)
      .toArray();
    const refs = candidates
      .map((row) => row.receiving_id || row.receiving_number)
      .filter((ref) => typeof ref === 'string' && /^[\w][\w./-]{0,78}[\w-]$/.test(ref));
    const data = {
      intent: 'purchase_return_review',
      link: '#/receivings',
      answer:
        'Which purchase are you returning to the supplier?\n' +
        (refs.length
          ? 'Choose a purchase below or type its receipt number.'
          : 'Enter the purchase receipt number.'),
      suggestions: [...new Set(refs)].map((ref) => 'Return purchase ' + ref),
      pending_supplier_receipt: String(branchId),
    };
    data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    if (data.conversation_id)
      await platform.saveMessage(req, data.conversation_id, 'assistant', {
        ...data,
        ...(request.description && { pending_return_items: request.description }),
      });
    return data;
  }
  let receipt;
  if (request.reference) {
    // Never substitute the newest purchase for a missing or ambiguous number.
    filter.$or = [{ receiving_id: request.reference }, { receiving_number: request.reference }];
    const matches = await purchases
      .find(filter, { projection: returns.reviewProjection })
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (matches.length === 1) receipt = matches[0];
  } else {
    receipt = await purchases.findOne(filter, {
      sort: { date: -1, _id: -1 },
      projection: returns.reviewProjection,
    });
  }
  const data = {
    intent: 'purchase_return_review',
    link: '#/receivings',
    answer: request.receipt
      ? 'The selected purchase is no longer available in this outlet.'
      : 'There are no purchase receipts in this outlet.',
  };
  if (request.reference && !receipt)
    data.answer =
      'I could not identify a single purchase for ' +
      request.reference +
      ' in this outlet. Check the number in Purchases.';
  if (receipt) {
    const name = receipt.receiving_id || String(receipt._id);
    const status = receipt.receiving_status;
    const eligible =
      ['Received', 'Partial', 'PartialReturn'].includes(status) &&
      !receipt.stock_movement_pending &&
      receipt.items?.some(
        (line) =>
          Number(line.item_quantity) > 0 &&
          Number(line.qty_received ?? (status === 'Partial' ? 0 : line.item_quantity)) > 0
      );
    if (eligible) {
      data.link = '#/receivings/' + receipt._id + '/return';
      data.answer =
        'Review the return for purchase ' +
        name +
        '. Select the delivered quantities going back to the supplier, then confirm in the purchase form.';
      if (
        (request.all || request.description || request.parts) &&
        preferences.allowed_actions?.includes('purchase_return')
      ) {
        await prepareReturn(req, request, receipt, preferences, data);
      } else if (preferences.allowed_actions?.includes('purchase_return')) {
        data.supplier_return_source = {
          receipt: String(receipt._id),
          branch: String(branchId),
          revision: returns.reviewRevision(receipt),
        };
        data.answer =
          'Purchase ' + name + ' · What are you returning?\nEnter the quantity and item name.';
        data.suggestions = ['Return all delivered items to supplier'];
      }
    } else if (receipt.stock_movement_pending) {
      const movement = receipt.stock_movement_pending;
      const returning = movement.action === 'return';
      const count = returning && Array.isArray(movement.lines) ? movement.lines.length : 0;
      const detail = count
        ? ' (' + count + ' requested ' + (count === 1 ? 'line' : 'lines') + ')'
        : '';
      data.answer =
        'Purchase ' +
        name +
        ' has an unfinished ' +
        (returning ? 'supplier return' : 'stock movement') +
        detail +
        '. Do not retry or record a payment. Compare the original receipt with the physical stock and stock log.' +
        (returning
          ? ' Check the supplier credit before resuming. Stock may have changed even if a log entry is missing.'
          : '');
    } else {
      data.answer =
        'Purchase ' +
        name +
        ' (' +
        (status || 'unknown status') +
        ') has no goods available for return right now.';
    }
  }
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const { purchase_return_token, ...history } = data;
  if (receipt?.supplier_name && data.link === '#/receivings/' + receipt._id + '/return') {
    history.supplier_balance_source = {
      receipt: String(receipt._id),
      name: receipt.supplier_name,
      key: String(receipt.supplier_id || ''),
      branch: String(branchId),
    };
  }
  await platform.saveMessage(req, data.conversation_id, 'assistant', history);
  return data;
}

function intake(text) {
  return (
    /^(?:(?:please|can you|could you|i want to|i need to) )*(?:(?:process|make|start|record|create|prepare|open|handle) )?(?:(?:a|the|my|our|new) )*(?:supplier|vendor|purchase) returns?$/i.test(
      text
    ) ||
    /^(?:please )?(?:return|send back) (?:goods|items|products|stock) to (?:the |a |my )?(?:supplier|vendor)$/i.test(
      text
    )
  );
}

function guidance(question, community) {
  const text = purchasePhrase(question);
  const how = /^(?:how (?:do i|can i|to)|where (?:do i|can i)) /i;
  if (!community && !how.test(text)) return null;
  const task = text.replace(how, '');
  if (
    !intake(task) &&
    !/^return (?:a |the |my )?purchase$/i.test(task) &&
    !requestDetails(task) &&
    !/^(?:return|send back) .+ to (?:the |a |my )?(?:supplier|vendor)$/i.test(task)
  )
    return null;
  return 'In Purchases, open the receipt and choose More → Return items.\nCheck the quantities and credit before confirming.';
}

async function resolveRequest(req, question) {
  const text = purchasePhrase(question);
  if (intake(text)) return { choosePurchase: true };
  const explicit = requestDetails(question);
  const bare = /^[\w][\w./-]{0,79}$/.test(text) && /\d/.test(text);
  if (
    req.body.conversation_id &&
    (bare ||
      (explicit?.reference && !explicit.description && !explicit.all) ||
      /^(?:purchase(?: receipt)? |supplier delivery |#)/i.test(text))
  ) {
    const previous = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    if (
      previous?.intent === 'purchase_return_review' &&
      previous.pending_supplier_receipt === String(req.tenantContext.branchId)
    ) {
      const target =
        explicit ||
        requestDetails((bare || text.startsWith('#') ? 'Return purchase ' : 'Return ') + text);
      if (target?.reference) return { ...target, description: previous.pending_return_items };
    }
  }
  if (explicit) return explicit;
  const supplierItems =
    /^(?:please )?(?:return|send back) (.+) to (?:the |my |a )?(?:supplier|vendor)$/i.exec(
      text
    )?.[1];
  if (!supplierItems && !req.body.conversation_id) return null;
  const full =
    /^(?:return|send back) all(?: delivered)? (?:items|goods) to (?:the )?supplier$/i.test(text);
  const description =
    supplierItems || text.replace(/^(?:(?:please )?(?:return|send back) )?(?:just |only )?/i, '');
  const partial =
    startsWithQuantity(description) &&
    !/\b(?:from|on|sales?|bills?|invoices?|customers?|purchases?|receipts?|refunds?|instead|except|sell|buy|cash|payment|discount)\b/i.test(
      text
    );
  if (req.body.conversation_id && (full || partial)) {
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    const source = prior?.supplier_return_source;
    if (
      prior?.intent === 'purchase_return_review' &&
      source?.branch === String(req.tenantContext.branchId) &&
      /^[a-f0-9]{24}$/i.test(source.receipt) &&
      source.revision
    )
      return {
        receipt: source.receipt,
        revision: source.revision,
        selectedPurchase: true,
        all: full,
        description: partial ? description : undefined,
      };
  }
  if (supplierItems && partial) return { choosePurchase: true, description };
  if (!/^choose /i.test(question)) return null;
  const previous = await platform.previousAnswer(req, req.body.conversation_id);
  const choice = previous?.purchase_return_choice;
  const option = choice?.options.find((row) => row.label.toLowerCase() === question.toLowerCase());
  if (!option) return null;
  return {
    receipt: choice.receipt,
    revision: choice.revision,
    choices: choice.choices,
    parts: choice.parts.map((part, i) =>
      i === choice.index ? { ...part, selectedId: option.id } : part
    ),
  };
}

module.exports = { guidance, resolveRequest, review, latestReturnCandidate };
