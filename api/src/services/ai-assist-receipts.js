'use strict';
const { recordedSales, receiptSessionDates } = require('./ai-assist-recorded-sales');
const { ObjectId } = require('mongodb');
const Base = require('../models/base.model');
const access = require('./ai-assist-access');
const platform = require('./ask-posnic-platform.service');
const retention = require('./ask-posnic-retention.service');
const { allowed } = require('./ai-assist-operator');

const returnSelection = require('./ai-assist-return-selection');
const refundVersion = require('../utils/refund-version');
const selectedProjection = {
  ...refundVersion.projection,
  items_return: { $size: { $ifNull: ['$items_return', []] } },
};
// Recognise complete receipt scope before interpreting a phrase as a product.
// Leave exceptions, mixed operations and unrecognised qualifiers to review.
function wholeReceipt(question) {
  const text = question
    .trim()
    .replace(/[.!?।]+$/u, '')
    .replace(/\s+/gu, ' ')
    .replace(/^(?:(?:please|can you|could you|i want to|i need to|कृपया|தயவுசெய்து),? )+/iu, '')
    .replace(/,? please$/i, '');
  // Normalize only a complete restatement of the full purchase. A partial
  // refund, exception or change of action must keep its original scope.
  const purchase =
    /^(?:i need |i want |issue )?(?:a )?full refund for (the|my) (?:last|latest|most recent) (?:checkout|bill|receipt)['’]s (?:entire|whole) purchase$/i.exec(
      text
    );
  if (purchase)
    return /^my$/i.test(purchase[1]) ? { field: 'return', mine: true } : { field: 'return' };
  // Require a single complete receipt and an explicit return action.
  // A qualifier after the receipt (e.g. "except milk") must never select all lines.
  const scope =
    /^(?:(?:can i (?:get|have)|i(?:'d| would) like|i want|i need|give me|issue|process) )?(?:(?:a )?full (?:refund|return) (?:for|on|of) |(?:refund|return|take back) )(?:(the|my) )?(?:(?:entire|whole) )?(?:last|latest|previous|most recent) (?:checkout|transaction|sale|bill|receipt|invoice)(?: in full)?$/i.exec(
      text
    );
  if (scope) return /^my$/i.test(scope[1]) ? { field: 'return', mine: true } : { field: 'return' };
  const full =
    /^(?:refund|return|take back|give me a refund for) (?:all|everything|all (?:the )?(?:items|goods|products)) (?:from|on|against|for|in) (?:(?:the|my) )?(?:(last|latest|previous|most recent|this|that) (?:sale|checkout|transaction|bill|receipt|invoice)|(?:receipt|invoice|bill) #?([\w./-]*\d[\w./-]*))(?:(?:\.{3}|…|,)? (?:yeah, )?for a (?:full )?refund| in full)?$/i.exec(
      text
    );
  if (full) {
    if (full[2]) return { field: 'return', number: full[2], selectAll: true };
    if (/^(this|that)$/i.test(full[1]))
      return { field: 'return', current: true, receiptTopic: true };
    return /\bmy\b/i.test(text) ? { field: 'return', mine: true } : { field: 'return' };
  }
  const hindi =
    /^(?:पिछले|आखिरी|लेटेस्ट|अंतिम|सबसे हालिया) (?:बिल|चेकआउट|लेनदेन|रसीद) (?:से|के|का|की) (?:सारे|सभी|पूरा) (?:सामान|सामानों|आइटम|पैसे) (?:को )?(?:रिफंड के लिए )?(?:वापस|रिफंड) (?:करें|कर दो|करना है|करने हैं|चाहिए)$/u;
  const tamil =
    /^(?:கடைசி|சமீபத்திய|முந்தைய) (?:பில்லில்|ரசீதில்|விற்பனையில்|செக் ?அவுட்டில்) (?:(?:உள்ள|இருந்த) )?(?:அனைத்து|எல்லா) (?:பொருட்களையும்|பொருள்களையும்) (?:ரீஃபண்ட் செய்ய வேண்டும்|திருப்பித் தர வேண்டும்|திருப்பி கொடுக்க வேண்டும்|திரும்பப் பெறவும்|திருப்பி எடுக்கவும்)$/u;
  if (hindi.test(text) || tamil.test(text)) return { field: 'return' };
}

const receiptRequest = require('./ai-assist-receipt-request');
// Carry only the requested goods and scope into a new, permission-checked
// lookup. A receipt correction is never approval of an earlier review.
function awaitRefundReceipt(result, ref) {
  result.awaiting_refund_receipt = true;
  if (ref.requested) result.pending_return_items = ref.requested;
  if (ref.damage) result.pending_return_damage = true;
  if (ref.mine) result.pending_return_mine = true;
  if (ref.chooseOnly) result.pending_return_picker = true;
}

async function refundReceiptReply(req, question, parsed) {
  const text = question
    .trim()
    .replace(/[!?.,]$/, '')
    .trim();
  // A remainder belongs to the last return conversation, never to the
  // newest sale or a receipt that happens to be open on the device.
  const remainder =
    /^(?:please )?(?:return|refund|take back) (?:the )?(?:rest(?: of (?:them|it|the items))?|remaining (?:items|units|products)|(?:remaining )?balance)(?: please)?$/i.test(
      text
    );
  const more =
    /^(?:please )?(?:return|refund|take back) (.+?) more(?: of them)?(?: please)?$/i.exec(text);
  const qty = more && require('./ai-assist-order-lines').standaloneQuantity(more[1].toLowerCase());
  if ((remainder || qty > 0) && !req.body.checkout_draft && !req.body.cart_review) {
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    if (
      ['sale_return', 'return_status'].includes(prior?.intent) &&
      /^[a-f\d]{24}$/i.test(prior.receipt_context || '') &&
      (!req.body.receipt_context || req.body.receipt_context === prior.receipt_context) &&
      !prior.refund_request?.damage &&
      (remainder || prior.intent === 'return_status')
    ) {
      return {
        field: 'return',
        id: prior.receipt_context,
        afterReturn: true,
        ...(remainder ? { selectAll: true } : { requested: qty + ' of them' }),
      };
    }
  }
  const latest =
    /^(?:(?:return|refund)\s+)?(?:(the|my)\s+)?(?:latest|last|most recent)(?:\s+(?:one|sale|bill|receipt|invoice|transaction|checkout))?(?:,?\s+please)?$/i.exec(
      text
    );
  if (parsed && (!latest || parsed.field !== 'return')) return parsed;
  const supplied =
    !latest &&
    /^(?:(?:i meant|sorry,?|actually,?)\s+)?(?:(?:receipt|bill|invoice)(?:\s+(?:number|no\.?))?(?:\s*[:#]\s*|\s+#?)([\w./-]{1,100})|#?((?=[\w./-]*[\d-])[\w./-]{1,100}))$/i.exec(
      question.trim().replace(/[!?,]$/, '')
    );
  if (!latest && !supplied) return parsed;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (!previous?.awaiting_refund_receipt) return parsed;
  return {
    field: 'return',
    ...(supplied ? { number: supplied[1] || supplied[2] } : {}),
    ...(previous.pending_return_mine || /^my$/i.test(latest?.[1]) ? { mine: true } : {}),
    ...(previous.pending_return_damage ? { damage: true } : {}),
    ...(previous.pending_return_picker ? { chooseOnly: true } : {}),
    requested: previous.pending_return_items,
  };
}

function reference(question) {
  // Print chronology and sale chronology can disagree after a reprint.
  const printed = require('./ai-assist-receipt-language').printedReturn(question);
  if (printed) return printed;
  const timed = require('./ai-assist-receipt-window').parse(question);
  if (timed) return timed;
  const localized = require('./ai-assist-receipt-language').operation(question);
  if (localized === 'clarifyVoid')
    return { field: 'return', clarifyOperation: true, language: 'es' };
  if (localized === 'editor') return { field: 'editor' };
  // An explicitly scoped whole-bill review takes precedence over a generic
  // return form. The normal receipt permissions and confirmation still apply.
  if (localized === 'refund') return { field: 'return', selectAll: true };
  const operation = receiptRequest.parse(question);
  if (operation) return operation;
  if (returnSelection.localizedWholeReturn(question)) return { field: 'return', selectAll: true };
  const whole = wholeReceipt(question);
  if (whole) return whole;
  if (
    /\b(?:cancel|void)\b/i.test(question) &&
    /\b(?:refund|return|money back)\b/i.test(question) &&
    /\b(?:latest|most recent|previous|last) (?:checkout|sale|invoice|transaction|receipt|bill)\b/i.test(
      question
    ) &&
    !/\b(?:supplier|vendor|purchase|subscription|how|why|policy|report|already|not|never)\b/i.test(
      question
    )
  )
    return { field: 'return', clarifyOperation: true };
  const partial = returnSelection.parse(question);
  if (partial) return partial;
  const command = question.trim().replace(/[.!?]$/, '');
  const request = command
    .toLowerCase()
    .replace(/^(?:(?:please|can you|could you|i want(?: to)?|i need(?: to)?)\s+)*/, '');
  if (
    /^(?:(?:process|issue|start|make|do)\s+)?(?:a\s+)?(?:return|refund)(?:\s+and\s+(?:issue|process)\s+(?:a\s+)?refund)?$/.test(
      request
    )
  )
    return { field: 'return', current: true };
  const refundPrint = request.match(
    /^(?:print|reprint)\s+(?:(?:the|my)\s+)?(?:(last|latest|most recent|this|that)\s+)?(?:refund|return)(?:\s+(?:receipt|slip))?(?:\s+#?([\w./-]+))?$/
  );
  if (refundPrint)
    return {
      field: 'refund_print',
      latest: ['last', 'latest', 'most recent'].includes(refundPrint[1]),
      refundNumber: refundPrint[2],
    };
  if (
    /^(?:(?:do|make|issue|process)\s+)?(?:a\s+)?(?:full(?:y)?\s+)?(?:return|refund)\s+(?:(?:all (?:items (?:from|on) )?|for |of |on |the |my )*)(?:last|latest|most recent|previous)\s+(?:sales?|bills?|receipts?|invoices?)(?:\s+in full)?$/.test(
      request
    )
  )
    return /\bmy\b/.test(request) ? { field: 'return', mine: true } : { field: 'return' };
  // A relative edit request without a record type must never default to
  // the outlet's newest sale or a receipt cached on the device.
  if (
    /^(?:(?:is there )?still time to |can i |could i )?(?:edit|modify|correct|amend|fix|tweak|adjust)\s+(?:(?:the )?(?:last|previous|recent) one|that last one)(?:[?,.!\u2014 \u2013-]+(?:can|could|would) you (?:open|pull) (?:it|that)(?: up)?)?$/.test(
      request
    )
  )
    return { field: 'editor', current: true, implicitRecord: true };
  const edit = request.match(
    /^(edit|modify|correct|amend|open)\s+(?:(the|my)\s+)?(?:last|latest|most recent|previous)\s+(?:sales?|bills?|receipts?|invoices?)(?:\s+(for editing|in (?:the )?editor|to edit))?$/
  );
  if (edit && (edit[1] !== 'open' || edit[3]))
    return edit[2] === 'my' ? { field: 'editor', mine: true } : { field: 'editor' };
  const numbered = command.match(
    /^(?:(?:actually|sorry|no)[, ]+)?(?:please\s+)?(refund|return|edit|correct)\s+(?:the\s+)?(?:receipt|bill|invoice)\s+#?([\w./-]{1,100})(?:\s+instead)?$/i
  );
  if (numbered)
    return {
      field: /^(refund|return)$/i.test(numbered[1]) ? 'return' : 'editor',
      number: numbered[2],
    };
  const followup = request.match(
    /^(refund|return|edit|amend|correct|modify)\s+(?:it|(?:this|that)(?:\s+(?:one|sale|bill|receipt|invoice))?)(?:\s+in full)?$/
  );
  if (followup)
    return {
      field: /^(refund|return)$/.test(followup[1]) ? 'return' : 'editor',
      current: true,
      receiptTopic: /\b(sale|bill|receipt|invoice)\b/.test(request),
    };
  const taxQuestion = command.replace(/[’‘]/g, "'").trim();
  const namedTax = taxQuestion.match(
    /^(?:(?:what (?:is|was)|how much (?:is|was)) (?:the )?)?(?:tax|gst)(?: amount)? (?:on|for|of) (?:receipt|bill|invoice) #?([\w./-]{1,100})$/i
  );
  if (namedTax) return { field: 'tax', number: namedTax[1] };
  if (
    /^(?:(?:what(?:'s| is| was)|how much (?:is|was)) (?:the )?)?(?:(?:my |the )?(?:last|latest|previous|this|that) (?:sale|receipt|bill|invoice)(?:'s)? (?:tax|gst)(?: amount)?|(?:sales )?(?:tax|gst)(?: amount)? (?:on|for|of|in) (?:(?:my|the) )?(?:last|latest|previous|this|that) (?:sale|receipt|bill|invoice))$/i.test(
      taxQuestion
    )
  )
    return { field: 'tax', lastSale: /\b(last|latest|previous)\b/i.test(taxQuestion) };
  if (
    /^(?:what (?:is|was) (?:the )?)?(?:gst|tax) on (?:the )?(?:latest|most recent) (?:sale|receipt|bill|invoice) (?:in|at) (?:the |this )?(?:outlet|shop|store)$/.test(
      request
    )
  )
    return { field: 'tax', latestInOutlet: true };
  const ordinal = request.match(
    /^(show(?: me)?|view|open|reprint|print|edit|correct|amend|modify|refund|return|(?:(?:what(?:'s| is| was)|how much(?: is| was)?) (?:the )?)?(?:tax|gst|vat)(?: amount)? (?:on|for))\s+(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d{1,2}(?:st|nd|rd|th))\s+(?:one|receipt|bill|invoice|sale|transaction)(?:\s+(?:on|in|from)\s+(?:the|that)\s+list)?$/
  );
  if (ordinal) {
    const [, action, word] = ordinal;
    const position = /^\d/.test(word)
      ? parseInt(word, 10)
      : 'first second third fourth fifth sixth seventh eighth ninth tenth'
          .split(' ')
          .indexOf(word) + 1;
    if (/^(show|view|open)/.test(action)) return { field: 'view', position };
    if (action.endsWith('print')) return { position };
    const field = /^(refund|return)$/.test(action)
      ? 'return'
      : /\b(tax|gst|vat)\b/.test(action)
        ? 'tax'
        : 'editor';
    return { field, position };
  }
  if (/^(?:please\s+)?(?:reprint|print)(?:\s+(?:that|this|it))?$/i.test(command))
    return { number: '' };
  const recentPrint =
    /^(?:reprint|print)\s+(?:(my|the|that)\s+)?(?:last|latest|most recent|previous)\s+(?:sale|bill|receipt|invoice)(?:\s+receipt)?$/.exec(
      request
    );
  if (recentPrint) return { lastSale: true, latestInOutlet: recentPrint[1] !== 'my' };
  const match = command.match(
    /^(?:please\s+)?(?:reprint|print)\s+(?:(?:that|this|the)\s+)?(?:receipt|bill|invoice)(?:\s+(?:no\.?|number))?(?:\s+#?([\w./-]{1,100}))?$/i
  );
  return match ? { number: match[1] || '' } : null;
}

async function authorize(req, prefs) {
  await access.requireMode(req, 'write');
  checkReceiptPermission(req, prefs);
}
function canPrintReceipt(req, prefs) {
  return (
    platform.capabilityAllowed(prefs, 'actions', req.user) &&
    allowed(req.user, 'sales', 'read') &&
    prefs.allowed_actions.includes('sale_checkout') &&
    allowed(req.user, 'pos', 'reprint_receipt')
  );
}
function checkReceiptPermission(req, prefs) {
  if (!prefs.allowed_actions.includes('sale_checkout'))
    throw Object.assign(new Error('Receipt printing is disabled in AI Assist settings.'), {
      statusCode: 403,
    });
  if (!canPrintReceipt(req, prefs))
    throw Object.assign(new Error('Your role needs sales and receipt reprint permission.'), {
      statusCode: 403,
    });
}
function returnReview(remaining) {
  return {
    version: 1,
    title: 'Return review',
    columns: ['Item', 'Remaining quantity'],
    rows: remaining
      .slice(0, 100)
      .map((line) => [String(line.item_name || 'Item'), Number(line.item_quantity)]),
    note:
      remaining.length > 100
        ? 'Showing the first 100 lines. Open Return Sale for the full receipt.'
        : undefined,
  };
}

// Called only after the conversation's per-message permission checks.
// Refresh a response copy, leaving the original exchange intact.
async function refreshReturnHistory(req, rows) {
  const messages = [];
  const latest = new Set();
  for (const row of rows) {
    const answers = (row.messages || []).filter((m) => m.role === 'assistant');
    latest.add(answers.at(-1));
    messages.push(...answers.filter((m) => m.payload?.intent === 'sale_return'));
  }
  if (!messages.length) return;
  const ids = [
    ...new Set(
      messages
        .map((m) => m.payload.receipt_context)
        .filter((id) => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id))
    ),
  ];
  const current = new Map();
  if (
    ids.length &&
    req.assistAccess?.cloud &&
    !req.assistAccess.restaurant &&
    allowed(req.user, 'sales', 'read') &&
    allowed(req.user, 'sales', 'write')
  ) {
    const db = await Base.getDb();
    const filter = await saleFilter(req, db, { includeFullyReturned: true });
    const cursor = db.collection('sales').find(
      { ...filter, _id: { $in: ids.map((id) => new ObjectId(id)) } },
      {
        projection: {
          sales_id: 1,
          sale_process: 1,
          ...selectedProjection,
          'return_refund_lock.token': 1,
          refund_reconciliation_pending: 1,
        },
      }
    );
    for await (const sale of cursor) current.set(String(sale._id), sale);
  }
  for (const message of messages) {
    const old = message.payload;
    const sale = current.get(old.receipt_context);
    const payload = {
      intent: 'receipt_help',
      exchange_id: old.exchange_id,
      feedback_state: old.feedback_state,
      answer: 'Check the current return status in Sales History before refunding any money.',
    };
    message.payload = payload;
    if (old.refund_turn && !latest.has(message)) {
      payload.answer =
        'This refund review has closed. Check the latest request before starting another return.';
      continue;
    }
    if (!sale || sale.return_refund_lock?.token || sale.refund_reconciliation_pending) continue;
    const bill = 'Bill ' + String(sale.sales_id || sale._id);
    payload.receipt_context = old.receipt_context;
    const remaining = Array.isArray(sale.items)
      ? sale.items.filter((line) => Number(line?.item_quantity) > 0)
      : [];
    if (sale.sale_process === 'FullReturn' || !remaining.length) {
      payload.answer = bill + ' has no items remaining to return.';
    } else if (['paid', 'completed'].includes(String(sale.payment_status).toLowerCase())) {
      payload.intent = 'sale_return';
      if (old.refund_turn) payload.refund_turn = old.refund_turn;
      payload.answer =
        bill +
        ' · Current returnable quantities. Review the refund in Return Sale before confirming.';
      payload.presentation = returnReview(remaining);
      const draft = old.refund_request;
      if (draft) {
        // Reopen the selection only. The original approval never travels in history.
        if (
          draft.selection?.length &&
          draft.expected_return_count === sale.items_return &&
          draft.expected_version === refundVersion.version(sale)
        ) {
          payload.refund_request = draft;
          payload.presentation = old.presentation;
          payload.answer =
            bill + ' · Preview the selected items again to verify the refund amount.';
        } else {
          payload.refund_request = {
            selection: [],
            expected_return_count: sale.items_return,
            ...(draft.damage ? { damage: true } : {}),
          };
          payload.answer =
            bill +
            (draft.damage
              ? ' · Choose damaged units to exclude from resale.'
              : ' · Choose the items and quantities from the current receipt.');
        }
      }
    }
  }
}

// Keep ordinal actions bound to the original report, including tied bills
// and currency groups. A customer invoice list also carries a customer scope.
function reportReceipts(payload) {
  if (payload?.intent === 'receipt_help' && payload.pending_dated_return)
    return payload.pending_dated_return.options.map((o) => o.id);
  if (
    payload?.intent === 'recent_sales' ||
    (payload?.intent === 'customer_revenue' && payload.recent_sales)
  ) {
    const entries = payload.recent_sales?.entries;
    return Array.isArray(entries) ? entries.map((entry) => entry?.id) : [];
  }
  if (['top_bills', 'largest_bill'].includes(payload?.intent)) {
    if (Array.isArray(payload.ranked_receipts)) return payload.ranked_receipts;
    return payload.receipt_context ? [payload.receipt_context] : [];
  }
}

// History is a snapshot, but a receipt link still opens a live record.
// Recheck all referenced IDs in one outlet-scoped query, even for admins.
async function savedReceiptAccess(req, rows) {
  const actions = new Set([
    'return_status',
    'receipt_print_action',
    'refund_print',
    'receipt_tax',
    'sale_editor',
    'sale_return',
  ]);
  const ids = new Set();
  const visible = new Map();
  let refunds = false;
  for (const row of rows) {
    for (const message of row.messages || []) {
      if (message.role !== 'assistant') continue;
      const payload = message.payload;
      if (actions.has(payload?.intent)) {
        ids.add(payload.receipt_context);
        if (payload.intent === 'refund_print') refunds = true;
      }
      for (const id of reportReceipts(payload) || []) ids.add(id);
    }
  }
  const keys = [...ids].filter((id) => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id));
  if (keys.length && req.assistAccess?.cloud && allowed(req.user, 'sales', 'read')) {
    const db = await Base.getDb();
    const restricted = req.user.access?.sales?.session_filter === true;
    const dates = restricted && (await receiptSessionDates(req, db));
    if (!restricted || dates) {
      const sales = await db
        .collection('sales')
        .find(
          {
            ...recordedSales({ includeFullyReturned: true }),
            license: req.tenantContext.licenseId,
            branch_id: req.tenantContext.branchId,
            _id: { $in: keys.map((id) => new ObjectId(id)) },
            ...(dates ? { date: dates } : {}),
          },
          {
            projection: {
              _id: 1,
              sale_process: 1,
              customer_id: 1,
              ...(refunds ? { 'items_return.returnArray.returnObjId': 1 } : {}),
            },
          }
        )
        .toArray();
      for (const sale of sales) visible.set(String(sale._id), sale);
    }
  }
  return (payload) => {
    const references = reportReceipts(payload);
    if (references) {
      if (payload.intent === 'recent_sales' && !Array.isArray(payload.recent_sales?.entries))
        return false;
      if (payload.receipt_context && !references.includes(payload.receipt_context)) return false;
      if (references.length && payload.scope?.branch_id !== String(req.tenantContext.branchId))
        return false;
      return references.every((id) => {
        const sale = visible.get(id);
        return (
          sale &&
          (payload.intent !== 'customer_revenue' ||
            (payload.customer_id && String(sale.customer_id) === payload.customer_id))
        );
      });
    }
    if (!actions.has(payload?.intent)) return true;
    const sale = visible.get(payload.receipt_context);
    if (!sale) return false;
    if (payload.intent === 'refund_print')
      return (
        Boolean(payload.refund_print_id) &&
        Array.isArray(sale.items_return) &&
        sale.items_return.some(
          (row) => String(row?.returnArray?.returnObjId || '') === payload.refund_print_id
        )
      );
    // refreshReturnHistory replaces a completed review with the current balance.
    return (
      ['return_status', 'sale_return'].includes(payload.intent) ||
      sale.sale_process !== 'FullReturn'
    );
  };
}
function handsetJobId(req, saleId, requestId) {
  const { licenseId, branchId } = req.tenantContext;
  const hash = require('./mobile-pos').hash(
    [licenseId, branchId, req.user._id, req.handsetDevice, saleId, requestId].join(':')
  );
  return new ObjectId(hash.slice(0, 24));
}
async function verifyReceiptShift(req, db, filter) {
  if (filter.date) {
    const latest = await receiptSessionDates(req, db);
    if (!latest || +latest.$gte !== +filter.date.$gte)
      throw Object.assign(new Error('Open the receipt again in your current session.'), {
        statusCode: 403,
      });
  }
}

async function printStatus(req, res) {
  const { id, requestId } = req.params;
  if (!req.assistAccess.cloud || !req.handsetDevice)
    return res.status(403).json({
      type: 'error',
      message: 'Use the paired Cloud handset to check this print request.',
    });
  if (![id, requestId].every((value) => /^[a-f\d]{24}$/i.test(value)))
    return res.status(400).json({ type: 'error', message: 'Invalid print request.' });
  checkReceiptPermission(req, await platform.getPreferences(req));
  const db = await Base.getDb();
  const context = await require('./mobile-pos').context({
    tenantContext: req.tenantContext,
    user: req.user,
    db,
  });
  const filter = await saleFilter(req, db);
  const visibleSale = () =>
    db
      .collection('sales')
      .findOne({ ...filter, _id: new ObjectId(id) }, { projection: { _id: 1 } });
  const sale = await visibleSale();
  const job =
    sale &&
    (await db
      .collection('printjobs')
      .findOne(
        { _id: handsetJobId(req, sale._id, requestId), branch_id: context.branchId },
        { projection: { status: 1 } }
      ));
  // A job can outlive the sale or the shift that created it.
  const visible = job && (await visibleSale());
  await verifyReceiptShift(req, db, filter);
  if (!visible)
    return res.status(404).json({ type: 'error', message: 'This print request is unavailable.' });
  return res.json({ type: 'success', data: { id, status: job.status } });
}

// Match the report's all-time cutoff for relative requests. Explicit receipt
// references have their own scope. Preserve the tighter session window.
function throughNow(filter) {
  filter.date ??= { $lte: new Date() };
}

async function saleFilter(req, db, options) {
  const scope = { license: req.tenantContext.licenseId, branch_id: req.tenantContext.branchId };
  const filter = { ...scope, ...recordedSales(options) };
  if (req.user.access?.sales?.session_filter === true) {
    filter.date = await receiptSessionDates(req, db);
    if (!filter.date)
      throw Object.assign(new Error('Open a current outlet session to access a receipt.'), {
        statusCode: 403,
      });
  }
  return filter;
}
// The native refund updates the register row for the original sale. Do not
// offer a mobile write against a different drawer or an unlinked receipt.
async function mobileReturnSession(req, db, branch, sale) {
  const current = await require('./ai-assist-cash-sales').currentRegister(req, db, branch);
  if (current === null) return null;
  if (String(sale.cashregister_id || '') !== current) return false;
  if (!current) return '';
  const entry = await db.collection('cashregister').findOne(
    {
      _id: new ObjectId(current),
      license: req.tenantContext.licenseId,
      branch_id: req.tenantContext.branchId,
      'register_sales.sales_id': sale._id,
      register_opendate: { $lte: new Date() },
    },
    { projection: { _id: 1 } }
  );
  return entry ? current : false;
}
// Keep selection keys and accounting names unchanged. Reviews need a visible
// distinction even when variants were sold under the same description.
async function refundLabels(db, scope, lines, orderLine, skus, translations) {
  const code = (value) => (['string', 'number'].includes(typeof value) ? String(value).trim() : '');
  const saved = lines.map((line) => code(line.item_sku) || code(line.item_code));
  const missing = lines
    .filter((line, i) => translations || !saved[i])
    .map(orderLine.product)
    .filter((id) => ObjectId.isValid(id));
  const catalog = new Map();
  if (missing.length) {
    const rows = await db
      .collection('items')
      .find(
        {
          license: scope.license,
          branch_id: scope.branch_id,
          _id: { $in: [...new Set(missing)].map((id) => new ObjectId(id)) },
        },
        { projection: { itemid: 1, sku: 1, ...(translations ? { 'translations.name': 1 } : {}) } }
      )
      .toArray();
    for (const row of rows) {
      catalog.set(String(row._id), code(row.itemid) || code(row.sku));
      if (translations && Array.isArray(row.translations))
        translations.set(
          String(row._id),
          row.translations.map((t) => code(t?.name)).filter(Boolean)
        );
    }
  }
  const counts = new Map();
  const labels = lines.map((line, i) => {
    const sku = saved[i] || catalog.get(orderLine.product(line));
    if (sku && skus) skus.set(orderLine.key(line), sku);
    const name = String(line.item_name || 'Item').trim();
    const text = sku ? name + ' · SKU ' + sku : name;
    const normalized = text.toLowerCase().replace(/\s+/g, ' ');
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
    return { text, normalized };
  });
  return new Map(
    lines.map((line, i) => {
      const { text, normalized } = labels[i];
      return [orderLine.key(line), counts.get(normalized) > 1 ? text + ' · Line ' + (i + 1) : text];
    })
  );
}

// A legacy client may omit the chat token. Keep a short-lived fence for
// the operator and receipt even if the shop does not retain chat history.
// String keys cannot collide with ObjectId review IDs.
function refundFenceId(req, id) {
  const { license, branch_id, user_id } = platform.scope(req);
  return (
    'current:' +
    require('node:crypto')
      .createHash('sha256')
      .update(JSON.stringify([license, branch_id, user_id, String(id).toLowerCase()]))
      .digest('hex')
  );
}
function selectionDigest(selection) {
  if (!Array.isArray(selection) || !selection.length) return null;
  const pairs = selection.map((entry) => [entry?.key, entry?.quantity]);
  if (pairs.some(([key, qty]) => typeof key !== 'string' || !Number.isFinite(qty))) return null;
  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return require('node:crypto').createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}
async function saveRefundFence(req, result, conversation_id, prefs) {
  const reviews = (await Base.getDb()).collection('assist_refund_reviews');
  await reviews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const retained = prefs.store_conversations !== false && !!conversation_id;
  const turn = {
    conversation_id: retained ? conversation_id : String(new ObjectId()),
    nonce: require('node:crypto').randomUUID(),
  };
  const draft = result.refund_request;
  await reviews.replaceOne(
    { _id: refundFenceId(req, result.receipt_context) },
    {
      turn,
      retained,
      manual: draft?.selection?.length === 0,
      damage: draft?.damage === true,
      selection: selectionDigest(draft?.selection),
      count: draft?.expected_return_count,
      expires: new Date(Date.now() + 30 * 60000),
    },
    { upsert: true }
  );
  return turn;
}
async function refundFence(db, req, id) {
  return db
    .collection('assist_refund_reviews')
    .findOne({ _id: refundFenceId(req, id), expires: { $gt: new Date() } });
}

async function currentRefundTurn(req, turn, id, fence) {
  if (!turn || typeof turn.nonce !== 'string' || typeof turn.conversation_id !== 'string')
    return false;
  if (
    fence &&
    !fence.retained &&
    fence.turn.nonce === turn.nonce &&
    fence.turn.conversation_id === turn.conversation_id
  )
    return (await platform.getPreferences(req)).store_conversations === false
      ? { damage: fence.damage }
      : null;
  const last = await platform.previousAnswer(req, turn.conversation_id, {
    requireLastMessage: true,
  });
  return (
    last?.intent === 'sale_return' &&
    last.receipt_context === String(id) &&
    last.refund_turn?.nonce === turn.nonce && { damage: last.refund_request?.damage === true }
  );
}

function supportsConditions(req) {
  return req.body?.client?.surface !== 'mobile' || req.body.client.refund_conditions === true;
}
// A split on the original receipt does not identify how a refund was paid.
// Read both saved payment formats without exposing tender names or amounts.
function splitPayment(sale) {
  const saved = sale.multi_payment;
  if (!saved || typeof saved !== 'object') return false;
  const entries = Array.isArray(saved)
    ? saved.map((row) => [row?.method, row?.amount])
    : Object.entries(saved);
  const methods = new Set();
  for (const [method, amount] of entries) {
    if (
      typeof method !== 'string' ||
      !method.trim() ||
      !['number', 'string'].includes(typeof amount)
    )
      continue;
    const value = Number(amount);
    if (Number.isFinite(value) && value > 0) methods.add(method.trim().toLowerCase());
  }
  return methods.size > 1;
}

async function previewRefund(req, res) {
  res.set('Cache-Control', 'private, no-store');
  if (!ObjectId.isValid(req.params.id))
    return res.status(400).json({ message: 'Choose a valid receipt.' });
  const db = await Base.getDb(),
    saleId = new ObjectId(req.params.id);
  const fence = await refundFence(db, req, saleId);
  const legacy = req.body?.refund_turn === undefined;
  const turn = legacy ? fence?.turn : req.body.refund_turn;
  const context = !legacy || fence ? await currentRefundTurn(req, turn, saleId, fence) : {};
  if (!context)
    return res.status(409).json({ message: 'Use the latest return request in this chat.' });
  const prefs = await platform.getPreferences(req);
  if (
    !req.assistAccess.cloud ||
    req.assistAccess.restaurant ||
    !allowed(req.user, 'sales', 'read') ||
    !allowed(req.user, 'sales', 'write') ||
    !platform.capabilityAllowed(prefs, 'insights', req.user)
  )
    return res
      .status(403)
      .json({ message: 'Sales return review is unavailable for this account.' });
  const verified = require('./ai-assist-verified-read');
  const verifyRead = verified.begin(req, prefs);
  const verifyReview = verified.beforeWrite(req, prefs);
  const filter = await saleFilter(req, db);
  const sale = await db.collection('sales').findOne({ ...filter, _id: saleId });
  if (!sale) return res.status(404).json({ message: 'The receipt is unavailable in this outlet.' });
  if (!['paid', 'completed'].includes(String(sale.payment_status).toLowerCase()))
    return res.status(409).json({ message: 'The receipt has no completed payment.' });
  const lines = (sale.items || []).filter((line) => Number(line.item_quantity) > 0);
  const orderLine = require('../utils/order-line');
  const expectedCount = (sale.items_return || []).length;
  const canExclude = allowed(req.user, 'item', 'write') && supportsConditions(req);
  const damaged = new Set();
  let selected = lines;
  if (req.body?.selection !== undefined) {
    if (req.body.expected_return_count !== expectedCount)
      return res
        .status(409)
        .json({ message: 'This receipt changed. Preview the remaining items again.' });
    const selection = req.body.selection;
    if (!Array.isArray(selection) || !selection.length || selection.length > lines.length)
      return res.status(400).json({ message: 'Choose at least one remaining item.' });
    const byKey = new Map(lines.map((line) => [orderLine.key(line), line]));
    selected = [];
    for (const entry of selection) {
      const line = byKey.get(entry?.key);
      const quantity = entry?.quantity;
      if (
        !line ||
        !Number.isFinite(quantity) ||
        quantity <= 0 ||
        quantity > Number(line.item_quantity) ||
        Math.abs(Math.round(quantity * 1000) - quantity * 1000) > 1e-8
      )
        return res
          .status(400)
          .json({ message: 'Choose an available quantity for each receipt line.' });
      if (entry.condition !== undefined && entry.condition !== 'damaged')
        return res.status(400).json({ message: 'Choose a supported return condition.' });
      if (entry.condition === 'damaged') {
        if (!canExclude)
          return res
            .status(403)
            .json({ message: 'Damaged returns need item write access and a current app.' });
        damaged.add(entry.key);
      }
      byKey.delete(entry.key);
      selected.push({ ...line, item_quantity: quantity });
    }
  }
  if (context.damage && !canExclude)
    return res.status(403).json({
      message: 'Use a current app or the web with item write permission for damaged goods.',
    });
  if (context.damage && !req.body?.choose_only && !damaged.size)
    return res
      .status(409)
      .json({ message: 'Mark the damaged items before previewing, or start a new return.' });
  const branch = await db
    .collection('branches')
    .findOne(
      { _id: filter.branch_id, license: filter.license },
      { projection: { currency: 1, register: 1, cash_register_enable: 1 } }
    );
  await require('../controllers/sales.controller').ensureContext(req);
  const result = await require('./sale.service').returnSalesOrder(
    {
      sales_id: String(sale._id),
      items_return: selected.map((line) => ({
        ...line,
        refund_condition: damaged.has(orderLine.key(line)) ? 'damaged' : undefined,
      })),
      expected_return_count: expectedCount,
      round_off_check: Number(sale.sales_round_off || 0) !== 0,
    },
    { preview: true }
  );
  if (!result.status) return res.status(result.statusCode || 400).json({ message: result.message });
  if (
    refundVersion.version(sale) !== result.data.receipt_version ||
    (req.body?.expected_version !== undefined &&
      req.body.expected_version !== result.data.receipt_version)
  )
    return res.status(409).json({ message: 'The receipt changed. Ask for a new return review.' });
  const effects = new Map(result.data.stock_effects.map((effect) => [effect.key, effect]));
  if (selected.some((line) => !effects.has(orderLine.key(line))))
    return res.status(409).json({ message: 'Review the item identities in Sales History.' });
  const labels = await refundLabels(db, filter, lines, orderLine);
  const mobile = req.body?.client?.surface === 'mobile';
  // Handsets show selected lines again on a separate confirmation screen.
  const summaryItems = selected.map((line) => ({
    name: labels.get(orderLine.key(line)),
    quantity: Number(line.item_quantity),
    ...(damaged.has(orderLine.key(line)) ? { damaged_key: orderLine.key(line) } : {}),
  }));
  const reviewItems = mobile ? summaryItems : result.data.items;
  const currency = sale.currencyCode || sale.currency_code || branch?.currency || '';
  let reviewId;
  const permitted =
    !req.body?.choose_only && canRecordRefund(req, prefs) && (await access.get(req)) !== 'read';
  const registerId =
    mobile && permitted ? await mobileReturnSession(req, db, branch, sale) : undefined;
  if (
    permitted &&
    legacy &&
    fence?.count === expectedCount &&
    ((fence.manual && !req.body?.selection) ||
      (fence.selection && fence.selection !== selectionDigest(req.body?.selection)))
  )
    return res
      .status(409)
      .json({ message: 'Review the latest return selection before changing quantities.' });
  if (permitted && (!mobile || typeof registerId === 'string')) {
    const reviews = db.collection('assist_refund_reviews');
    await reviews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
    await verifyReview();
    const review = await reviews.insertOne({
      sale: sale._id,
      session: access.session(req),
      ...(turn ? { turn: { conversation_id: turn.conversation_id, nonce: turn.nonce } } : {}),
      ...(legacy && fence ? { inferredTurn: true } : {}),
      ...(mobile ? { registerId } : {}),
      // A web response can also be lost after the native return commits.
      // Store only display fields for subsequent read-only status checks.
      snapshot: {
        items: summaryItems,
        receipt: sale.sales_id,
        currency,
        currencyDigits: result.data.currencyDigits,
      },
      count: expectedCount,
      amount: result.data.return_amount,
      receiptVersion: result.data.receipt_version,
      lines: selected.map((line) => {
        const effect = effects.get(orderLine.key(line));
        return {
          item_id: orderLine.product(line),
          ...orderLine.identity(line),
          item_quantity: line.item_quantity,
          reviewed_restock: effect.restock,
          reviewed_tracking: effect.tracked,
          ...(effect.damaged ? { refund_condition: 'damaged' } : {}),
        };
      }),
      rounded: Number(sale.sales_round_off || 0) !== 0,
      expires: new Date(Date.now() + 15 * 60000),
    });
    reviewId = String(review.insertedId);
  }
  const { receipt_version, line_balances, ...quote } = result.data;
  quote.can_mark_damaged = canExclude;
  if (context.damage) quote.damage_requested = true;
  if (req.body?.choose_only) quote.stock_effects = [];
  const balances = new Map(line_balances.map((row) => [row.key, row]));
  const available = lines.map((line) => {
    const key = orderLine.key(line),
      quantity = Number(line.item_quantity);
    const row = balances.get(key);
    // Do not attribute aggregate history to a single ambiguous legacy row.
    const history =
      row && row.remaining === quantity ? { purchased: row.purchased, returned: row.returned } : {};
    return { key, name: labels.get(key), quantity, ...history };
  });
  // A chooser can run in read mode. An actionable review requires write
  // access through issuance, including the wait for the insert to finish.
  if (reviewId) await verifyReview();
  else await verifyRead();
  return res.json({
    type: 'success',
    data: {
      ...quote,
      ...(splitPayment(sale) ? { split_payment: true } : {}),
      expected_version: receipt_version,
      items: reviewItems,
      ...(reviewId ? { review_id: reviewId } : {}),
      ...(registerId === null ? { register_required: true } : {}),
      available,
      currency,
      receipt: sale.sales_id,
    },
  });
}
function canRecordRefund(req, prefs) {
  return (
    req.assistAccess.cloud &&
    !req.assistAccess.restaurant &&
    allowed(req.user, 'sales', 'read') &&
    allowed(req.user, 'sales', 'write') &&
    require('../utils/pos-permission.util').canPos(req.user, 'refund') &&
    platform.capabilityAllowed(prefs, 'insights', req.user) &&
    platform.capabilityAllowed(prefs, 'actions', req.user) &&
    prefs.allowed_actions.includes('sale_refund')
  );
}
function confirmRefund(req, res) {
  return resolveRefund(req, res, false);
}
function refundStatus(req, res) {
  return resolveRefund(req, res, true);
}
async function resolveRefund(req, res, readOnly) {
  res.set('Cache-Control', 'private, no-store');
  await access.requireMode(req, 'write');
  const prefs = await platform.getPreferences(req);
  const verify = require('./ai-assist-verified-read').beforeWrite(req, prefs);
  // Both status and confirmation must still satisfy the original preview policy.
  if (!canRecordRefund(req, prefs))
    return res
      .status(403)
      .json({ message: 'Your account cannot record refunds through AI Assist.' });
  if (!ObjectId.isValid(req.params.id) || !ObjectId.isValid(req.body?.review_id))
    return res.status(400).json({ message: 'Preview the refund before confirming.' });
  const db = await Base.getDb(),
    saleId = new ObjectId(req.params.id);
  const review = await db.collection('assist_refund_reviews').findOne({
    _id: new ObjectId(req.body.review_id),
    sale: saleId,
    session: access.session(req),
    expires: { $gt: new Date() },
  });
  if (!review) return res.status(409).json({ message: 'Preview the refund again.' });
  // A correction can arrive while the sales service prepares the return.
  // Keep completed outcomes replayable, but retire superseded approvals.
  const isCurrent = async () => {
    const fence = await refundFence(db, req, saleId);
    if (!review.turn) return !fence;
    if (review.inferredTurn && review.turn.nonce !== fence?.turn.nonce) return false;
    return currentRefundTurn(req, review.turn, saleId, fence);
  };
  const superseded = 'Use the latest return request in this chat.';
  // Recovery and duplicate confirmations bypass the native refund write.
  // Recheck the same permissions before disclosing either outcome.
  const outcome = async (data, checkTurn = false) => {
    await verify();
    if (checkTurn && !(await isCurrent())) return res.status(409).json({ message: superseded });
    if (review.expires <= new Date())
      return res
        .status(409)
        .json({ message: 'This review expired. Check Sales History before retrying.' });
    return res.json({ type: 'success', data });
  };
  const hasDamage = review.lines?.some((line) => line.refund_condition === 'damaged');
  if (hasDamage && !allowed(req.user, 'item', 'write'))
    return res.status(403).json({ message: 'Item write access is required for damaged returns.' });
  const filter = await saleFilter(req, db, { includeFullyReturned: true });
  const sale = await db.collection('sales').findOne(
    { ...filter, _id: saleId },
    {
      projection: {
        ...refundVersion.projection,
        ...(readOnly
          ? {
              return_refund_lock: 1,
              refund_reconciliation_pending: 1,
              'items_return.returnArray.returnId': 1,
            }
          : {}),
      },
    }
  );
  if (readOnly && !review.snapshot)
    return res.status(409).json({ message: 'Check the return in Sales History.' });
  const summary = readOnly ? { ...review.snapshot, return_amount: review.amount } : null;
  const recorded = (result) =>
    outcome(readOnly ? { state: 'recorded', summary, result } : { ...result, duplicate: true });
  if (sale && review.result) return recorded(review.result);
  if (sale) {
    // The native refund audit is written before the separate review result.
    const audit = await db.collection('audit_log').findOne(
      {
        license: filter.license,
        branch_id: filter.branch_id,
        entity: 'sale',
        entity_id: String(saleId),
        'details.assist_review_id': String(review._id),
      },
      { projection: { details: 1, amount: 1 } }
    );
    if (audit?.details?.refund_print_id && audit.details.return_id)
      return recorded({
        sale_id: audit.details.refund_print_id,
        return_id: audit.details.return_id,
        return_amount: audit.amount,
      });
  }

  if (!(await isCurrent())) return res.status(409).json({ message: superseded });
  if (sale && readOnly) {
    if (sale.refund_reconciliation_pending)
      return res
        .status(409)
        .json({ message: 'Check the refund in Sales History before continuing.' });
    if (sale.return_refund_lock) return outcome({ state: 'processing', summary }, true);
  }
  if (
    sale &&
    (refundVersion.version(sale) !== review.receiptVersion ||
      (readOnly && (sale.items_return || []).length !== review.count))
  )
    return res
      .status(409)
      .json({ message: 'This receipt changed. Check the return in Sales History.' });
  if (!sale || !['paid', 'completed'].includes(String(sale.payment_status).toLowerCase()))
    return res
      .status(409)
      .json({ message: 'This bill is unavailable for refund. Review Sales History.' });
  const branch = await db
    .collection('branches')
    .findOne(
      { _id: filter.branch_id, license: filter.license },
      { projection: { cash_register_enable: 1, register: 1 } }
    );
  const register = review.registerId ?? req.body.return_register_id;
  if (
    review.registerId !== undefined &&
    register !== (await mobileReturnSession(req, db, branch, sale))
  )
    return res
      .status(409)
      .json({ message: 'Your active register changed. Preview the refund again.' });
  if (branch?.cash_register_enable !== false && branch?.register?.length && !register)
    return res.status(409).json({ message: 'Resume your register before recording this refund.' });
  if (readOnly) return outcome({ state: 'ready', summary }, true);
  req.body = {
    sales_id: String(saleId),
    items_return: review.lines,
    expected_return_count: review.count,
    round_off_check: review.rounded,
    return_register_id: register,
    reason: hasDamage ? 'Damaged goods excluded from resale' : 'Confirmed in AI Assist',
  };
  req.verifyAssistRefund = async () => {
    await verify();
    if (!(await isCurrent())) throw Object.assign(new Error(superseded), { statusCode: 409 });
  };
  req.assistRefundReviewId = review._id;
  req.assistRefundExpires = review.expires;
  req.assistExpectedRefund = review.amount;
  req.assistRefundVersion = review.receiptVersion;
  return require('../controllers/sales.controller').returnSales(req, res);
}
async function proposeRefundPrint(req, question, ref, prefs, previous) {
  const result = { intent: 'receipt_help' };
  if (!req.assistAccess.cloud) {
    result.answer = 'Open the bill in Sales History and choose Print beside the saved return.';
  } else {
    await authorize(req, prefs);
    const db = await Base.getDb();
    const filter = await saleFilter(req, db, { includeFullyReturned: true });
    const parentId = previous?.receipt_context || req.body.receipt_context;
    if (!ref.latest && !ref.refundNumber && !ObjectId.isValid(parentId)) {
      result.answer =
        'Which refund receipt should I print? Give its return number or ask for the latest refund.';
    } else {
      if (!ref.latest && !ref.refundNumber) filter._id = new ObjectId(parentId);
      const entry = 'items_return.returnArray';
      const sameRefund =
        !ref.latest &&
        !ref.refundNumber &&
        previous?.intent === 'refund_print' &&
        ObjectId.isValid(previous.refund_print_id);
      const match = {
        [entry + '.returnObjId']: sameRefund
          ? new ObjectId(previous.refund_print_id)
          : { $exists: true },
      };
      if (ref.refundNumber) {
        const escaped = ref.refundNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        match[entry + '.returnId'] = { $regex: '^' + escaped + '$', $options: 'i' };
      }
      const returns = await db
        .collection('sales')
        .aggregate([
          { $match: filter },
          { $unwind: '$items_return' },
          { $match: match },
          { $sort: { [entry + '.returnDate']: -1, [entry + '.returnObjId']: -1 } },
          { $limit: ref.refundNumber ? 2 : 1 },
          {
            $project: {
              id: '$' + entry + '.returnObjId',
              number: '$' + entry + '.returnId',
              sales_id: 1,
            },
          },
        ])
        .toArray();
      const record = returns[0];
      if (!record)
        result.answer =
          'There is no matching saved refund to print. A return review has to be confirmed in POS first.';
      else if (returns.length > 1)
        result.answer =
          'Multiple returns have that number. Open the intended bill in Sales History and choose Print beside its return.';
      else {
        result.intent = 'refund_print';
        result.receipt_context = String(record._id);
        result.refund_print_id = String(record.id);
        result.answer =
          'Refund ' +
          (record.number || record.id) +
          ' for bill ' +
          (record.sales_id || record._id) +
          (req.body.client?.surface === 'mobile'
            ? ' is saved. Open the bill in POS Sales History and print its return.'
            : ' is ready. Choose Print refund receipt.');
      }
    }
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', result);
  return { ...result, conversation_id };
}

// Resolve a row from the exact displayed list, never by querying today's order again.
async function displayedReceipt(req, prefs, position) {
  if (
    Number.isInteger(position) &&
    position > 0 &&
    req.assistAccess.cloud &&
    prefs.store_conversations !== false &&
    /^[a-f\d]{24}$/i.test(req.body.conversation_id || '') &&
    platform.capabilityAllowed(prefs, 'insights', req.user) &&
    require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  ) {
    const db = await Base.getDb();
    const chat = await db
      .collection('ask_posnic_conversations')
      .findOne(
        { ...platform.scope(req), _id: new ObjectId(req.body.conversation_id) },
        { projection: { messages: { $slice: -1 } } }
      );
    const previous = chat?.messages?.[0];
    if (
      previous?.role !== 'assistant' ||
      !retention.isCurrent(previous, retention.cutoffFor(prefs))
    )
      return;
    const result = previous.payload;
    return selectReportReceipt(req, prefs, result, reportReceipts(result)?.[position - 1]);
  }
}

async function selectReportReceipt(req, prefs, result, id) {
  if (
    !id ||
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !require('../controllers/dashboard.controller').canSeeFinancials(req.user)
  )
    return;
  const rows = [{ messages: [{ role: 'assistant', payload: result }] }];
  const visible = await savedReceiptAccess(req, rows);
  if (!visible(result)) return;
  if (result.intent === 'customer_revenue') {
    const people = await require('./ai-assist-largest-bill').visibleSavedPeople(req, rows);
    if (!people.customerIds.has(result.customer_id)) return;
    return { id, customer: result.customer_id };
  }
  return { id };
}

// A pending review is not a receipt. Match the last checkout against the
// posted sale just as history does, without guessing by date or item name.
async function completedCheckout(req, db, filter, previous) {
  if (
    previous.checkout_status === 'cancelled' ||
    !/^assist-cash-[a-f\d]{24}$/.test(previous.checkoutKey || '')
  )
    return;
  const last = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    last?.intent !== 'cash_sale_action' ||
    last.checkoutKey !== previous.checkoutKey ||
    last.checkout_status === 'cancelled' ||
    !last.receipt_summary
  )
    return;
  const record = require('./ai-assist-checkout-record');
  const sales = await db
    .collection('sales')
    .find(
      { ...filter, billing_transaction_id: last.checkoutKey },
      { projection: record.projection }
    )
    .limit(2)
    .toArray();
  if (
    sales.length !== 1 ||
    !sales[0].sales_id ||
    !record.matches(sales[0], last.receipt_summary, platform.scope(req).user_id)
  )
    return;
  return String(sales[0]._id);
}

// A pronoun can only refer to a single verified result. Do not use an older
// device selection when an intervening report no longer identifies a bill.
async function priorReport(req, prefs, previous, filter) {
  if (!reportReceipts(previous)) return previous;
  const selected = await selectReportReceipt(req, prefs, previous, previous.receipt_context);
  if (!selected) return { intent: 'receipt_help' };
  if (selected.customer)
    filter.customer_id = { $in: [selected.customer, new ObjectId(selected.customer)] };
  return previous;
}

async function receiptView(req, question, ref, prefs) {
  const dashboard = require('../controllers/dashboard.controller');
  const reports = require('./ai-assist-largest-bill');
  if (
    !req.assistAccess.cloud ||
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !dashboard.canSeeFinancials(req.user) ||
    !reports.canReadReceipts(req, 'recent_sales')
  )
    throw Object.assign(new Error('Cloud and sales report access are required.'), {
      statusCode: 403,
    });
  const db = await Base.getDb();
  const filter = await saleFilter(req, db);
  const model = await dashboard.ensureContext(req);
  const displayed =
    ref.position !== undefined && (await displayedReceipt(req, prefs, ref.position));
  const window =
    ref.position !== undefined
      ? displayed && (!ref.expectedId || displayed.id === ref.expectedId)
        ? {
            range: {
              start_date: null,
              end_date: new Date(),
              period: 'all_time',
              label: 'all time',
            },
          }
        : { answer: 'Show the receipt list again and choose a visible row.' }
      : await require('./ai-assist-receipt-window').constrain(
          req,
          db,
          filter,
          ref.window,
          prefs.store_conversations !== false,
          'view',
          model.timeZone
        );
  let result;
  if (window.answer) result = { intent: 'receipt_help', mode: 'clarification', ...window };
  else {
    const report = await reports.read(
      req,
      model,
      'custom',
      question,
      'recent_sales',
      window.range,
      undefined,
      undefined,
      {
        count: ref.window?.findOne ? '11' : '1',
        single: true,
        displayed,
        earliest: ref.earliest,
        mine: ref.mine,
      }
    );
    result = { ...report, intent: 'recent_sales', mode: 'direct', source: 'Sales report' };
    const list = result.recent_sales;
    if (displayed && report.receipt_context !== displayed.id)
      result = {
        intent: 'receipt_help',
        answer: 'Show the receipt list again and choose a visible row.',
      };
    else if (ref.window?.findOne && list.entries.length > 1) {
      const more = list.entries.length > 10;
      list.entries = list.entries.slice(0, 10).map(({ lines, returnBreakdown, ...entry }) => entry);
      delete list.single;
      list.heading =
        (more ? 'Latest 10 matching receipts' : 'Matching receipts') + ' · ' + window.label;
      result.answer = list.heading + '\nChoose a receipt to view its details.';
    } else if (report.receipt_context && ref.window) {
      result.recent_sales.heading += ' · ' + window.label;
      result.answer += ' · ' + window.label;
    }
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, conversation_id, 'assistant', result);
  if (result.source)
    await platform.audit(req, 'question', { intent: result.intent, report: result.source });
  return { ...result, conversation_id };
}

async function propose(req, question, ref, prefs) {
  if (
    ref.field === 'view' &&
    (ref.position !== undefined || ref.earliest) &&
    !req.assistAccess.cloud
  ) {
    if (!platform.capabilityAllowed(prefs, 'help', req.user))
      throw Object.assign(new Error('AI Assist help is disabled for your role.'), {
        statusCode: 403,
      });
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const result = {
      intent: 'receipt_help',
      answer: ref.earliest
        ? 'Open Sales History for ' +
          (ref.window.day ? 'yesterday' : 'today') +
          ' and sort by sale date and time, oldest first.\n' +
          (ref.mine
            ? 'Open the first receipt with your name under Sold by.'
            : 'Open the first recorded sale.')
        : 'Open Sales History and filter by customer or date.\nSelect the matching receipt to see its items and total.',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', result);
    return { ...result, conversation_id };
  }
  if (ref.field === 'view' && (ref.window || ref.position !== undefined))
    return receiptView(req, question, ref, prefs);
  const selected =
    ref.position === undefined ? undefined : await displayedReceipt(req, prefs, ref.position);
  const rankedId = selected?.id;
  // Reapply ownership on the final lookup in case the invoice was edited.
  const customerMatch = selected?.customer
    ? { $in: [selected.customer, new ObjectId(selected.customer)] }
    : null;
  // A device may keep the previously opened receipt while a newer chat
  // selection (or a failed lookup) is already saved on the server.
  let priorReceipt;
  if (ref.field === 'refund_print' || ref.number === '') {
    priorReceipt = await platform.previousAnswer(req, req.body.conversation_id, {
      receiptTopic: true,
    });
    if (
      ref.field === 'refund_print' ||
      ['sale_return', 'refund_print'].includes(priorReceipt?.intent)
    )
      return proposeRefundPrint(req, question, ref, prefs, priorReceipt);
  }
  if (ref.field === 'editor' || ref.field === 'return') {
    const returning = ref.field === 'return';
    const result = { intent: 'receipt_help' };
    let keepSummary, quantitySummary, windowLabel, printedNumber, dayScope, pendingChoice;
    if (!req.assistAccess.cloud && !platform.capabilityAllowed(prefs, 'help', req.user))
      throw Object.assign(new Error('AI Assist help is disabled for your role.'), {
        statusCode: 403,
      });
    // A correction from refund to cancellation needs clarification even
    // without live access. Do not direct the operator into either workflow.
    if (!req.assistAccess.cloud && !ref.clarifyOperation) {
      result.answer = require('./ai-assist-receipt-guide').manualSteps(
        returning ? 'return' : 'editor',
        question,
        prefs,
        req.body?.client
      );
      result.cloud_offer = req.assistAccess.state === 'expired' ? 'renew' : 'signup';
    } else if (
      returning &&
      ref.damage &&
      (!allowed(req.user, 'item', 'write') || !supportsConditions(req))
    ) {
      result.answer =
        'For damaged goods, use AI Assist on the web with item write permission. Keep these goods out of sellable stock.';
    } else if (ref.staleChoice) {
      result.mode = 'clarification';
      result.answer = 'This choice has expired. Select the receipt again in Sales History.';
    } else if (ref.clarifyOperation && ref.language === 'es') {
      result.mode = 'clarification';
      result.answer =
        '¿Ya se cobró la venta? Si está pendiente, indica el pedido que quieres cancelar. Si ya se cobró, revisa la venta antes de preparar la devolución. No se ha realizado ningún cambio.';
      result.suggestions = [
        'Ver la última venta',
        'Preparar la devolución completa de la última venta para revisión',
      ];
    } else if (ref.clarifyOperation) {
      result.answer =
        'Do you want to refund a completed sale or cancel an unpaid order? For a refund, specify the bill and which items to return.';
      result.mode = 'clarification';
    } else {
      if (
        !platform.capabilityAllowed(prefs, 'insights', req.user) ||
        !allowed(req.user, 'sales', 'read') ||
        !allowed(req.user, 'sales', 'write')
      )
        throw Object.assign(
          new Error(
            returning
              ? 'Your role needs sales read and write access to review a return.'
              : 'Your role needs sales read and write access to open the sale editor.'
          ),
          { statusCode: 403 }
        );
      const db = await Base.getDb();
      const filter = await saleFilter(req, db, { includeFullyReturned: returning });
      if (customerMatch) filter.customer_id = customerMatch;
      if (ref.printed) {
        // Resolve one confirmed job first. Never skip an unavailable or
        // already refunded bill to propose a refund against an older one.
        const job = await db.collection('printjobs').findOne(
          {
            branch_id: filter.branch_id,
            kind: 'bill',
            status: 'done',
            printed_at: { $type: 'date', $lte: new Date(), ...filter.date },
          },
          { sort: { printed_at: -1, _id: -1 }, projection: { sale_id: 1 } }
        );
        if (!(job?.sale_id instanceof ObjectId)) {
          filter._id = { $in: [] };
        } else filter._id = job.sale_id;
      }
      if (ref.window) {
        const window = await require('./ai-assist-receipt-window').constrain(
          req,
          db,
          filter,
          ref.window,
          prefs.store_conversations !== false,
          ref.field
        );
        if (window.answer) {
          const conversation_id = await platform.saveMessage(
            req,
            req.body.conversation_id,
            'user',
            { question }
          );
          Object.assign(result, window, { mode: 'clarification' });
          await platform.saveMessage(req, conversation_id, 'assistant', result);
          return { ...result, conversation_id };
        }
        // Only promote a complete calendar return after the outlet day
        // was intersected with the operator's authorised sales filter.
        if (
          returning &&
          ref.window.calendar &&
          window.calendarDay !== undefined &&
          window.calendarDay === ref.window.day
        )
          ref = { ...ref, selectAll: true };
        windowLabel = window.label;
        dayScope = window;
      }
      const previous = ref.current
        ? await priorReport(
            req,
            prefs,
            await platform.previousAnswer(req, req.body.conversation_id, {
              receiptTopic: ref.receiptTopic,
              requireLastMessage: ref.implicitRecord,
            }),
            filter
          )
        : null;
      const checkout =
        returning && previous?.intent === 'cash_sale_action' && ref.requested && !ref.change;
      const postedId = checkout ? await completedCheckout(req, db, filter, previous) : undefined;
      const checkoutReceipt =
        postedId && (!req.body.receipt_context || req.body.receipt_context === postedId)
          ? postedId
          : undefined;
      if (checkoutReceipt) filter.billing_transaction_id = previous.checkoutKey;
      const ids = ref.implicitRecord ? reportReceipts(previous) : undefined;
      const single =
        ids?.length === 1 && ids[0] === previous.receipt_context && !previous.pending_dated_return;
      const currentId = ref.implicitRecord
        ? single
          ? ids[0]
          : undefined
        : ref.position !== undefined
          ? rankedId
          : checkout
            ? checkoutReceipt
            : ref.current
              ? previous
                ? previous.receipt_context
                : req.body.receipt_context
              : ref.id;
      if ((ref.current || ref.position !== undefined) && !/^[a-f\d]{24}$/i.test(currentId || '')) {
        const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
          question,
        });
        if (returning) awaitRefundReceipt(result, ref);
        if (ref.implicitRecord) result.suggestions = ['Show last sale', 'Show last 5 sales'];
        result.answer = ref.implicitRecord
          ? 'Which record do you want to edit? For a sale, enter “Edit receipt” and its number, or ask to see recent sales.'
          : ref.position !== undefined
            ? 'I couldn’t verify row ' +
              ref.position +
              ' in the last sales list. ' +
              (returning
                ? 'Enter the receipt number to review the return.'
                : 'Open the bill in Sales History or enter “Edit receipt” followed by its number.')
            : returning
              ? 'Which bill should I refund? Enter the receipt number, or ask to refund the latest sale.'
              : 'Which bill do you mean? Open the bill in Sales History, or ask me to show the latest sale first.';
        await platform.saveMessage(req, conversation_id, 'assistant', result);
        return { ...result, conversation_id };
      }
      // Match the employee report's seller precedence. An older receipt may
      // store a string, and the person who created it can differ from the seller.
      if (ref.mine) {
        filter.$and.push({
          $expr: {
            $eq: [
              {
                $convert: {
                  input: { $ifNull: ['$user_id', '$created_by'] },
                  to: 'string',
                  onError: null,
                  onNull: null,
                },
              },
              String(req.user._id),
            ],
          },
        });
      }
      if (currentId) filter._id = new ObjectId(currentId);
      if (ref.number) {
        const numeric = Number(ref.number);
        filter.sales_id =
          Number.isSafeInteger(numeric) && String(numeric) === ref.number
            ? { $in: [ref.number, numeric] }
            : ref.number;
      }
      if (!currentId && !ref.number && !ref.window && !ref.printed) throughNow(filter);
      const candidates = await db
        .collection('sales')
        .find(filter, {
          sort: { date: -1, _id: -1 },
          projection: returning
            ? {
                sales_id: 1,
                sale_process: 1,
                ...(ref.selectAll || ref.requested || ref.fromModel || ref.damage || ref.chooseOnly
                  ? selectedProjection
                  : { payment_status: 1, 'items.item_name': 1, 'items.item_quantity': 1 }),
              }
            : { sales_id: 1 },
        })
        .limit(returning && ref.window?.findOne ? 6 : ref.number ? 2 : 1)
        .toArray();
      const sale = candidates[0];
      const remaining =
        returning && Array.isArray(sale?.items)
          ? sale.items.filter((line) => Number(line?.item_quantity) > 0)
          : [];
      if (ref.printed && !sale) {
        result.mode = 'clarification';
        result.answer =
          'I couldn’t verify the last confirmed bill print at this outlet. Open Sales History to check the number, then ask to refund that receipt by number.';
      } else if (windowLabel && !sale) {
        result.answer =
          'No recorded sale was found in your available history for ' + windowLabel + '.';
      } else if (ref.mine && !sale) {
        result.answer =
          'There are no recorded sales under your account in the available history for this outlet.';
      } else if (
        returning &&
        ref.window?.chosenNumber &&
        String(sale.sales_id) !== ref.window.chosenNumber
      ) {
        result.answer = 'The receipt number changed. Check the bill in Sales History.';
      } else if (returning && ref.window?.findOne && candidates.length > 1) {
        const fr = ref.window.locale === 'fr';
        result.mode = 'clarification';
        result.answer = fr
          ? 'Plusieurs tickets correspondent au ' +
            windowLabel +
            '. Aucun remboursement effectué. Choisissez un ticket dans l’historique des ventes.'
          : 'Several receipts match ' +
            windowLabel +
            '. Nothing has been refunded. Select a receipt in Sales History.';
        if (
          prefs.store_conversations !== false &&
          !req.assistAccess.restaurant &&
          platform.capabilityAllowed(prefs, 'insights', req.user) &&
          require('../controllers/dashboard.controller').canSeeFinancials(req.user) &&
          require('./ai-assist-largest-bill').canReadReceipts(req, 'recent_sales')
        ) {
          const options = [];
          for (const row of candidates.slice(0, 5)) {
            const number = String(row.sales_id ?? '');
            if (
              !/^[\p{L}\p{N}./_-]{1,64}$/u.test(number) ||
              candidates.filter((c) => String(c.sales_id) === number).length !== 1
            )
              continue;
            options.push({
              id: String(row._id),
              number,
              label: (fr ? 'Choisir' : 'Review') + ' · ' + (options.length + 1) + ' · ' + number,
            });
          }
          if (options.length) {
            const { outlet, zone, date, calendarDay: day } = dayScope;
            pendingChoice = { outlet, zone, date, day, locale: ref.window.locale, options };
            result.scope = { branch_id: outlet };
            result.suggestions = options.map((o) => o.label);
            result.answer += fr
              ? ' Ou choisissez un ticket ci-dessous.'
              : ' Or choose a receipt below.';
          }
        }
      } else if (candidates.length > 1) {
        result.answer =
          'More than one bill has that number. Open the intended receipt in Sales History.';
      } else if (ref.number && !sale) {
        result.answer = 'That bill number was not found in your available sales history.';
        if (
          returning &&
          !ref.window &&
          !customerMatch &&
          !ref.printed &&
          !ref.id &&
          !ref.fromModel &&
          !ref.change
        ) {
          awaitRefundReceipt(result, ref);
          result.answer += ' Check the number and enter it again.';
        }
      } else if (returning && ref.id && !sale) {
        result.answer =
          'The selected sale is no longer available in this outlet. Check the receipt number in Sales History.';
      } else if (returning && req.assistAccess.restaurant) {
        result.answer =
          'This outlet uses restaurant checkout. Open Sales History to review the bill with your manager.';
      } else if (returning && sale && (sale.sale_process === 'FullReturn' || !remaining.length)) {
        result.answer =
          'Bill ' + String(sale.sales_id || sale._id) + ' has no items remaining to return.';
      } else if (returning && ref.afterReturn && sale && !(sale.items_return > 0)) {
        result.answer =
          'No partial return is recorded on this bill. Review the items in Sales History before starting another return.';
      } else if (
        returning &&
        sale &&
        !['paid', 'completed'].includes(String(sale.payment_status).toLowerCase())
      ) {
        result.answer =
          'Bill ' + String(sale.sales_id || sale._id) + ' has no completed payment to refund.';
      } else if (sale) {
        if (windowLabel) {
          result.receipt_window = {
            outlet: String(filter.branch_id),
            receipt: String(sale._id),
            label: windowLabel,
          };
          windowLabel = String(sale.sales_id || sale._id) + ' · ' + windowLabel;
        }
        result.intent = returning ? 'sale_return' : 'sale_editor';
        if (ref.printed) printedNumber = String(sale.sales_id || sale._id);
        result.receipt_context = String(sale._id);
        if (returning) {
          result.presentation = returnReview(remaining);
          if (ref.damage || ref.chooseOnly) {
            result.refund_request = {
              selection: [],
              ...(ref.damage ? { damage: true } : {}),
              expected_return_count: sale.items_return,
            };
          } else if (ref.selectAll || ref.requested || ref.fromModel) {
            const skus = new Map();
            const keys = require('../utils/order-line');
            const translations = ref.localized ? new Map() : undefined;
            const labels = await refundLabels(db, filter, remaining, keys, skus, translations);
            const requested = ref.selectAll
              ? returnSelection.entireReceipt
              : ref.fromModel
                ? returnSelection.literalGoods(question, ref.goods, remaining, skus)
                : ref.requested;
            const draft = ref.change
              ? returnSelection.revise(
                  ref.change,
                  ref.prior,
                  remaining,
                  skus,
                  sale.items_return,
                  refundVersion.version(sale)
                )
              : returnSelection.resolve(
                  requested,
                  remaining,
                  skus,
                  sale.items_return,
                  translations,
                  {
                    singleCheckout:
                      Boolean(checkoutReceipt || ref.afterReturn) && sale.items.length === 1,
                  }
                );
            // A whole-receipt request with no resolvable line keys cannot be
            // preselected. Keep the standard bill preview for manual review.
            if (!ref.selectAll || draft.selection.length || ref.change)
              result.refund_request = draft;
            if (ref.change?.operation === 'quantity' || ref.change?.operation === 'replace') {
              const number = String(sale.sales_id || sale._id);
              if (draft.selection.length) {
                const lines = draft.selection.map((s) => s.quantity + ' × ' + labels.get(s.key));
                quantitySummary =
                  'Updated return for bill ' +
                  number +
                  ' - ' +
                  lines.join(', ') +
                  '. Preview the amount before confirming.';
              } else {
                quantitySummary =
                  ref.change.operation === 'replace'
                    ? 'I couldn’t match that swap on bill ' +
                      number +
                      '. Choose the items and quantities again. No refund was submitted.'
                    : 'I couldn’t apply that quantity to one selected item on bill ' +
                      number +
                      '. Choose the items and available quantities again. No refund was submitted.';
              }
            }
            if (
              draft.selection.length &&
              !ref.fromModel &&
              (ref.change || returnSelection.isExclusion(requested))
            ) {
              const selected = new Map(draft.selection.map((line) => [line.key, line.quantity]));
              const kept = remaining.flatMap((line) => {
                const key = keys.key(line);
                const left =
                  Math.round((Number(line.item_quantity) - (selected.get(key) || 0)) * 1000) / 1000;
                return left > 0 ? [left + ' × ' + labels.get(key)] : [];
              });
              if (kept.length)
                keepSummary =
                  'Keeping ' +
                  kept.join(', ') +
                  '. Review the other items before confirming the refund.';
            }
            if (draft.selection.length) {
              result.presentation = {
                ...result.presentation,
                title: 'Requested return',
                columns: ['Item', 'Return qty'],
                rows: draft.selection.map((s) => [labels.get(s.key), s.quantity]),
                note: undefined,
              };
            }
          }
          // A picker with no selected lines can still be answered in chat.
          // Bind that answer to the exact receipt shown, including price changes.
          if (result.refund_request && !ref.damage) {
            const version = refundVersion.version(sale);
            result.refund_request.expected_version = version;
            if (
              ref.change &&
              (ref.prior?.expected_version !== version ||
                ref.prior?.expected_return_count !== sale.items_return)
            )
              quantitySummary =
                'This bill has changed since your last review. Choose the items and quantities again. No refund was submitted.';
          }
        }
        result.answer = returning
          ? 'Preview the refund for bill ' +
            String(sale.sales_id || sale._id) +
            (canRecordRefund(req, prefs)
              ? '. Select the quantities, review the amount and confirm the refund.'
              : '. Choose Return Sale to record it in POS.')
          : (windowLabel
              ? 'The latest matching bill for ' + result.receipt_window.label + ' is '
              : ref.mine
                ? 'Your latest bill is '
                : currentId || ref.number
                  ? 'The selected bill is '
                  : 'The latest sale is bill ') +
            String(sale.sales_id || sale._id) +
            '. Choose Edit this bill to make your changes in POS, then review and save.';
      } else
        result.answer = returning
          ? currentId
            ? 'This receipt could not be found in your sales history.'
            : 'No recorded sale was found in this outlet.'
          : 'There are no recorded sales available to edit in this outlet.';
    }
    if (result.refund_request?.damage) {
      result.answer =
        'Choose the damaged items and quantities. Damaged units will stay out of sellable stock. Review the refund before confirming.';
    } else if (ref.chooseOnly && result.refund_request) {
      result.answer =
        'Choose the items and quantities for the partial refund. Review the amount before confirming.';
    } else if (quantitySummary) {
      result.answer = quantitySummary;
    } else if (result.refund_request) {
      result.answer = result.refund_request.selection.length
        ? keepSummary || 'Review the selected items and quantities before confirming the refund.'
        : ref.fromModel && !ref.goods
          ? 'Which items should I refund? Choose the quantities on this bill to preview the amount. This preview does not issue a refund.'
          : 'I couldn’t match every requested item and quantity on this bill. Choose the receipt lines and quantities to return.';
    }
    if (ref.printed && result.intent === 'sale_return') {
      result.answer =
        'Last confirmed bill in the print queue · ' +
        printedNumber +
        '. Direct prints may be missing. Check the receipt before confirming. ' +
        result.answer;
    }
    if (windowLabel && result.intent === 'sale_return') {
      const messages = {
        es:
          'Último comprobante · ' +
          windowLabel +
          '. Revisa los artículos y las cantidades antes de confirmar el reembolso.',
        pt:
          'Última venda · ' +
          windowLabel +
          '. Confira os itens e as quantidades antes de confirmar o estorno.',
      };
      if (ref.window.findOne || ref.window.chosenNumber)
        result.answer =
          ref.window.locale === 'fr'
            ? 'Reçu sélectionné · ' +
              windowLabel +
              '. Vérifiez les articles et les quantités avant de confirmer le remboursement.'
            : 'Selected receipt · ' + windowLabel + '. ' + result.answer;
      else
        result.answer =
          messages[ref.window.locale] ||
          'Latest matching receipt · ' + windowLabel + '. ' + result.answer;
    }
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    if (result.intent === 'sale_return' && result.receipt_context)
      result.refund_turn = await saveRefundFence(req, result, conversation_id, prefs);
    await platform.saveMessage(
      req,
      conversation_id,
      'assistant',
      pendingChoice ? { ...result, pending_dated_return: pendingChoice } : result
    );
    return { ...result, conversation_id };
  }
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const result = { intent: 'receipt_help', conversation_id };
  if (!req.assistAccess.cloud) {
    result.answer =
      ref.field === 'tax'
        ? 'With active Posnic Cloud, I can look up the tax on a saved receipt. You can also open it in Sales History.'
        : 'Printing from AI Assist requires active Posnic Cloud. You can open the receipt in Sales History and choose Print.';
    if (req.assistAccess.state === 'community') result.cloud_offer = 'signup';
    if (req.assistAccess.state === 'expired') result.cloud_offer = 'renew';
  } else {
    if (ref.field === 'tax') {
      if (
        !allowed(req.user, 'sales', 'read') ||
        !platform.capabilityAllowed(prefs, 'insights', req.user)
      )
        throw Object.assign(new Error('Your role cannot read receipt details.'), {
          statusCode: 403,
        });
    } else await authorize(req, prefs);
    const db = await Base.getDb(),
      filter = await saleFilter(req, db);
    if (ref.field === 'tax' && !ref.number && !ref.latestInOutlet && ref.position === undefined)
      priorReceipt = await platform.previousAnswer(req, req.body.conversation_id, {
        receiptTopic: true,
      });
    priorReceipt = await priorReport(req, prefs, priorReceipt, filter);
    const needsSelection =
      priorReceipt &&
      !priorReceipt.receipt_context &&
      (priorReceipt.recent_sales || ['receipt_help', 'recent_sales'].includes(priorReceipt.intent));
    if (customerMatch) filter.customer_id = customerMatch;
    if (ref.position !== undefined || needsSelection) {
      // Never fall back to an older checkout when a row must be selected.
      if (rankedId && /^[a-f\d]{24}$/i.test(rankedId)) filter._id = new ObjectId(rankedId);
    } else if (ref.number) {
      const numeric = Number(ref.number);
      const exact = {
        sales_id:
          Number.isSafeInteger(numeric) && String(numeric) === ref.number
            ? { $in: [ref.number, numeric] }
            : ref.number,
      };
      // Reports display the record ID when older receipts have no printed number.
      if (/^[a-f\d]{24}$/i.test(ref.number))
        filter.$or = [exact, { _id: new ObjectId(ref.number), sales_id: { $in: [null, ''] } }];
      else Object.assign(filter, exact);
    } else if (priorReceipt?.receipt_context && ObjectId.isValid(priorReceipt.receipt_context))
      filter._id = new ObjectId(priorReceipt.receipt_context);
    else if (
      !ref.latestInOutlet &&
      !ref.lastSale &&
      /^[a-f\d]{24}$/i.test(req.body.receipt_context || '')
    )
      filter._id = new ObjectId(req.body.receipt_context);
    else if (
      !ref.latestInOutlet &&
      prefs.store_conversations !== false &&
      /^[a-f\d]{24}$/i.test(req.body.conversation_id || '')
    ) {
      const chat = await db.collection('ask_posnic_conversations').findOne(
        { ...platform.scope(req), _id: new ObjectId(req.body.conversation_id) },
        {
          projection: {
            'messages.payload.checkoutKey': 1,
            'messages.payload.intent': 1,
            'messages.role': 1,
            'messages.at': 1,
          },
        }
      );
      const cutoff = retention.cutoffFor(prefs);
      const reviews = (chat?.messages || [])
        .filter(
          (message) =>
            message.role === 'assistant' &&
            message.payload?.intent === 'cash_sale_action' &&
            retention.isCurrent(message, cutoff)
        )
        .map((message) => message.payload.checkoutKey)
        .filter((key) => /^assist-cash-[a-f\d]{24}$/.test(key));
      if (reviews.length) {
        const sales = await db
          .collection('sales')
          .find(
            { ...filter, billing_transaction_id: { $in: reviews } },
            { projection: { billing_transaction_id: 1 } }
          )
          .toArray();
        const recorded = new Set(sales.map((sale) => sale.billing_transaction_id));
        const last = reviews.findLast((key) => recorded.has(key));
        if (last) filter.billing_transaction_id = last;
      }
    }
    if (
      !needsSelection &&
      ref.field === 'tax' &&
      ref.position === undefined &&
      !ref.latestInOutlet &&
      !filter._id &&
      !filter.billing_transaction_id &&
      !filter.sales_id &&
      !filter.$or &&
      /^[a-f\d]{24}$/i.test(req.body.receipt_context || '')
    )
      filter._id = new ObjectId(req.body.receipt_context);
    if (
      !ref.latestInOutlet &&
      !filter.sales_id &&
      !filter._id &&
      !filter.$or &&
      !filter.billing_transaction_id
    ) {
      if (ref.field === 'tax' && ref.lastSale && !needsSelection)
        result.suggestions = ['Tax on the latest sale in this outlet'];
      result.answer =
        ref.field === 'tax'
          ? 'Which receipt should I check? Ask “Tax on receipt” followed by its number.'
          : 'Which receipt should I print? Enter its number, for example “Print receipt BETA-1042”.';
      if (ref.position !== undefined)
        result.answer =
          'I couldn’t verify row ' +
          ref.position +
          ' in the last sales list.\n' +
          (ref.field === 'tax'
            ? 'Ask “Tax on receipt” followed by its number.'
            : 'Ask “Print receipt” followed by its number.');
    } else {
      if (ref.latestInOutlet) throughNow(filter);
      const cursor = db.collection('sales').find(filter, {
        projection: {
          sales_id: 1,
          ...(ref.field === 'tax'
            ? { tax: 1, currencyCode: 1, currencyDigits: 1, currency_code: 1, currency_digits: 1 }
            : {}),
        },
      });
      const hits = ref.latestInOutlet
        ? await cursor.sort({ date: -1, _id: -1 }).limit(1).toArray()
        : await cursor.limit(2).toArray();
      if (hits.length !== 1)
        result.answer = hits.length
          ? 'More than one bill matches. Open the intended bill in Sales History.'
          : ref.latestInOutlet
            ? 'There is no recorded sale available in this outlet.'
            : 'I couldn’t find that recorded receipt in this outlet. Check its receipt number.';
      else if (ref.field === 'tax') {
        const sale = hits[0],
          number = String(sale.sales_id ?? sale._id);
        const { currencyCode, currencyDigits } = require('../utils/currency').snapshot(sale);
        let currency = currencyCode;
        if (!currency) {
          const outlet = await db
            .collection('branches')
            .findOne(
              { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
              { projection: { currency: 1 } }
            );
          currency = require('../utils/currency-label').currencySymbol(outlet?.currency);
        }
        const amount =
          typeof sale.tax === 'number' || (typeof sale.tax === 'string' && sale.tax.trim() !== '')
            ? Number(sale.tax)
            : NaN;
        result.intent = 'receipt_tax';
        result.receipt_context = String(sale._id);
        result.answer = Number.isFinite(amount)
          ? 'Tax on receipt ' +
            number +
            ': ' +
            [currency, amount.toFixed(currencyDigits)].filter(Boolean).join(' ') +
            '.'
          : 'Receipt ' + number + ' does not have a recorded tax amount.';
      } else {
        result.intent = 'receipt_print_action';
        const number = String(hits[0].sales_id ?? '') || String(hits[0]._id);
        result.receipt_print = {
          id: String(hits[0]._id),
          number,
          auto: (await access.get(req)) === 'auto',
        };
        if (req.body.client?.surface === 'mobile')
          result.receipt_print.requestId = new ObjectId().toHexString();
        result.answer = 'Receipt ' + number + ' is ready to print.';
      }
    }
  }
  await platform.saveMessage(req, conversation_id, 'assistant', {
    intent: result.intent,
    answer: result.answer,
    ...(result.receipt_context ? { receipt_context: result.receipt_context } : {}),
    ...(result.receipt_print ? { receipt_context: result.receipt_print.id } : {}),
  });
  return result;
}
async function dispatch(req, res) {
  const prefs = await platform.getPreferences(req);
  await authorize(req, prefs);
  const verify = require('./ai-assist-verified-read').begin(req, prefs);
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.sendStatus(400);
  const db = await Base.getDb();
  const queue = req.body?.destination === 'till';
  if (queue && (!req.handsetDevice || !/^[a-f\d]{24}$/i.test(req.body.requestId || '')))
    return res
      .status(403)
      .json({ type: 'error', message: 'Use a paired handset and a current print request.' });
  const filter = await saleFilter(req, db);
  const readSale = () =>
    db
      .collection('sales')
      .findOne(
        { ...filter, _id: new ObjectId(req.params.id) },
        queue ? {} : { projection: { _id: 1 } }
      );
  const sale = await readSale();
  if (!sale)
    return res
      .status(404)
      .json({ type: 'error', message: 'This receipt is unavailable at this outlet.' });
  const needsApproval = req.body.confirmed !== true && (await access.get(req)) !== 'auto';
  const context =
    queue && !needsApproval
      ? await require('./mobile-pos').context({
          tenantContext: req.tenantContext,
          user: req.user,
          db,
        })
      : null;
  // Authorization can change while the receipt and till settings are loading.
  // Never upgrade a pending approval or dispatch a job after a shift closes.
  await verify();
  const mode = await access.requireMode(req, 'write');
  const confirm = needsApproval || (req.body.confirmed !== true && mode !== 'auto');
  const current = confirm ? sale : await readSale();
  await verifyReceiptShift(req, db, filter);
  if (!current)
    return res
      .status(404)
      .json({ type: 'error', message: 'This receipt is unavailable at this outlet.' });
  if (queue && !require('node:util').isDeepStrictEqual(sale, current))
    return res
      .status(409)
      .json({ type: 'error', message: 'The receipt changed. Review it again before printing.' });
  if (queue && !confirm) {
    const jobId = handsetJobId(req, sale._id, req.body.requestId);
    const payload = require('../helpers/bill-payload').buildBillPayload(sale, context.branch);
    payload.title = 'RECEIPT';
    if (
      sale.payment_status === 'Paid' &&
      sale.payment_mode === 'Cash' &&
      sale.sale_process !== 'PartialReturn'
    )
      payload.payments = [{ label: 'Cash', amount: payload.total }];
    const job = await require('./till-receipt-queue').enqueue(db, context, payload, jobId);
    return res.json({
      type: 'success',
      data: {
        id: String(sale._id),
        jobId: String(jobId),
        status: job.status,
        confirmationRequired: false,
      },
    });
  }
  res.json({ type: 'success', data: { id: String(sale._id), confirmationRequired: confirm } });
}
async function latestReturnCandidate(req, prefs) {
  if (
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !allowed(req.user, 'sales', 'read') ||
    !allowed(req.user, 'sales', 'write')
  )
    return null;
  const db = await Base.getDb();
  const filter = await saleFilter(req, db, { includeFullyReturned: true });
  throughNow(filter);
  const row = await db.collection('sales').findOne(filter, {
    sort: { date: -1, _id: -1 },
    projection: { _id: 1, sales_id: 1 },
  });
  return row ? { id: String(row._id), number: row.sales_id } : null;
}

// Read the posted receipt, including a fully returned latest sale. A return
// review in another conversation is neither a posted return nor a payment.
// Only a direct follow-up to an identified receipt can use its saved amounts.
// Never substitute a more recent bill or interpret a refund instruction as a read.
function returnAmountQuestion(question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:please |can you |could you )+/, '')
    .replace(/ (?:on|for|from) (?:this|that|the) (?:bill|sale|receipt|invoice)$/, '');
  if (
    /^(?:how much (?:did (?:we|i|you) (?:refund|give back)|(?:was|has been) refunded|did the customer get back)|what(?:'s| was| is) (?:the )?(?:refund amount|total refunded|refund))$/.test(
      text
    )
  )
    return 'refund';
  if (
    /^(?:how much did (?:the customer|they) (?:originally pay|pay(?: originally)?)|what(?:'s| was| is) (?:the )?original (?:total|amount|payment))$/.test(
      text
    )
  )
    return 'paid';
  const taxText = text.replace(/\bgst\b/g, 'tax');
  if (
    /^(?:how much tax (?:(?:was|has been) refunded|did (?:we|i|you) refund)|what(?:'s| was| is) (?:the )?(?:refunded tax|tax refunded))$/.test(
      taxText
    )
  )
    return 'refundedTax';
  if (
    /^(?:what(?:'s| was| is) (?:the )?|how much was (?:the )?)(?:original tax|tax before (?:the )?(?:return|refund))$/.test(
      taxText
    )
  )
    return 'originalTax';
  if (
    /^(?:how much (?:tax|gst) (?:is left|remains|is remaining)|what(?:'s| is) (?:the )?(?:remaining (?:tax|gst)|(?:tax|gst) after (?:the )?(?:refund|return)))$/.test(
      text
    )
  )
    return 'tax';
  if (
    /^(?:(?:what(?:'s| is)|how much is) (?:left|remaining)|what(?:'s| is) (?:the )?(?:remaining (?:total|amount)|total (?:left|remaining|after (?:the )?(?:return|refund))))$/.test(
      text
    )
  )
    return 'balance';
}

function reconciledAmounts(sale, branch, checkTax) {
  const { recordedCurrency, units } = require('./ai-assist-daily-ledger');
  const currency = recordedCurrency(sale, branch);
  if (
    !currency ||
    sale.return_refund_lock?.token ||
    sale.refund_reconciliation_pending ||
    sale.payment_correction_pending ||
    !['Paid', 'Completed'].includes(sale.payment_status) ||
    !['FullReturn', 'PartialReturn'].includes(sale.sale_process)
  )
    return;
  const digits = currency.currencyDigits;
  const amount = (value) => units(value, digits);
  const paid = amount(sale.sales_total),
    balance = amount(sale.items_total),
    refund = amount(sale.items_return_total),
    tax = amount(sale.tax);
  if (
    [paid, balance, refund, tax].includes(null) ||
    paid !== balance + refund ||
    (sale.sale_process === 'FullReturn' && (balance !== 0n || tax !== 0n)) ||
    (sale.payment_pending != null && amount(sale.payment_pending) !== 0n)
  )
    return;
  if (
    !Array.isArray(sale.items_return) ||
    !sale.items_return.length ||
    !Array.isArray(sale.return_refund_transactions)
  )
    return;
  // Return lines and the payment ledger record the same event. Pair by ID
  // and compare in minor currency units instead of adding them together.
  const sumTax = (lines) => {
    if (!Array.isArray(lines)) return null;
    let total = 0n;
    for (const line of lines) {
      const value = amount(line?.tax_amount);
      if (value === null) return null;
      total += value;
    }
    return total;
  };
  if (
    checkTax &&
    (sumTax(sale.items) !== tax || (sale.sale_process === 'PartialReturn' && !sale.items.length))
  )
    return;
  let refundedTax = 0n;
  const returns = new Map();
  for (const block of sale.items_return) {
    for (const entry of [block?.returnArray].flat()) {
      const value = amount(entry?.itemsTotalAmount);
      if (!entry?.returnId || value === null || returns.has(entry.returnId)) return;
      if (checkTax) {
        const allocated = sumTax(entry.returnValue);
        if (allocated === null || !entry.returnValue.length) return;
        refundedTax += allocated;
      }
      returns.set(entry.returnId, value);
    }
  }
  let sum = 0n;
  for (const entry of sale.return_refund_transactions) {
    const value = amount(entry?.amount);
    if (value === null || !returns.has(entry?.return_id) || returns.get(entry.return_id) !== value)
      return;
    returns.delete(entry.return_id);
    sum += value;
  }
  if (returns.size || sum !== refund) return;
  if (checkTax && refundedTax !== amount(sale.return_tax)) return;
  const money = (value) =>
    currency.currencyCode + ' ' + require('./ai-assist-stock-value').format(value, digits);
  return {
    paid: money(paid),
    balance: money(balance),
    refund: money(refund),
    tax: money(tax),
    ...(checkTax && { refundedTax: money(refundedTax), originalTax: money(tax + refundedTax) }),
  };
}

async function returnAmounts(req, prefs, question) {
  if (
    !req.assistAccess.cloud ||
    !req.body.conversation_id ||
    req.body.checkout_draft ||
    req.body.cart_review
  )
    return;
  const field = returnAmountQuestion(question);
  const checkTax = ['tax', 'refundedTax', 'originalTax'].includes(field);
  if (!field) return;
  const previous = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  if (
    !['sale_return', 'return_status', 'refund_print', 'receipt_tax'].includes(previous?.intent) ||
    !/^[a-f\d]{24}$/i.test(previous.receipt_context || '')
  )
    return;
  if (
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !allowed(req.user, 'sales', 'read')
  )
    throw Object.assign(new Error('Sales read and AI Assist insights access required.'), {
      statusCode: 403,
    });
  const verify = require('./ai-assist-verified-read').begin(req, prefs);
  const db = await Base.getDb();
  const filter = await saleFilter(req, db, { includeFullyReturned: true });
  throughNow(filter);
  filter._id = new ObjectId(previous.receipt_context);
  const sale = await db.collection('sales').findOne(filter, {
    projection: {
      ...require('./ai-assist-daily-ledger').currencyProjection,
      sales_id: 1,
      sales_total: 1,
      items_total: 1,
      items_return_total: 1,
      tax: 1,
      sale_process: 1,
      payment_status: 1,
      refund_reconciliation_pending: 1,
      payment_correction_pending: 1,
      payment_pending: 1,
      'return_refund_lock.token': 1,
      ...(checkTax && {
        return_tax: 1,
        'items.tax_amount': 1,
        'items_return.returnArray.returnValue.tax_amount': 1,
      }),
      'items_return.returnArray.returnId': 1,
      'items_return.returnArray.itemsTotalAmount': 1,
      'return_refund_transactions.return_id': 1,
      'return_refund_transactions.amount': 1,
    },
  });
  const branch = await db
    .collection('branches')
    .findOne(
      { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
      { projection: require('./ai-assist-daily-ledger').currencyProjection }
    );
  const values = sale && branch && reconciledAmounts(sale, branch, checkTax);
  await verify();
  const data = {
    intent: 'return_status',
    answer: 'I couldn’t verify the refund amounts. Check this bill in Sales History.',
  };
  if (sale) {
    data.receipt_context = previous.receipt_context;
    if (values) {
      const lines = {
        refund: 'Total refunded',
        paid: 'Originally paid',
        balance: 'Remaining total',
        tax: 'Remaining tax',
        refundedTax: 'Refunded tax',
        originalTax: 'Original tax',
      };
      data.answer =
        lines[field] +
        ' · ' +
        values[field] +
        '.\nBill ' +
        String(sale.sales_id || sale._id) +
        ' · ' +
        (field === 'balance'
          ? 'Total refunded ' + values.refund
          : 'Remaining total ' + values.balance) +
        '.';
    }
  }
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', data);
  return data;
}

async function recordedReturnStatus(req, prefs, tamil) {
  if (
    !req.assistAccess.cloud ||
    !platform.capabilityAllowed(prefs, 'insights', req.user) ||
    !allowed(req.user, 'sales', 'read')
  )
    throw Object.assign(new Error('Sales read and AI Assist insights access required.'), {
      statusCode: 403,
    });
  const db = await Base.getDb();
  const filter = await saleFilter(req, db, { includeFullyReturned: true });
  throughNow(filter);
  const sale = await db.collection('sales').findOne(filter, {
    sort: { date: -1, _id: -1 },
    projection: {
      sales_id: 1,
      sale_process: 1,
      multi_payment: 1,
      'items_return._id': 1,
      'return_refund_lock.token': 1,
      refund_reconciliation_pending: 1,
    },
  });
  if (!sale)
    return {
      intent: 'return_status',
      answer: tamil
        ? 'இந்தக் கடையில் பார்க்கக்கூடிய விற்பனை இல்லை.'
        : 'No recorded sale is visible in this outlet.',
    };
  const pending = sale.return_refund_lock?.token || sale.refund_reconciliation_pending;
  const state = pending
    ? 'pending'
    : sale.sale_process === 'FullReturn'
      ? 'full'
      : sale.sale_process === 'PartialReturn'
        ? 'partial'
        : sale.items_return?.length
          ? 'unknown'
          : 'none';
  const label = tamil
    ? {
        pending: 'ரிட்டர்ன் முடிவை உறுதிப்படுத்த முடியவில்லை. மீண்டும் பணம் கொடுக்க வேண்டாம்.',
        full: 'முழு ரிட்டர்ன் பதிவாகியுள்ளது.',
        partial: 'பகுதி ரிட்டர்ன் பதிவாகியுள்ளது.',
        unknown: 'விற்பனை வரலாற்றில் ரிட்டர்ன் விவரங்களைச் சரிபார்க்கவும்.',
        none: 'ரிட்டர்ன் பதிவாகவில்லை.',
      }
    : {
        pending: 'Return processing is unresolved. Check Sales History before issuing any payment.',
        full: 'Full return recorded.',
        partial: 'Partial return recorded.',
        unknown: 'Check the return entries in Sales History to confirm the status.',
        none: 'No return recorded.',
      };
  const prefix = tamil ? 'கடைசி பில்' : 'Latest bill';
  return {
    intent: 'return_status',
    receipt_context: String(sale._id),
    answer:
      prefix +
      ' ' +
      String(sale.sales_id || sale._id) +
      ' · ' +
      label[state] +
      (['partial', 'full'].includes(state) && splitPayment(sale)
        ? tamil
          ? '\nபணம் பல முறைகளில் பெறப்பட்டது. திருப்பிச் செலுத்தியதைத் தனியாகச் சரிபார்க்கவும்.'
          : '\nSplit payment. Verify repayment separately.'
        : tamil
          ? ' வரைவு அல்லது பணம் திருப்பிய நிலையை இது உறுதிப்படுத்தாது.'
          : ' I can’t confirm a draft or whether payment reached the customer.'),
  };
}

module.exports = {
  returnAmounts,
  refundReceiptReply,
  recordedReturnStatus,
  latestReturnCandidate,
  reference,
  previewRefund,
  confirmRefund,
  refundStatus,
  propose,
  dispatch,
  printStatus,
  savedReceiptAccess,
  refreshReturnHistory,
  canPrintReceipt,
};
