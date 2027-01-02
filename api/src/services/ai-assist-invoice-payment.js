'use strict';

const { ObjectId } = require('mongodb');
const jwt = require('jsonwebtoken');
const { invoicesEnabled } = require('./ai-assist-invoice-access');
const platform = require('./ask-posnic-platform.service');
const invoiceSync = require('./invoice-sync');
const approvalDeadline = require('./ai-assist-approval-deadline');
const { currentSecret } = require('../db/tenant-context');
const { currencyCode } = require('../utils/currency-label');
const { receiptSessionDates } = require('./ai-assist-recorded-sales');
const audience = 'posnic-assist-invoice-payment';
const secret = () =>
  currentSecret('SESSION_SECRET', process.env.ASK_POSNIC_ACTION_SECRET || undefined);
const { spokenAmount } = require('./ai-assist-spoken-amount');
// Show the command language, but always sign and book the canonical tender.
const tenders = {
  en: ['Cash', 'Card', 'UPI', 'Cheque', 'Bank transfer'],
  hi: ['नकद', 'कार्ड', 'यूपीआई', 'चेक', 'बैंक ट्रांसफर'],
  ta: ['ரொக்கம்', 'கார்டு', 'யுபிஐ', 'காசோலை', 'வங்கி பரிமாற்றம்'],
};
const methods = Object.fromEntries(
  Object.values(tenders).flatMap((labels) =>
    labels.map((label, index) => [label.toLowerCase(), tenders.en[index]])
  )
);
const tenderSuffix = new RegExp(
  '(?:^| )(?:(?:by|in|via|using) )?(' + Object.keys(methods).join('|') + ')$',
  'iu'
);
const fail = (message, statusCode) => {
  throw Object.assign(new Error(message), { statusCode });
};

function terms(text) {
  if (!text) return {};
  // Normalize only the payment terms. Leave invoice identifiers untouched.
  const normalized = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[०-९]/gu, (digit) => String(digit.codePointAt(0) - 0x0966))
    .replace(/[௦-௯]/gu, (digit) => String(digit.codePointAt(0) - 0x0be6));
  const tender = tenderSuffix.exec(normalized);
  const method = tender ? { method: methods[tender[1].toLowerCase()] } : {};
  const value = tender ? normalized.slice(0, tender.index) : normalized;
  if (!value) return method;
  // Resolve an explicit payoff against the scoped invoice, never its original total.
  if (
    /^(?:the )?(?:(?:full|remaining|outstanding|entire) (?:balance|amount due)|balance(?: due)?|rest|remainder)$/i.test(
      value
    )
  )
    return { payoff: true, ...method };
  const numeric =
    /^(?:(INR|₹|Rs\.?) *)?((?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?)(?: *(Rs\.?|INR|₹|rupees?|रुपये|रुपया|ரூபாய்))?$/iu.exec(
      value
    );
  if (numeric)
    return {
      amount: Number(numeric[2].replace(/,/g, '')),
      ...((numeric[1] || numeric[3]) && { currency: 'INR' }),
      ...method,
    };
  const spoken = spokenAmount(value);
  if (!spoken) return null;
  return { amount: Number(spoken.amount), ...(spoken.rupees && { currency: 'INR' }), ...method };
}

function canCollect(req, prefs) {
  return (
    require('./ai-assist-invoice-list').canRead(req) &&
    require('./ai-assist-operator').allowed(req.user, 'sales', 'write') &&
    platform.capabilityAllowed(prefs, 'actions', req.user) &&
    prefs.allowed_actions.includes('sale_checkout')
  );
}

async function authorize(req) {
  await require('./ai-assist-access').requireMode(req, 'write');
  const prefs = await platform.getPreferences(req);
  if (!canCollect(req, prefs))
    fail('You need sales checkout permission to collect an invoice payment.', 403);
  if (!invoicesEnabled(req.assistFeatureValues))
    fail('Invoices are disabled for this outlet.', 403);
  return prefs;
}

