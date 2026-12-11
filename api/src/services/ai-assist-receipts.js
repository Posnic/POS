'use strict';
const { recordedSales, receiptSessionDates } = require('./ai-assist-recorded-sales');
const { ObjectId } = require('mongodb');
const Base = require('../models/base.model');
const access = require('./ai-assist-access');
const platform = require('./ask-posnic-platform.service');
const retention = require('./ask-posnic-retention.service');
const { allowed } = require('./ai-assist-operator');

function reference(question) {
  const command = question.trim().replace(/[.!?]$/, '');
  const request = command
    .toLowerCase()
    .replace(/^(?:(?:please|can you|could you|i want(?: to)?|i need(?: to)?)\s+)*/, '');
  if (
    /^(?:(?:do|make|issue|process)\s+)?(?:a\s+)?(?:full(?:y)?\s+)?(?:return|refund)\s+(?:(?:all (?:items (?:from|on) )?|for |of |on |the |my )*)(?:last|latest|most recent|previous)\s+(?:sales?|bills?|receipts?|invoices?)(?:\s+in full)?$/.test(
      request
    )
  )
    return { field: 'return' };
  if (
    /^(?:(?:please|can you|could you|i want to)\s+)*(?:edit|modify|correct|open)\s+(?:the\s+)?(?:last|latest|most recent)\s+(?:sales?|bills?|receipts?)(?:\s+(?:for editing|in (?:the )?editor|to edit))?$/i.test(
      command
    ) &&
    /\b(edit|editing|editor|modify|correct)\b/i.test(command)
  )
    return { field: 'editor' };
  const followup = request.match(
    /^(refund|return|edit|amend|correct|modify)\s+(?:it|(?:this|that)(?:\s+(?:one|sale|bill|receipt|invoice))?)(?:\s+in full)?$/
  );
  if (followup)
    return { field: /^(refund|return)$/.test(followup[1]) ? 'return' : 'editor', current: true };
  const taxQuestion = command.replace(/[’‘]/g, "'").trim();
  const namedTax = taxQuestion.match(
    /^(?:(?:what (?:is|was)|how much (?:is|was)) (?:the )?)?(?:tax|gst)(?: amount)? (?:on|for|of) (?:receipt|bill|invoice) #?([\w./-]{1,100})$/i
  );
  if (namedTax) return { field: 'tax', number: namedTax[1] };
  if (
    /^(?:(?:what(?:'s| is| was)|how much (?:is|was)) (?:the )?)?(?:(?:my |the )?(?:last|latest|previous|this|that) (?:sale|receipt|bill|invoice)(?:'s)? (?:tax|gst)(?: amount)?|(?:sales )?(?:tax|gst)(?: amount)? (?:on|for|of|in) (?:(?:my|the) )?(?:last|previous|this|that) (?:sale|receipt|bill|invoice))$/i.test(
      taxQuestion
    )
  )
    return { field: 'tax', lastSale: /\b(last|latest|previous)\b/i.test(taxQuestion) };
  const ordinal = command.match(
    /^(?:please\s+)?(?:reprint|print)\s+(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d{1,2}(?:st|nd|rd|th))\s+(?:one|receipt|bill)(?:\s+(?:on|in)\s+(?:the|that)\s+list)?$/i
  );
  if (ordinal) {
    const word = ordinal[1].toLowerCase();
    const position = /^\d/.test(word)
      ? parseInt(word, 10)
      : 'first second third fourth fifth sixth seventh eighth ninth tenth'
          .split(' ')
          .indexOf(word) + 1;
    return { position };
  }
  if (/^(?:please\s+)?(?:reprint|print)(?:\s+(?:that|this|it))?$/i.test(command))
    return { number: '' };
  if (
    /^(?:please\s+)?(?:reprint|print)\s+(?:(?:my|the|that)\s+)?last\s+(?:sale|bill|receipt)(?:\s+receipt)?$/i.test(
      command
    )
  )
    return { lastSale: true };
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
    allowed(req.user, 'pos', 'reprint_receipt')
  );
}
function checkReceiptPermission(req, prefs) {
  if (!canPrintReceipt(req, prefs))
    throw Object.assign(new Error('Your role needs sales and receipt reprint permission.'), {
      statusCode: 403,
    });
}
async function visibleSavedReceipts(req, rows) {
  const ids = new Set(
    rows.flatMap((row) =>
      (row.messages || [])
        .filter(
          (m) =>
            m.role === 'assistant' &&
            ['receipt_print_action', 'receipt_tax', 'sale_editor', 'sale_return'].includes(
              m.payload?.intent
            )
        )
        .map((m) => m.payload.receipt_context)
        .filter((id) => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id))
    )
  );
  if (!ids.size || !req.assistAccess?.cloud || !allowed(req.user, 'sales', 'read'))
    return new Set();
  if (req.user.access?.sales?.session_filter !== true) return ids;
  const db = await Base.getDb(),
    dates = await receiptSessionDates(req, db);
  if (!dates) return new Set();
  const sales = await db
    .collection('sales')
    .find(
      {
        ...recordedSales(),
        license: req.tenantContext.licenseId,
        branch_id: req.tenantContext.branchId,
        _id: { $in: [...ids].map((id) => new ObjectId(id)) },
        date: dates,
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  return new Set(sales.map((sale) => String(sale._id)));
}
function handsetJobId(req, saleId, requestId) {
  const { licenseId, branchId } = req.tenantContext;
  const hash = require('./mobile-pos').hash(
    [licenseId, branchId, req.user._id, req.handsetDevice, saleId, requestId].join(':')
  );
  return new ObjectId(hash.slice(0, 24));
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
  const sale = await db
    .collection('sales')
    .findOne({ ...(await saleFilter(req, db)), _id: new ObjectId(id) }, { projection: { _id: 1 } });
  const job =
    sale &&
    (await db
      .collection('printjobs')
      .findOne(
        { _id: handsetJobId(req, sale._id, requestId), branch_id: context.branchId },
        { projection: { status: 1 } }
      ));
  if (!job)
    return res.status(404).json({ type: 'error', message: 'This print request is unavailable.' });
  return res.json({ type: 'success', data: { id, status: job.status } });
}

async function saleFilter(req, db) {
  const scope = { license: req.tenantContext.licenseId, branch_id: req.tenantContext.branchId };
  const filter = { ...scope, ...recordedSales() };
  if (req.user.access?.sales?.session_filter === true) {
    filter.date = await receiptSessionDates(req, db);
    if (!filter.date)
      throw Object.assign(new Error('Open a current outlet session to access a receipt.'), {
        statusCode: 403,
      });
  }
  return filter;
}
async function propose(req, question, ref, prefs) {
  if (ref.field === 'editor' || ref.field === 'return') {
    const returning = ref.field === 'return';
    const result = { intent: 'receipt_help' };
    if (!req.assistAccess.cloud) {
      if (!platform.capabilityAllowed(prefs, 'help', req.user))
        throw Object.assign(new Error('AI Assist help is disabled for your role.'), {
          statusCode: 403,
        });
      result.answer = returning
        ? 'Open Sales History, select the last bill and choose Return Sale. Review the remaining quantities and refund before confirming.'
        : 'Open Sales History, select the latest bill and choose Edit this bill. Posnic Cloud can look up the bill for you.';
      result.cloud_offer = req.assistAccess.state === 'expired' ? 'renew' : 'signup';
    } else {
      if (
        !platform.capabilityAllowed(prefs, 'insights', req.user) ||
        !allowed(req.user, 'sales', 'read') ||
        !allowed(req.user, 'sales', 'write')
      )
        throw Object.assign(
          new Error('Your role needs sales read and write access to open the sale editor.'),
          { statusCode: 403 }
        );
      const db = await Base.getDb();
      const filter = await saleFilter(req, db);
      const currentId = ref.current
        ? (await platform.previousAnswer(req, req.body.conversation_id))?.receipt_context ||
          req.body.receipt_context
        : ref.id;
      if (ref.current && !/^[a-f\d]{24}$/i.test(currentId || '')) {
        const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
          question,
        });
        result.answer =
          'Which bill do you mean? Open the bill in Sales History, or ask me to show the latest sale first.';
        await platform.saveMessage(req, conversation_id, 'assistant', result);
        return { ...result, conversation_id };
      }
      if (currentId) filter._id = new ObjectId(currentId);
      const sale = await db.collection('sales').findOne(filter, {
        sort: { date: -1, _id: -1 },
        projection: { sales_id: 1 },
      });
      if (returning && req.assistAccess.restaurant) {
        result.answer =
          'This outlet uses restaurant checkout. Open Sales History to review the bill with your manager.';
      } else if (sale) {
        result.intent = returning ? 'sale_return' : 'sale_editor';
        result.receipt_context = String(sale._id);
        result.answer = returning
          ? 'Choose Return Sale for bill ' +
            String(sale.sales_id || sale._id) +
            '. Review the quantities still eligible for return and the refund amount before confirming in POS.'
          : (currentId ? 'The selected bill is ' : 'The latest sale is bill ') +
            String(sale.sales_id || sale._id) +
            '. Choose Edit this bill to make your changes in POS, then review and save.';
      } else
        result.answer = returning
          ? 'There are no recorded sales available to return in this outlet.'
          : 'There are no recorded sales available to edit in this outlet.';
    }
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    await platform.saveMessage(req, conversation_id, 'assistant', result);
    return { ...result, conversation_id };
  }
  let rankedId;
  if (
    ref.position !== undefined &&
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
      previous?.role === 'assistant' &&
      ['top_bills', 'largest_bill'].includes(previous.payload?.intent)
    )
      rankedId = previous.payload.ranked_receipts?.[ref.position - 1];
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
    if (ref.position !== undefined) {
      if (/^[a-f\d]{24}$/i.test(rankedId || '')) filter._id = new ObjectId(rankedId);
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
    } else if (!ref.lastSale && /^[a-f\d]{24}$/i.test(req.body.receipt_context || ''))
      filter._id = new ObjectId(req.body.receipt_context);
    else if (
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
      ref.field === 'tax' &&
      !filter._id &&
      !filter.billing_transaction_id &&
      !filter.sales_id &&
      !filter.$or &&
      /^[a-f\d]{24}$/i.test(req.body.receipt_context || '')
    )
      filter._id = new ObjectId(req.body.receipt_context);
    if (!filter.sales_id && !filter._id && !filter.$or && !filter.billing_transaction_id)
      result.answer =
        ref.field === 'tax'
          ? 'Which receipt should I check? Ask “Tax on receipt” followed by its number.'
          : 'Which receipt should I print? Enter its number, for example “Print receipt BETA-1042”.';
    else {
      const hits = await db
        .collection('sales')
        .find(filter, { projection: { sales_id: 1, ...(ref.field === 'tax' ? { tax: 1 } : {}) } })
        .limit(2)
        .toArray();
      if (hits.length !== 1)
        result.answer = hits.length
          ? 'More than one bill matches. Open the intended bill in Sales History.'
          : 'I couldn’t find that recorded receipt in this outlet. Check its receipt number.';
      else if (ref.field === 'tax') {
        const sale = hits[0],
          number = String(sale.sales_id ?? sale._id);
        const outlet = await db
          .collection('branches')
          .findOne(
            { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
            { projection: { currency: 1 } }
          );
        const currency = require('../utils/currency-label').currencySymbol(outlet?.currency);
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
            [currency, amount.toFixed(2)].filter(Boolean).join(' ') +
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
  await authorize(req, await platform.getPreferences(req));
  if (!/^[a-f\d]{24}$/i.test(req.params.id)) return res.sendStatus(400);
  const db = await Base.getDb();
  const queue = req.body?.destination === 'till';
  if (queue && (!req.handsetDevice || !/^[a-f\d]{24}$/i.test(req.body.requestId || '')))
    return res
      .status(403)
      .json({ type: 'error', message: 'Use a paired handset and a current print request.' });
  const sale = await db
    .collection('sales')
    .findOne(
      { ...(await saleFilter(req, db)), _id: new ObjectId(req.params.id) },
      queue ? {} : { projection: { _id: 1 } }
    );
  if (!sale)
    return res
      .status(404)
      .json({ type: 'error', message: 'This receipt is unavailable at this outlet.' });
  const confirm = req.body.confirmed !== true && (await access.get(req)) !== 'auto';
  if (queue && !confirm) {
    const mobile = require('./mobile-pos');
    const context = await mobile.context({ tenantContext: req.tenantContext, user: req.user, db });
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
module.exports = {
  reference,
  propose,
  dispatch,
  printStatus,
  visibleSavedReceipts,
  canPrintReceipt,
};