// History stores the question prompts and reviewed balance, never the approval token.
// Resolve invoices and their original payments in batches for lists and detail.
// A local invoice alone cannot authorize a balance read from a reassigned sale.
async function savedPaymentAccess(req, prefs, rows) {
  const payments = new Set(),
    ids = new Map(),
    permitted = new Set();
  for (const row of rows)
    for (const { role, payload } of row.messages || []) {
      if (
        role !== 'assistant' ||
        ![
          'invoice_payment_details',
          'invoice_payment_review',
          'invoice_lookup',
          'invoice_receipt_check',
        ].includes(payload?.intent)
      )
        continue;
      payments.add(payload);
      if (
        payload.intent === 'invoice_receipt_check'
          ? !canCheckReceipt(req, prefs)
          : !canCollect(req, prefs)
      )
        continue;
      const draft = payload.invoice_payment_draft;
      const id = payload.intent === 'invoice_payment_details' ? draft?.id : payload.invoice_id;
      const source = payload.invoice_payment_source;
      if (
        payload.intent === 'invoice_payment_details' &&
        draft &&
        !draft.id &&
        !draft.number &&
        !draft.binding &&
        !source
      ) {
        permitted.add(payload); // No invoice selected yet.
        continue;
      }
      // Older payment messages cannot prove which sale supplied the balance.
      if (
        payload.intent !== 'invoice_lookup' &&
        (!source ||
          typeof source.sale !== 'string' ||
          !/^[a-f0-9]{24}$/.test(source.sale) ||
          typeof source.linked !== 'boolean')
      )
        continue;
      if (typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)) ids.set(payload, id.toLowerCase());
    }
  if (!payments.size || !req.assistAccess.cloud || !invoicesEnabled(req.assistFeatureValues))
    return (payload) => !payments.has(payload);
  if (ids.size) {
    const filter = await invoiceScope(req);
    if (!filter) return (payload) => !payments.has(payload);
    filter._id = { $in: [...new Set(ids.values())].map((id) => new ObjectId(id)) };
    const found = await req.db
      .collection('invoices')
      .find(filter, { projection: { invoice_id: 1, sale_id: 1, customer_id: 1 } })
      .toArray();
    const visible = new Map(found.map((row) => [String(row._id), row]));
    const pending = new Map();
    for (const [payload, id] of ids) {
      const invoice = visible.get(id);
      if (!invoice) continue;
      if (payload.intent === 'invoice_lookup') {
        permitted.add(payload);
        continue;
      }
      const source = payload.invoice_payment_source;
      if (
        source.sale !== String(invoice.sale_id) ||
        source.number !== String(invoice.invoice_id) ||
        (invoice.customer_id && source.customer !== String(invoice.customer_id))
      )
        continue;
      pending.set(payload, source);
    }
    if (pending.size) {
      const saleIds = [...new Set([...pending.values()].map((source) => source.sale))];
      const sales = await req.db
        .collection('sales')
        .find(
          {
            _id: { $in: saleIds.map((id) => new ObjectId(id)) },
            license: filter.license,
            branch_id: filter.branch_id,
          },
          { projection: { customer_id: 1, source_invoice_id: 1 } }
        )
        .toArray();
      const local = new Map(sales.map((row) => [String(row._id), row]));
      for (const [payload, source] of pending) {
        const sale = local.get(source.sale);
        if (
          sale &&
          String(sale.customer_id ?? '') === source.customer &&
          (source.linked
            ? String(sale.source_invoice_id) === ids.get(payload)
            : sale.source_invoice_id == null)
        ) {
          permitted.add(payload);
        }
      }
    }
  }
  return (payload) => !payments.has(payload) || permitted.has(payload);
}

async function invoiceScope(req) {
  const { branchId, licenseId } = req.tenantContext;
  const filter = { branch_id: branchId, license: licenseId };
  if (req.user.access?.sales?.session_filter === true) {
    filter.created_date = await receiptSessionDates(req, req.db);
    if (!filter.created_date) return null;
  }
  return filter;
}

async function findInvoice(req, draft) {
  const filter = await invoiceScope(req);
  if (!filter) fail('Open an outlet session to collect invoice payments.', 403);
  if (draft.id) filter._id = new ObjectId(draft.id);
  else filter.invoice_id = draft.number;
  const docs = await req.db.collection('invoices').find(filter).limit(2).toArray();
  return docs.length === 1 ? docs[0] : null;
}

// Normalize payment wording before parsing amounts. A receipt does not imply
// cash, and a reference number must not be mistaken for the amount received.
function collectionText(input) {
  const text = input
    .trim()
    .replace(/[.!?।]$/, '')
    .replace(/^(?:yeah|okay|ok|uh|um)[,\s]+/i, '')
    .replace(/^so[,\s]+/i, '')
    .replace(/\s*[\u2014,]\s*(?:uh|um)\s*[\u2014,]\s*/gi, ' ')
    .replace(/^(?:please|can you|could you)\s+/i, '')
    .replace(
      /^(?:i need to|i want to|i would like to|let me)\s+(?=(?:record|log|collect|apply|receive)\b)/i,
      ''
    )
    .replace(/^log (?:the )?(?=.+\breceived,? (?:for|on|against) invoice\b)/i, 'Record ')
    .replace(/, (?:yes,? )?(?:that['’]s right|that is correct)$/i, '');
  const dictated =
    /^(?:we|I)\s+(?:got|received)\s+(?:a\s+)?payment\s+(?:of\s+)?(.+?)\s+(?:for|against|on)\s+invoice\s+#?([\w./-]{1,100})[,\s]+(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:log|record|apply)\s+(?:that|it|this)$/i.exec(
      text
    );
  if (dictated) return 'Record ' + dictated[1] + ' for invoice ' + dictated[2];
  const localized =
    /^(?:मुझे\s+)?(?:(?:customer|கஸ்டமர்|ग्राहक)\s+)?(?:invoice|இன்வாய்ஸ்|இன்வாய்|इनवॉइस|इनवॉय)\s+#?([\w./-]{1,100}?)(?:\s+(?:ke liye|के लिए|पर)|[-\s]+க்கு)\s+(.+?)\s+(?:(?:received(?: amount)?|payment|भुगतान|प्राप्ति)\s+(?:record|दर्ज)\s+(?:karo|kijiye|करें|करो|करनी है)|(?:ரசீது|பணம்|(?:பணம் )?பெற்றதை)\s+பதிவு\s+(?:செய்யவும்|செய்|செய்யுங்கள்|செய்ய வேண்டும்))$/iu.exec(
      text
    );
  if (localized) return 'Record ' + localized[2] + ' for invoice ' + localized[1];
  return text
    .replace(
      /^(?:the\s+)?customer\s+(?:has\s+)?paid\s+(?=.+\s+(?:for|on|towards?|against)\s+(?:the\s+)?invoice\b)/i,
      'Record '
    )
    .replace(/^log\s+(?=(?:a\s+)?payment\b)/i, 'Record ')
    .replace(/\s+received,?\s+(?=(?:for|against|on|towards?)\s+invoice\b)/i, ' ');
}

async function paymentCurrency(req, sale) {
  const declared = sale.currencyCode || sale.currency_code || sale.currency;
  if (declared) return currencyCode(declared);
  const branch = await req.db
    .collection('branches')
    .findOne(
      { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
      { projection: { currency: 1, currencyCode: 1, currency_code: 1 } }
    );
  return currencyCode(branch?.currencyCode || branch?.currency_code || branch?.currency || '');
}

// The invoice ledger settles in hundredths. Do not silently round a finer
// balance or accept a fractional payment for a whole-unit currency.
function canSettle(sale, invoice, currency, amount) {
  const { policy, toMinor } = require('../utils/currency');
  const codes = [
    sale.currencyCode,
    sale.currency_code,
    invoice.currencyCode,
    invoice.currency_code,
  ].filter((v) => v != null && v !== '');
  if (codes.some((v) => v !== currency)) return false;
  // Older invoices may use the full dropdown label instead of the ISO field.
  for (const label of [sale.currency, invoice.currency]) {
    if (label == null || label === '') continue;
    const code = currencyCode(label);
    if (code && code !== currency) return false;
  }
  const precisions = [
    sale.currencyDigits,
    sale.currency_digits,
    invoice.currencyDigits,
    invoice.currency_digits,
  ].filter((v) => v != null);
  const digits = precisions[0] ?? policy({ currencyCode: currency }).currencyDigits;
  if (!Number.isInteger(digits) || digits < 0 || digits > 4 || precisions.some((v) => v !== digits))
    return false;
  const places = Math.min(2, digits);
  return [
    amount,
    sale.sales_total ?? sale.total ?? sale.items_total,
    sale.payment_pending,
    sale.partial_balance,
  ].every((v) => {
    if (v == null || v === '') return true;
    try {
      return toMinor(v, { currencyDigits: places }) / 10 ** places === Number(v);
    } catch {
      return false;
    }
  });
}

// Put explicit invoice and payment slots in the same order for the existing
// amount parser. Never infer a payment from a bare invoice number or tender.
function collectionRequest(text) {
  const leading =
    /^for (?:the )?invoice #?([\w./-]{1,100}),? ((?:record|collect|receive|apply) .+)$/i.exec(text);
  if (leading) text = leading[2] + ' for invoice ' + leading[1];
  const trailing =
    /^((?:record|collect|receive|apply) .+?) ((?:against|on|for|towards?|to) (?:the )?invoice #?[\w./-]{1,100})(?:(?: of | for |: *)(.+)| ((?:by|via|using|in) .+))$/i.exec(
      text
    );
  if (trailing) {
    const [, command, invoice, amount, method] = trailing;
    if (
      amount &&
      /^(?:record|collect|receive|apply) (?:a )?(?:customer )?payment$/i.test(command)
    ) {
      text = command + ' of ' + amount + ' ' + invoice;
    } else if (method && tenderSuffix.exec(method)?.index === 0) {
      text = command + ' ' + method + ' ' + invoice;
    }
  }
  return /^(?:please\s+)?(?:record|collect|receive|apply)\s+(?:(?:a\s+)?(?:customer\s+)?payment\s*(?:of\s+)?)?(.*?)\s*(?:against|on|for|towards?|to)\s+(?:(?:a|an|the|this)\s+)?(?:(?:outstanding|unpaid|overdue|open)\s+)?invoice(?:\s+#?([\w./-]{1,100}))?$/i.exec(
    text
  );
}

function canCheckReceipt(req, prefs) {
  return (
    require('./ai-assist-invoice-list').canReadInvoices(req) &&
    platform.capabilityAllowed(prefs, 'insights', req.user)
  );
}

function receiptQuestion(text) {
  const before =
    /^(?:did (?:the )?customer pay|has (?:the )?customer paid|did (?:we|you) receive|have (?:we|you) received) (.+?) (?:on|for|against|towards?) (?:the )?invoice #?([\w./-]{1,100})(?: (.+))?$/i.exec(
      text
    );
  if (before)
    return { number: before[2], filter: terms([before[1], before[3]].filter(Boolean).join(' ')) };
  const after = /^(?:was|is) (?:the )?invoice #?([\w./-]{1,100}) paid (.+)$/i.exec(text);
  if (after) return { number: after[1], filter: terms(after[2]) };
}

async function checkReceipt(req, { number, filter }) {
  const manual = {
    intent: 'help',
    answer:
      'Open Invoices and choose the invoice.\nCheck the payment history for the amount and payment method.',
  };
  if (!req.assistAccess?.cloud) return manual;
  if (!canCheckReceipt(req, await platform.getPreferences(req)))
    fail('Your role cannot read invoice reports.', 403);
  if (
    !filter ||
    filter.payoff ||
    (filter.amount != null && filter.amount <= 0) ||
    !(filter.amount > 0 || filter.method)
  )
    return manual;
  const invoice = await findInvoice(req, { number });
  if (!invoice || invoice.status === 'cancelled' || !invoice.sale_id)
    return {
      intent: 'receipt_help',
      answer: 'I could not identify one active invoice with that number in this outlet.',
    };
  const sale = await invoiceSync.loadInvoiceSale(invoice.sale_id, invoice._id, req.tenantContext);
  const snapshot = invoiceSync.snapshotFromSale(sale);
  if (
    !snapshot ||
    (invoice.customer_id && String(invoice.customer_id) !== String(sale.customer_id)) ||
    (await invoiceSync.paymentReviewIssue(sale))
  )
    return manual;
  const currency = await paymentCurrency(req, sale);
  if (
    !currency ||
    !canSettle(sale, invoice, currency, filter.amount) ||
    (filter.currency && filter.currency !== currency)
  )
    return manual;
  // The initial checkout and later invoice receipts are different records.
  // Only attest a receipt if both sides carry the same request, amount and method.
  const receipts = invoice.payments ?? [],
    entries = sale.invoice_payment_receipts ?? [];
  if (!Array.isArray(receipts) || !Array.isArray(entries)) return manual;
  const verified = new Map();
  for (const entry of entries) {
    if (!entry?.requestId || verified.has(entry.requestId)) return manual;
    verified.set(entry.requestId, entry);
  }
  let count = 0;
  for (const row of receipts) {
    const entry = verified.get(row?.request_id);
    if (
      !entry ||
      entry.amount !== row.amount ||
      entry.input?.method !== row.method ||
      !Number.isFinite(row.amount) ||
      row.amount <= 0
    )
      return manual;
    verified.delete(row.request_id);
    if (
      (!filter.method || row.method === filter.method) &&
      (filter.amount == null || row.amount === filter.amount)
    )
      count++;
  }
  if (
    verified.size ||
    !Number.isFinite(snapshot.balance) ||
    snapshot.balance < 0 ||
    Number(invoice.balance) !== snapshot.balance ||
    invoice.balance == null ||
    invoice.balance === ''
  )
    return manual;
  const description = [
    filter.amount != null && currency + ' ' + filter.amount.toFixed(2),
    filter.method,
  ]
    .filter(Boolean)
    .join(' ');
  return {
    intent: 'invoice_receipt_check',
    invoice_id: String(invoice._id),
    invoice_payment_source: {
      sale: String(sale._id),
      linked: sale.source_invoice_id != null,
      number: String(invoice.invoice_id),
      customer: String(sale.customer_id ?? ''),
    },
    answer:
      'Invoice ' +
      number +
      ' · Receipt check for ' +
      description +
      '\n' +
      (count
        ? count +
          ' matching invoice receipt' +
          (count === 1 ? '' : 's') +
          ' recorded. Balance ' +
          currency +
          ' ' +
          snapshot.balance.toFixed(2) +
          '.'
        : 'No matching invoice receipt found. Check the original sale for checkout payments.'),
  };
}

function paymentGuidance(text) {
  if (!/\binvoice\b/i.test(text)) return;
  if (/\b(?:do not|don['’]t|never)\s+(?:record|collect|apply|take|receive|log)\b/i.test(text))
    return 'No payment was recorded from this request.';
  if (
    /\b(?:supplier|vendor) invoice\b/i.test(text) &&
    /^(?:(?:i|we) (?:already )?paid |(?:record|log|add|enter|save) (?:a )?(?:(?:vendor|supplier) )?payment\b)/i.test(
      text
    )
  )
    return 'Open Purchases and choose the supplier invoice.\nCheck existing payments before recording the amount paid. Nothing was recorded here.';
  if (!/^(?:record|collect|apply|receive)\b/i.test(text)) return;
  if (/\brefund\b/i.test(text))
    return 'Review the payment and refund separately.\nNothing was recorded or refunded.';
}

async function prepare(req, question) {
  const text = collectionText(question);
  const guidance = paymentGuidance(text);
  if (guidance) return { intent: 'help', answer: guidance };
  const receipt = receiptQuestion(
    /\?\s*$/.test(question)
      ? question
          .trim()
          .slice(0, -1)
          .replace(/\s+/g, ' ')
          .replace(/^(?:the )?customer (?:has )?paid /i, 'Did the customer pay ')
      : text
  );
  if (receipt) return checkReceipt(req, receipt);
  const match = collectionRequest(text);
  let draft;
  const customerPayment =
    /^(?:record|collect|receive|apply|take) (?:a |the )?(?:customer payment|payment from (?:a |the )?customer)(?: of (.+))?$/i.exec(
      text
    );
  if (customerPayment) {
    const parsed = terms(customerPayment[1]);
    if (!parsed)
      return {
        intent: 'receipt_help',
        answer: 'Please include the invoice number, payment amount and method.',
      };
    draft = parsed;
  } else if (match) {
    const parsed = terms(match[1].trim());
    if (!parsed)
      return {
        answer:
          (match[1].match(/\b(?:cash|card|upi|cheque|bank transfer)\b/gi) || []).length > 1
            ? 'I found more than one payment method. Enter one amount and one method for this invoice.'
            : 'Enter one amount in the invoice currency, the invoice number and the payment method.',
        intent: 'receipt_help',
      };
    draft = { ...parsed, number: match[2] };
    if (!draft.number && /^[a-f0-9]{24}$/i.test(req.body.invoice_context || ''))
      draft.id = req.body.invoice_context;
  } else {
    const parsed = terms(text);
    const number = /^(?:invoice\s+#?|#)([\w./-]{1,100})$/i.exec(text);
    if (!req.body.conversation_id) return null;
    // An unparseable amount with a tender can be a correction. Never reuse
    // the previous amount or treat the tender as a payment breakdown query.
    const retry =
      !parsed &&
      !number &&
      /^(?:[₹$€£]|[a-z]{2,3}\.? *)?[+-]?\d/iu.test(text) &&
      tenderSuffix.test(text);
    if (!parsed && !number && !retry) return null;
    const previous = await platform.previousAnswer(req, req.body.conversation_id);
    if (!previous?.invoice_payment_draft) return null;
    draft = {
      ...previous.invoice_payment_draft,
      ...(number ? { number: number[1], id: undefined } : parsed),
    };
    if (retry) {
      delete draft.amount;
      delete draft.payoff;
      delete draft.method;
      delete draft.currency;
    }
    // A fixed receipt and a payoff are alternative instructions. Before the
    // invoice is chosen, keep only the latest explicit amount instruction.
    if (parsed?.amount != null) delete draft.payoff;
    else if (parsed?.payoff) delete draft.amount;
    else if (draft.payoff && draft.amount != null) {
      // Older drafts may contain both with no record of which came last.
      delete draft.payoff;
      delete draft.amount;
    }
  }
  if (
    !req.assistAccess?.cloud &&
    ['community', 'unknown'].includes(req.assistAccess?.state) &&
    (match || customerPayment)
  )
    return {
      intent: 'help',
      answer:
        req.assistAccess.state === 'unknown'
          ? 'Cloud access is unverified. Nothing was recorded.\nOpen Invoices, choose the unpaid invoice and select Record payment.'
          : 'Open Invoices and choose the unpaid invoice.\nSelect Record payment and enter only what you received. Nothing was recorded.',
    };
  const prefs = await authorize(req);
  const privateReview = prefs.store_conversations === false;
  const detected = require('./ai-assist-review-language').commandLanguage(question);
  if (detected) draft.language = detected;
  const language = ['hi', 'ta'].includes(draft.language) ? draft.language : 'en';
  const locale = language === 'en' ? {} : { invoice_payment_language: language };
  // Without stored turns a method-only reply cannot recover this draft.
  const together = {
    en: 'Chat history is off. Enter the invoice number, amount and payment method together in one message.',
    hi: 'चैट इतिहास बंद है। इनवॉइस नंबर, राशि और भुगतान का तरीका एक ही संदेश में लिखें।',
    ta: 'அரட்டை வரலாறு முடக்கப்பட்டுள்ளது. இன்வாய்ஸ் எண், தொகை மற்றும் பணம் செலுத்திய முறையை ஒரே செய்தியில் உள்ளிடவும்.',
  }[language];
  const ask = (answer, paymentSource) => ({
    ...(paymentSource && { invoice_payment_source: paymentSource, privateReview }),
    intent: 'invoice_payment_details',
    answer: privateReview ? together : answer,
    invoice_payment_draft: draft,
    ...locale,
  });
  if (!draft.id && !draft.number)
    return ask('Which invoice is this payment for? Enter “invoice” followed by its number.');
  const invoice = await findInvoice(req, draft);
  if (!invoice)
    return {
      intent: 'receipt_help',
      answer: 'I could not identify one invoice with that number in this outlet.',
    };
  draft.id = String(invoice._id);
  const number = invoice.invoice_id;
  if (!invoice.sale_id || invoice.status === 'cancelled')
    return {
      intent: 'invoice_lookup',
      invoice_id: draft.id,
      answer: 'Open invoice ' + number + ' to review its status before collecting payment.',
    };
  const sale = await invoiceSync.loadInvoiceSale(invoice.sale_id, invoice._id, req.tenantContext);
  const issue = sale && (await invoiceSync.paymentReviewIssue(sale));
  if (issue)
    return {
      intent: 'invoice_lookup',
      invoice_id: draft.id,
      answer:
        issue === 'pending'
          ? 'An earlier payment for invoice ' +
            number +
            ' is unfinished. Do not collect again. Check the original payment and receipt first.'
          : 'Check the customer ledger for invoice ' +
            number +
            ' before collecting payment. The sale needs one matching debit.',
    };
  const snapshot = invoiceSync.snapshotFromSale(sale);
  if (!snapshot || snapshot.balance <= 0)
    return {
      intent: 'invoice_lookup',
      invoice_id: draft.id,
      answer: 'There is no collectible balance available for invoice ' + number + '.',
    };
  if (draft.payoff) {
    draft.amount = snapshot.balance;
    delete draft.payoff;
  }
  const currency = await paymentCurrency(req, sale);
  if (
    !currency ||
    !canSettle(sale, invoice, currency, draft.amount) ||
    (invoice.customer_id && String(invoice.customer_id) !== String(sale.customer_id))
  )
    return {
      intent: 'invoice_lookup',
      invoice_id: draft.id,
      answer:
        'Check the customer, currency and amount precision on invoice ' +
        number +
        ' before collecting a payment.',
    };
  if (draft.currency && draft.currency !== currency)
    return {
      intent: 'receipt_help',
      answer:
        'The requested currency differs from the invoice currency. Review the invoice before recording a payment.',
    };
  // A method-only reply must not transfer a pending amount to a changed
  // sale or silently collect it again after another till has settled it.
  const identity = invoiceSync.paymentIdentity(sale, invoice);
  const binding = require('node:crypto')
    .createHash('sha256')
    .update(JSON.stringify([draft.id, String(sale._id), identity, snapshot.balance, currency]))
    .digest('hex');
  if (draft.binding && draft.binding !== binding)
    return {
      intent: 'invoice_lookup',
      invoice_id: draft.id,
      answer:
        'The invoice or its balance changed while you were entering the payment. Check recent payments and start again. Nothing was recorded here.',
    };
  draft.binding = binding;
  const paymentSource = {
    sale: String(sale._id),
    linked: sale.source_invoice_id != null,
    number: String(number),
    customer: String(sale.customer_id ?? ''),
  };
  if (draft.amount == null)
    return ask(
      'How much was received for invoice ' +
        number +
        '? The balance is ' +
        currency +
        ' ' +
        snapshot.balance.toFixed(2) +
        '.',
      paymentSource
    );
  const { error } = invoiceSync.paymentAmount(draft.amount, snapshot.balance);
  if (error) {
    delete draft.amount;
    const prompt = ask(error + '. What amount was received?', paymentSource);
    if (privateReview) prompt.answer = error + '. ' + together;
    return prompt;
  }
  const received = currency + ' ' + draft.amount.toFixed(2);
  if (!draft.method)
    return {
      ...ask(
        {
          hi: 'इनवॉइस ' + number + ' के लिए ' + received + ' का भुगतान कैसे मिला?',
          ta: 'இன்வாய்ஸ் ' + number + 'க்கான பணம் ' + received + ' எப்படி கிடைத்தது?',
          en:
            'How was the payment received for invoice ' +
            number +
            '? Amount received · ' +
            received,
        }[language],
        paymentSource
      ),
      ...(!privateReview && { suggestions: tenders.en.slice() }),
    };
  // Bind the visible invoice and amounts to the same signed decision on every retry.
  const collection = {
    request_id: new ObjectId().toHexString(),
    branch_id: String(req.tenantContext.branchId),
    invoice_id: draft.id,
    number: String(number),
    method: draft.method,
    currency,
    amount: Math.round(draft.amount * 100),
    due: Math.round(snapshot.balance * 100),
  };
  const sign = (conversation) =>
    jwt.sign(
      {
        ...platform.scope(req),
        conversation: privateReview ? null : conversation,
        invoice: draft.id,
        sale: String(sale._id),
        amount: draft.amount,
        method: draft.method,
        identity,
        balance: snapshot.balance,
        request_id: collection.request_id,
        collection,
      },
      secret(),
      { algorithm: 'HS256', audience, expiresIn: '10m' }
    );
  const remaining = currency + ' ' + (snapshot.balance - draft.amount).toFixed(2);
  const label = tenders[language][tenders.en.indexOf(draft.method)];
  return {
    intent: 'invoice_payment_review',
    invoice_payment_source: { ...paymentSource, request: collection.request_id },
    ...locale,
    invoice_id: draft.id,
    sign,
    privateReview,
    collection,
    summary: {
      hi: 'इनवॉइस ' + number + ' के भुगतान की पुष्टि करें।',
      ta: 'இன்வாய்ஸ் ' + number + 'க்கான பண வரவை உறுதிசெய்யவும்.',
      en: 'Confirm the payment received for invoice ' + number + '.',
    }[language],
    presentation: {
      version: 1,
      title: 'Invoice ' + number,
      columns: ['Payment method', 'Received', 'Remaining balance'],
      rows: [[draft.method, received, remaining]],
    },
    answer: {
      hi:
        'इनवॉइस ' +
        number +
        ' के लिए ' +
        label +
        ' से मिला ' +
        received +
        ' का भुगतान दर्ज करें? बकाया ' +
        remaining +
        ' रहेगा।',
      ta:
        'இன்வாய்ஸ் ' +
        number +
        'க்கு ' +
        label +
        ' மூலம் பெற்ற பணம் ' +
        received +
        ' பதிவு செய்யலாமா? மீதித் தொகை ' +
        remaining +
        '.',
      en:
        'Record ' +
        received +
        ' by ' +
        draft.method +
        ' against invoice ' +
        number +
        '? The remaining balance will be ' +
        remaining +
        '.',
    }[language],
  };
}

// Without chat history, keep one short-lived approval per operator, outlet
// and invoice. Do not persist the prompt, balance, tender or raw scope.
function privateKey(req, invoice) {
  return require('node:crypto')
    .createHmac('sha256', secret())
    .update(JSON.stringify([audience, platform.scope(req), invoice]))
    .digest('hex');
}

async function rememberPrivateReview(req, invoice, request) {
  const approvals = req.db.collection('assist_invoice_approvals');
  const key = { _id: privateKey(req, invoice) };
  if (!request) {
    // A new partial instruction retires the previous ready-to-confirm amount.
    await approvals.deleteOne(key);
    return;
  }
  await approvals.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await approvals.updateOne(
    key,
    { $set: { request, expires: new Date(Date.now() + 600000) } },
    { upsert: true }
  );
}

// Read only the identifiers of saved turns. A later amount prompt for this
// invoice also retires the previous review, even before a method is chosen.
async function checkLatestPayment(req, review, prefs) {
  if ((review.conversation === null) !== (prefs.store_conversations === false))
    fail('Chat history settings changed. Request a fresh payment review.', 409);
  if (review.conversation === null) {
    const approval = await req.db.collection('assist_invoice_approvals').findOne({
      _id: privateKey(req, review.invoice),
      request: review.request_id,
      expires: { $gt: new Date() },
    });
    if (!approval) fail('This payment review is no longer current. Request a new review.', 409);
    return;
  }
  if (!/^[a-f0-9]{24}$/i.test(review.conversation)) fail('Request a fresh payment review.', 409);
  const chat = await req.db.collection('ask_posnic_conversations').findOne(
    { _id: new ObjectId(review.conversation), ...platform.scope(req) },
    {
      projection: {
        'messages.role': 1,
        'messages.payload.intent': 1,
        'messages.payload.invoice_id': 1,
        'messages.payload.invoice_payment_draft.id': 1,
        'messages.payload.invoice_payment_source.request': 1,
      },
    }
  );
  const latest = chat?.messages?.findLast(
    ({ role, payload }) =>
      role === 'assistant' &&
      ((payload?.intent === 'invoice_payment_review' && payload.invoice_id === review.invoice) ||
        (payload?.intent === 'invoice_payment_details' &&
          payload.invoice_payment_draft?.id === review.invoice))
  );
  if (latest?.payload.invoice_payment_source?.request !== review.request_id)
    fail('This payment review is no longer current. Check the latest invoice details.', 409);
}

async function confirm(req, res) {
  const prefs = await authorize(req);
  const verifyAccess = require('./ai-assist-verified-read').beforeWrite(
    req,
    prefs,
    invoicesEnabled
  );
  let review;
  try {
    review = jwt.verify(req.body.token, secret(), { algorithms: ['HS256'], audience });
  } catch {
    fail('Review the invoice payment again.', 400);
  }
  if (Object.entries(platform.scope(req)).some(([key, value]) => review[key] !== value))
    fail('Review this payment in the original outlet and operator account.', 403);
  const invoice = await findInvoice(req, { id: review.invoice });
  if (!invoice || invoice.status === 'cancelled' || String(invoice.sale_id) !== review.sale)
    fail('The invoice changed. Review the payment again.', 409);
  const sale = await invoiceSync.loadInvoiceSale(invoice.sale_id, invoice._id, req.tenantContext);
  if (
    !sale ||
    !review.collection ||
    review.identity !== invoiceSync.paymentIdentity(sale, invoice) ||
    review.collection.currency !== (await paymentCurrency(req, sale))
  )
    fail('The customer, invoice or currency changed. Review the payment again.', 409);
  // A cashier's session can close or move while the ledger is being read.
  // Use the signed invoice ID, and never restart a payment after the claim.
  req.verifyAssistPayment = async ({ newClaim } = {}) => {
    const current = await findInvoice(req, { id: review.invoice });
    if (
      !current ||
      current.status === 'cancelled' ||
      String(current.sale_id) !== review.sale ||
      invoiceSync.paymentIdentity(sale, current) !== review.identity
    )
      fail('The invoice changed. Review the payment again.', 409);
    if (newClaim) await checkLatestPayment(req, review, prefs);
    await verifyAccess();
    if (!approvalDeadline.current(review)) fail('Review the invoice payment again.', 409);
  };
  req.assistPaymentFilter = approvalDeadline.filter(review);
  req.assistPaymentIdentity = review.identity;
  if (Object.hasOwn(req.body, 'collection')) {
    if (
      !review.collection ||
      !require('node:util').isDeepStrictEqual(req.body.collection, review.collection) ||
      String(invoice.invoice_id) !== review.collection.number
    )
      fail('The payment details changed. Review this invoice again.', 409);
    req.assistCollection = review.collection;
  }
  req.params.id = review.invoice;
  req.assistInvoiceBalance = review.balance;
  req.assistInvoiceSale = review.sale;
  req.body = { amount: review.amount, method: review.method, request_id: review.request_id };
  return require('../controllers/invoices.controller').payment(req, res);
}

async function proposal(req, command, question = command) {
  const data = await prepare(req, command);
  if (!data) return null;
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const { sign, privateReview, collection, ...message } = data;
  const invoice_payment_review = sign?.(conversation_id);
  await platform.saveMessage(req, conversation_id, 'assistant', message);
  if (privateReview) {
    const invoice = collection?.invoice_id ?? message.invoice_payment_draft.id;
    await rememberPrivateReview(req, invoice, collection?.request_id);
  }
  const response = { ...message, invoice_payment_review, collection, conversation_id };
  delete response.invoice_payment_source;
  return response;
}

module.exports = { proposal, confirm, savedPaymentAccess };
