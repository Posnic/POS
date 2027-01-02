'use strict';
const { localRegister } = require('../utils/register-authority');
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const Base = require('../models/base.model');
const access = require('./ai-assist-access');
const { checkoutLanguage } = require('./ai-assist-languages');
const { commandLanguage, localizedReview, reviewCopy } = require('./ai-assist-review-language');
const platform = require('./ask-posnic-platform.service');
const money = require('../utils/currency');
const drafts = require('./ask-posnic-sale-draft.service');
const {
  chatLines,
  checkoutLines,
  spokenNumber,
  measure,
  startsWithQuantity,
  hasTrailingSpokenQuantity,
  cartQuantity,
} = require('./ai-assist-order-lines');
const { allowed } = require('./ai-assist-operator');
const { computeLineTax } = require('./tax-engine');
const dashboard = require('../controllers/dashboard.controller');
const sales = require('../controllers/sales.controller');
const { getRequestDeviceId } = require('../utils/device-id.util');
const { REGISTER_STATUS } = require('../constants/registers.constants');
class WalkInUnavailable extends Error {
  constructor() {
    super('Choose an active walk-in customer for this outlet, or select a customer in New Sale.');
    this.statusCode = 400;
  }
}
const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};

function tenderMinor(value, settings) {
  const digits = money.policy(settings).currencyDigits;
  const text = String(value);
  if (
    !['string', 'number'].includes(typeof value) ||
    !/^\d+(?:\.\d+)?$/.test(text) ||
    (text.split('.')[1]?.length || 0) > digits
  )
    fail('Enter a cash amount with up to ' + digits + ' decimal places.');
  try {
    return money.toMinor(value, settings);
  } catch {
    fail('Enter a valid cash amount.');
  }
}
function ungroupAmount(amount) {
  const whole = amount.split('.')[0];
  if (whole.includes(',') && !/^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})$/.test(whole))
    return null;
  return amount.replace(/,/g, '');
}

function splitParts(text) {
  return (
    text
      .trim()
      .replace(/[.!?]$/, '')
      // A comma between digits belongs to an amount, subject to grouping validation.
      .split(/(?:(?<!\d),|,(?!\d))\s*(?:and\s+)?|\s+and\s+/i)
      .map((part) => part.trim())
  );
}
function allocationClause(text) {
  return (
    /\b(?:rest|remainder|remaining|balance|equally|evenly)\b/i.test(text) ||
    (/\d/.test(text) && splitParts(text).length > 1)
  );
}

// Only the immediately preceding split prompt can supply missing payment
// context. Keep amount validation and allocation in the normal tender path.
function spokenParts(question) {
  const text = question.trim().replace(/[.!]$/, '');

  const part =
    /(?:(?:(?:₹|inr|rs\.?)\s*)?\d+(?:,\d+)*(?:\.\d{1,4})?|(?:the\s+)?(?:rest|remainder|balance|remaining(?:\s+amount)?))\s+(?:(?:by|in|via|on|with|using)\s+)?(?:cash|upi|(?:debit |credit )?card)|(?:cash|upi|(?:debit |credit )?card)\s+(?:(?:₹|inr|rs\.?)\s*)?\d+(?:,\d+)*(?:\.\d{1,4})?/iy;
  const separator = /(?:,\s*(?:and\s+)?|\s+(?:and\s+)?)/iy;
  const parts = [];
  let pos = 0;
  while (pos < text.length) {
    part.lastIndex = pos;
    const match = part.exec(text);
    if (!match) return;
    parts.push(match[0]);
    if (part.lastIndex === text.length) break;
    separator.lastIndex = part.lastIndex;
    if (!separator.test(text) || separator.lastIndex === text.length) return;
    pos = separator.lastIndex;
  }
  if (parts.length < 2) return;
  return parts.join(' and ');
}

// Reallocate a displayed split without touching the sale or collecting payment.
// The normal split editor checks permissions, enabled tenders and the live total.
function splitCorrection(question) {
  const text = question.trim().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  const move =
    /^(?:please )?(?:move|shift) (₹|inr |rs\.? )?(\d+(?:,\d+)*(?:\.\d+)?) from (cash|card|upi) to (cash|card|upi)$/i.exec(
      text
    );
  if (move) return { move };
  const combine =
    /^(?:please )?(?:move|switch) (?:the )?(cash|card|upi) (?:part|portion|share) to (cash|card|upi)$/i.exec(
      text
    );
  if (combine) return { move: [text, null, null, combine[1], combine[2]] };
  const reset =
    /^(?:please )?(?:change|set) (cash|card|upi) to ((?:₹|inr |rs\.? )?\d+(?:,\d+)*(?:\.\d+)?) and (?:put )?(?:the )?(?:rest|balance) (?:on|in|by|to) (cash|card|upi)$/i.exec(
      text
    );
  if (reset) return { parts: reset[1] + ' ' + reset[2] + ' and the rest by ' + reset[3] };
  const change = /^(?:actually,? |make it |change (?:the )?split to )(.+)$/i.exec(text);
  if (!change) return;
  const parts = spokenParts(change[1]);
  if (parts) return { parts };
}

function shiftSplit(bill, [, currency, value, source, target]) {
  const { canonical } = require('./payment-methods');
  const from = canonical(source),
    to = canonical(target);
  const amounts = new Map(
    Object.entries(bill.allocation).map(([method, amount]) => [method, money.toMinor(amount, bill)])
  );
  if (from === to || !amounts.has(from) || !amounts.has(to))
    fail('Choose two different payment methods already on this split.');
  if (currency && money.policy(bill).currencyCode !== 'INR')
    fail('Use the currency shown on this bill.');
  const amount = value === null ? amounts.get(from) : tenderMinor(ungroupAmount(value), bill);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > amounts.get(from))
    fail('Move a positive amount no greater than the source payment, or enter a new split.');
  amounts.set(from, amounts.get(from) - amount);
  amounts.set(to, amounts.get(to) + amount);
  if (!amounts.get(from)) amounts.delete(from);
  if (amounts.size === 1) return { payment_method: to, replace_split: true };
  return {
    split_payments: Array.from(amounts, ([method, minor]) => ({
      method,
      amount: money.fromMinor(minor, bill).toFixed(bill.currencyDigits ?? 2),
    })),
  };
}

function spokenSplit(normalized, methods) {
  if (/^(?:equally|evenly)[.!]?$/i.test(normalized))
    return 'evenly between ' + methods.join(' and ');
  const tender = splitTender(normalized);
  const actual = tender?.split.map((p) => require('./payment-methods').canonical(p.method));
  if (!actual || actual.length !== methods.length || !methods.every((m) => actual.includes(m)))
    fail('Choose at least two different enabled payment methods and enter one amount for each.');
  return normalized;
}

function splitTender(text) {
  const raw = text.trim().replace(/[.!?]$/, '');
  const equal =
    /^(?:equally|evenly)\s+(?:(?:between|across|among)\s+)?(.+)$/i.exec(raw) ||
    /^(?:(?:between|across|among)\s+)?(.+?)\s+(?:equally|evenly)$/i.exec(raw);
  if (equal) {
    const names = splitParts(equal[1]);
    if (names.length < 2 || names.some((name) => !/^[\p{L}][\p{L}\d -]*$/u.test(name))) return null;
    return { even: true, split: names.map((method) => ({ method })) };
  }
  const parts = splitParts(text);
  if (parts.length < 2) return null;
  const split = [];
  let remainder;
  for (const part of parts) {
    const residual =
      /^(?:the\s+)?(?:rest|remainder|balance|remaining(?:\s+amount)?)\s+(?:(?:by|via|on|in|with|using)\s+)?([\p{L}][\p{L} -]*)$/iu.exec(
        part
      );
    if (residual) {
      if (remainder) fail('Choose one payment method for the remaining balance.');
      remainder = { method: residual[1], remainder: true };
      continue;
    }
    let amount, method, currency;
    const first =
      /^(₹|INR|Rs\.?)?\s*(\d+(?:,\d+)*(?:\.\d{1,4})?)\s+(?:by\s+|in\s+)?([\p{L}][\p{L} -]*)$/iu.exec(
        part
      );
    const last =
      /^([\p{L}][\p{L} -]*?)\s+(?:(₹|INR|Rs\.?)\s*)?(\d+(?:,\d+)*(?:\.\d{1,4})?)$/iu.exec(part);
    if (first) [, currency, amount, method] = first;
    else if (last) [, method, currency, amount] = last;
    else return null;
    amount = ungroupAmount(amount);
    if (amount === null) return null;
    split.push({ amount, method, rupees: Boolean(currency) });
  }
  // Resolve the balance only after all explicitly entered amounts.
  if (remainder) split.push(remainder);
  return { split };
}
// A price supplied with a cart instruction is a constraint on an outlet item.
// It never authorizes a catalogue edit or a price override.
function pricedBasket(question) {
  const command = question.trim().replace(/^(?:(?:please|could you|can you|would you)\s+)*/i, '');
  const suffix =
    /\s+(?:at|for)\s+(?:(?:₹|INR|Rs\.?)\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*(?:rupees?|INR|Rs\.?))(?:\s+each)?(?:\s+for cash)?[.!?]?$/iu.exec(
      command
    );
  if (!suffix) return null;
  const prefix = command.slice(0, suffix.index);
  const cart =
    /^(?:add|put)\s+(.+?)\s+(?:to|in|into)\s+(?:(?:my|this|the|our|the current|current)\s+)?(?:cart|basket|bill)$/i.exec(
      prefix
    );
  const sale =
    /^(?:(?:add|make|start|create|record)\s+(?:a\s+)?sale(?:\s+(?:of|for))?|sell|ring up)\s+(.+)$/i.exec(
      prefix
    );
  const product = (cart || sale)?.[1].trim();
  if (
    !product ||
    /\b(?:coupon|discount|refund|return|credit|payment|purchase|quotation)\b/i.test(product)
  )
    return null;
  return {
    orderText: product + ' at INR ' + (suffix[1] || suffix[2]) + ' each',
    priced: true,
    addToCart: Boolean(cart),
    product,
    quote: suffix[1] || suffix[2],
  };
}
// Normalize only explicit checkout commands. Keep all basket text for outlet
// resolution and pricing, including quantities, variants and quoted prices.
// Counter shorthand requires an explicit cash tender and a quantity on
// every line. Keep product spelling intact for outlet catalog resolution.
// Accept an explicitly labelled count after a product, including "Tea
// three boxes". The unit remains part of the query for catalog validation.
function counterLine(part, localCounts) {
  const words = part.trim().split(/\s+/);
  const unit = words.length > 2 && drafts.sellingUnit(words.at(-1)) ? words.pop() : '';
  const last = words.at(-1);
  const amount = localCounts?.get(last.toLowerCase()) ?? spokenNumber(last);
  if (
    words.length > 1 &&
    amount > 0 &&
    !startsWithQuantity(part) &&
    (unit || localCounts?.has(last.toLowerCase()))
  ) {
    return amount + ' ' + words.slice(0, -1).join(' ') + (unit ? ' ' + unit : '');
  }
  return part;
}

function counterLanguage(command) {
  // Only interpret transliterated counts with an explicit cash ending.
  // Preserve units, product names and alternatives for the catalog picker.
  const payment =
    /(?:,\s*|\s+|\u2014)(?:sab(?:hi)? )?cash (?:mein(?: (?:lelo|add karo|denge))?|se(?: katega)?|dena(?: hai)?|ah)[?!.]*$/i.exec(
      command
    );
  if (!payment) return command;
  const counts = new Map();
  for (const words of [
    'ek do teen chaar paanch chhe saat aath nau das',
    'oru rendu moonru naalu anju aaru ezhu ettu onbadhu pathu',
  ])
    words.split(' ').forEach((word, index) => counts.set(word, index + 1));
  const order = command
    .slice(0, payment.index)
    .replace(/^jaldi karo,\s*/i, '')
    .replace(/ (?:le lo|lelo|ke liye bill bana dijiye)$/i, '');
  const parts = order.split(/,\s*(?:aur )?|\s+aur\s+/i).map((part) =>
    counterLine(
      part.replace(/^(\S+)(?=\s)/, (word) => counts.get(word.toLowerCase()) || word),
      counts
    )
  );
  if (parts.some((part) => !startsWithQuantity(part))) return command;
  return parts.join(', ') + ', cash';
}

function countedCashOrder(command) {
  command = counterLanguage(command);
  if (
    /^(?:(?:please|can you|could you|would you)\s+)*(?:sell|(?:add|create|record|make|do|process)\s+(?:(?:a|one|new)\s+)?sales?)\b/i.test(
      command
    )
  )
    return;
  const text = command
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/^(?:(?:can you|could you|please) )+/i, '')
    .replace(
      /^(?:ring up |(?:next|new) sale\s*[:\u2014-]\s*|add |process |(?:can|could|may) (?:i|we) (?:get|have) |i want |i(?:['\u2019]d| would) like )/i,
      ''
    )
    .replace(/^(?:(?:a )?new sale with cash|pay (?:in |with )?cash) for (.+)$/i, '$1, cash');
  // Keep payment language out of the item search. The basket must still
  // pass the action exclusions and counted-line checks below.
  const suffix =
    /(?:[,\u2014?!]\s*|\.?\s+)(?:please[,\u2014]?\s*)?(?:(?:can|could|may) i (?:have (?:that|it) )?|i(?:['\u2019]d| would) like to |i['\u2019]ll )?(?:(?:please )?(?:ring up and |process )?(?:quick )?(?:pay(?:ing)?|paid|charge)(?: by| in| with| to)? |(?:please )?(?:process )?with |in |for |ring up and )?cash(?: only| payment| transaction| sale)?(?:,? (?:please|thanks)|, now)?$/i.exec(
      text
    );
  if (!suffix) return;
  const order = text
    .slice(0, suffix.index)
    .replace(/(?:,? please|,|[?!])$/i, '')
    .trim();
  if (
    /[;?!:%₹$]|\b(?:not|no|never|don['\u2019]t|if|or|without|except|instead|cancel|refund|return|paid|credit|upi|card|discount|change|split|cash|purchase|sales?|report|yesterday|today|receipt|bills?|expense|balance)\b/i.test(
      order
    )
  )
    return;
  const labelled = /^([^,]+),\s*(\d+(?:\.\d{1,3})?)\s*(?:qty|quantity)$/i.exec(order);
  if (labelled && !startsWithQuantity(labelled[1])) return labelled[2] + ' x ' + labelled[1];
  const parts = order.split(/,\s*(?:and\s+)?|\s+and\s+/i);
  if (parts.every((part) => startsWithQuantity(part) || hasTrailingSpokenQuantity(part)))
    return order;
  if (parts.length > 1 && parts.every((part) => /^[^\d,]+\s+[1-9]\d?$/.test(part))) return order;
  const labelledParts = parts.map((part) => counterLine(part));
  if (labelledParts.every((part) => startsWithQuantity(part) || hasTrailingSpokenQuantity(part)))
    return labelledParts.join(', ');
}

function checkoutCommand(question) {
  const command = question
    .trim()
    .replace(/^(?:uh|um|erm|hey)[,\s]+/i, '')
    .replace(
      /^(?:can|could) (?:I|we|you) (?:get (?:this|that) done|do (?:this|that))\s*[\u2014,:-]\s*/i,
      ''
    )
    .replace(/^(?:wait|sorry|actually|um|uh)\s*[\u2014,:-]\s*/i, '')
    .replace(/^I(?:['’]d| would) like to\s+/i, '');
  const postfix =
    /^(.+?)(?:\s+(?:ka|ki|ke|का|की)|[-\s]+(?:க்கு|க்கான))\s+(?:cash|कैश|கேஷ்)\s+(?:sales?|सेल|சேல்ஸ்|சேல்)\s+(?:(?:record|रिकॉर्ड|ரெக்கார்ட்)\s+)?(?:karo|kijiye|करो|करें|செய்யவும்|பண்ணுங்க)[.!?।]?$/iu.exec(
      command
    );
  if (
    postfix &&
    !/(?:^|\s)(?:if|or|not|don't|nahi|mat|ya|अगर|मत|नहीं|या|வேண்டாம்|அல்லது)(?:\s|$)/iu.test(
      postfix[1]
    )
  ) {
    return 'record sale for ' + postfix[1] + ' for cash';
  }
  const counted = countedCashOrder(command);
  return counted ? 'sell ' + counted + ' for cash' : command;
}
// Parse only an explicit cash clause at the end. A unit price, item number
// or a bare amount must never become the cash received. Keep the amount as
// text until the branch currency and precision have been checked.
function cashClause(text) {
  const leading =
    /(?:[.,;]\s*|\s+)(?:and\s+)?(?:(?:the\s+)?customer\s+)?(?:received?|take|collect|paid|tendered|gave(?:\s+me)?)\s+((?:(?:₹|INR|Rs\.?)\s*)?[\d.,]+|[a-z\d][a-z\d\s-]{0,139}?)\s+(?:in\s+)?cash[.!?]?$/iu;
  const labelled =
    /(?:[.,;]\s*|\s+)(?:and\s+)?(?:(?:(?:the\s+)?customer\s+)?paid\s+(?:in\s+)?cash|cash\s+(?:received|tendered|paid))\s*:?\s*((?:(?:₹|INR|Rs\.?)\s*)?[\d.,]+?|[a-z\d][a-z\d\s-]{0,139}?)[.!?]?$/iu;
  const end = leading.exec(text) || labelled.exec(text);
  if (!end) return;
  const basket = text.slice(0, end.index).trim();
  if (
    /\b(?:not|never|don['’]t|without|if|or|split|paid|received|tendered|refund|cancel)\b/i.test(
      basket
    )
  )
    return;
  const value = end[1];
  const amount = /^(?:(₹|INR|Rs\.?)\s*)?(\d+(?:,\d+)*(?:\.\d{1,4})?)$/iu.exec(value);
  if (!amount) {
    const tender = require('./ai-assist-spoken-amount').spokenAmount(value);
    if (tender) return { basket, tender };
    return;
  }
  const normalized = ungroupAmount(amount[2]);
  if (normalized === null) return;
  return { basket, tender: { amount: normalized, rupees: Boolean(amount[1]) } };
}

function deferredBasket(question) {
  const match =
    /^(?:please )?(?:just )?(?:sell|ring up) (?:the )?(.+?)(?:,?\s+(?:but |and )?)(?:(?:do not|don['’]t|without) (?:take|taking|collect|collecting|process|processing) |hold off (?:on )?(?:taking |collecting |processing )?)(?:a |the |any )?payments?(?: yet| for now)?[.!?]*$/i.exec(
      question.trim()
    );
  if (
    !match ||
    /\b(?:cash|paid|upi|credit|pay|payment|checkout|discount|stock|tax|refund|return)\b|[@₹$;]/i.test(
      match[1]
    )
  )
    return;
  return { orderText: match[1], addToCart: true, holdRequested: true };
}

// An explicit review request is never a tender, hold or payment instruction.
function cashReviewRequest(question) {
  // A first-person order with an explicit cash method can open a review.
  // Keep availability questions, supplier orders and tender amounts separate.
  const spoken =
    /^(?:(?:uh|um|hey),? )?i(?: want to|['’]d like to| would like to) place an order for (.+?)(?:, (?:actually,? )?(?:(?:uh|um),? )?cash payment| (?:with|in|for) cash)[.!]?$/i.exec(
      question.trim()
    );
  if (
    spoken &&
    /\b(?:supplier|vendor|delivery|deliver|order|tomorrow|reserve|account|pickup|with|on|actually|later|received|tendered|collect|paid|send|cash|buy|restock|deposit)\b/i.test(
      spoken[1]
    )
  )
    return;
  const match =
    spoken ||
    /^(?:(?:can|could|would) you |please )?(?:make|prepare|create|start) (?:a |the )?cash (?:bill|sale) for (.+?)(?:,? and (?:(?:leave|keep) (?:it|the bill)|set (?:it|the bill) aside) for (?:review|checking)| for (?:my )?review(?: only)?)$/i.exec(
      question.trim().replace(/[?.!]+$/, '')
    );
  if (
    !match ||
    !startsWithQuantity(match[1]) ||
    /\b(?:for|to|from|then|confirm|complete|post|send|reserve|hold|park|pay|charge|payment|customer|price|tax|at|instead|unless|except)\b|[@+=\n]/i.test(
      match[1]
    )
  )
    return;
  const orderText = countedCashOrder(match[1] + ', cash');
  if (orderText) return { orderText, reviewOnly: true };
}

function parse(question) {
  const review = cashReviewRequest(question);
  if (review) return review;
  const deferred = deferredBasket(question);
  if (deferred) return deferred;
  const cash = cashClause(question.trim());
  question = checkoutCommand(cash ? cash.basket + ' for cash' : question);
  const split =
    /(?:[.,;]\s*|\s+(?:and\s+)?)(?:split(?:\s+(?:the\s+)?payment)?|pay(?:ing)?)\s+(.+)$/iu.exec(
      question
    );
  let tender = split ? splitTender(split[1]) || undefined : undefined,
    suffix;
  // A failed allocation must not turn the last method into payment for the entire sale.
  if (split && !tender && allocationClause(split[1])) return null;
  // Require an explicit method marker so "sell one gift card" stays an item.
  const electronic =
    !tender &&
    /(?:,\s*|\s+)(?:(?:and\s+)?(?:pay|paying|paid|payment)\s+(?:(?:in|by|via|using|with)\s+)?|(?:for|by|via|using|with)\s+)((?:(?:credit|debit)\s+)?card|upi)(?:\s+payment)?[.!?]?$/i.exec(
      question
    );
  const method = electronic && require('./payment-methods').canonical(electronic[1]);
  if (method) question = question.slice(0, electronic.index) + ' for cash';
  const priced = pricedBasket(question);
  if (priced)
    return cash
      ? { ...priced, tender: cash.tender }
      : method
        ? { ...priced, tender: { method } }
        : priced;
  // A counted addition can start a review. Existing cart edits are handled
  // first by reviseFromChat. Never interpret stock movements as a checkout.
  const countedSale = question.match(/^(?:please )?sell\s+(\S+)\s+(.+)$/i);
  const spokenSale =
    countedSale && (spokenNumber(countedSale[1]) || measure(countedSale[1] + ' ' + countedSale[2]));
  if (!method && !tender && (spokenSale || /^(?:please )?add\s/i.test(question))) {
    const line = cartEdit(spokenSale ? 'add ' + countedSale[1] + ' ' + countedSale[2] : question);
    if (
      line?.adding &&
      line.text &&
      startsWithQuantity(line.text) &&
      !/\b(?:to|from|for|into|at|more|new|stock|inventory|catalog|items?|products?|orders?|purchases?|customers?|employees?|suppliers?|cash|payments?|sales?|if|or|not|without|discount|tax|gst|points?|credit|price|balance|expenses?)\b|[%@₹$]/i.test(
        line.text
      )
    )
      return { orderText: line.text, addToCart: true };
  }
  if (tender) suffix = split;
  else if (cash) tender = cash.tender;
  const request = suffix ? question.slice(0, suffix.index).trimEnd() + ' for cash' : question;
  const match = request
    .trim()
    .match(
      /^(?:(?:please|can you|could you|would you)\s+)*(?:(?:add|create|record|process|make|do|ring up)\s+(?:(?:a|one|new)\s+)?sales?(?:\s+(?:of|for))?|sell|ring up)\s+([\s\S]+?)(?:,\s*|\s+)(?:(?:and\s+)?(?:pay|paid|payment)\s+(?:in\s+|by\s+)?cash|(?:for|in|by|with)\s+cash(?:\s+payment)?|(?:and\s+)?cash\s+payment|cash)(?:\s+(?:done|over))?[.!?]?$/i
    );
  return match ? { orderText: match[1].trim(), tender: method ? { method } : tender } : null;
}
async function creditRequest(req, question) {
  const start =
    /^(?:(?:please|can you)\s+)*(?:create|start|record|make) (?:a )?credit sale for (this customer|customer (.+?))[.!?]?$/i.exec(
      question
    );
  const order =
    /^(?:sell|bill) ([\s\S]+?) on credit to (this customer|customer (.+?))[.!?]?$/i.exec(question);
  const lines =
    !start &&
    !order &&
    req.body.conversation_id &&
    (startsWithQuantity(question.replace(/^add\s+/i, '')) || hasTrailingSpokenQuantity(question));
  if (!start && !order && !lines) return null;
  if (req.assistAccess?.state === 'community' && (start || order)) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const guide = {
      intent: 'help',
      answer:
        'In New Sale, select the customer and add the items.\nOpen Pay and check the amount to leave on credit. No sale was saved.',
    };
    await platform.saveMessage(req, conversation_id, 'assistant', guide);
    return { ...guide, conversation_id };
  }
  const prior = req.body.conversation_id
    ? await platform.previousAnswer(req, req.body.conversation_id)
    : null;
  if (lines && prior?.intent !== 'credit_sale_items') return null;
  await authorize(req);
  await requireCreditAccess(req);
  const named = start?.[2] || order?.[3];
  const customerId =
    named?.match(/^#([a-f0-9]{24})$/i)?.[1] ||
    (!named && (lines ? prior.customer_id : req.body.customer_context || prior?.customer_id));
  const customers = new (require('../repositories/customer.repository'))();
  let customer;
  if (ObjectId.isValid(customerId)) customer = await customers.findById(customerId);
  else if (named) {
    const filter = await require('./ai-assist-largest-bill').customerFilter(req.tenantContext, {
      name: named,
    });
    const hits = await req.db
      .collection('customers')
      .find(filter, { projection: { name: 1 } })
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (hits.length === 1) customer = hits[0];
  }
  if (!customer)
    return {
      intent: 'receipt_help',
      answer:
        'Open the customer record or give the exact customer name so I can prepare the credit sale.',
    };
  const id = String(customer._id);
  if (order || lines)
    return propose(req, question, {
      orderText: order?.[1] || question.replace(/^add\s+/i, ''),
      tender: { creditCustomer: id },
    });
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const response = {
    intent: 'credit_sale_items',
    conversation_id,
    customer_id: id,
    scope: { branch_id: String(req.tenantContext.branchId) },
    answer: 'Which items and quantities should I bill on credit to ' + customer.name + '?',
  };
  await platform.saveMessage(req, conversation_id, 'assistant', response);
  return response;
}
function requireCustomerPricing(req) {
  if (req.user.access?.customer?.read === false || !allowed(req.user, 'customer', 'read'))
    fail('Your role needs customer read access to use saved customer pricing.', 403);
}

function creditEnabled(values) {
  return ['true', '1', 'enable', 'enabled', 'yes', 'on'].includes(
    String(values?.module_credit_enable ?? true).toLowerCase()
  );
}

async function requireCreditAccess(req) {
  if (!allowed(req.user, 'customer', 'read') || !creditEnabled(req.assistFeatureValues))
    fail('Customer credit must be enabled and your role needs customer read access.', 403);
}
async function authorize(req, checkout = false) {
  await access.requireMode(req, 'write');
  if (req.assistAccess.restaurant) fail('Use KOT and settle the existing ticket.', 403);
  const prefs = await platform.getPreferences(req);
  if (
    !allowed(req.user, 'sales', 'write') ||
    !platform.capabilityAllowed(prefs, 'actions', req.user) ||
    !prefs.allowed_actions.includes('sale_draft')
  )
    fail('Your role cannot record sales through AI Assist.', 403);
  if (checkout && !prefs.allowed_actions.includes('sale_checkout'))
    fail('Checkout is disabled in AI Assist settings. Ask a shop administrator to enable it.', 403);
  return prefs;
}
function outletCurrency(branch) {
  const currency = money.policy(branch);
  // Pricing, the customer-facing label and the posted sale must agree. This
  // runs both when preparing the basket and when repricing it at confirmation.
  const labelCode = money.policy(branch.currency || '').currencyCode;
  const codes = [branch.currencyCode, branch.currency_code, labelCode].filter(Boolean);
  if (codes.some((code) => code !== currency.currencyCode)) {
    fail('Outlet currency settings conflict. Check the currency before making a sale.');
  }
  // A symbol such as $ cannot distinguish CAD from USD. Bind reviews to
  // the declared code so a same-precision change still requires new approval.
  const label = labelCode ? branch.currency : currency.currencyCode || branch.currency || '';
  return { currency, label };
}

function priceBasket(branch, lines, discountPercent = 0) {
  const { currency, label } = outletCurrency(branch);
  const { amount, tax, rows } = pricedLines(currency, lines);
  const header = require('./sale-header').calculateSaleHeader(
    { extra_discount_type: 'percent', extra_discount: discountPercent },
    amount,
    { roundOff: branch.roundOff, branchSettings: branch }
  );
  return { currency, label, amount, tax, header, rows };
}

// The user can revise the count. Everything that determines the unit
// price must still match the quote before we carry a discount forward.
function quoteBasis(branch, line, currency) {
  return {
    item: String(line.item_id),
    name: line.item_name,
    unit: line.unit || '',
    price: line.unit_price,
    tax: line.tax_value,
    type: line.tax_type,
    amount: line.discount_amount || 0,
    percent: line.discount_percentage || 0,
    currency: currency.currencyCode || '',
    digits: currency.currencyDigits,
    rounding: branch.roundOff === true,
  };
}

// A basket handoff must preserve every quoted quantity as well as the
// item's pricing terms. A single-item quote still allows count revisions.
function basketBasis(branch, lines, currency) {
  return lines.map((line) => ({ ...quoteBasis(branch, line, currency), qty: line.qty }));
}

function pricedLines(currency, lines) {
  const { sumSaleLines } = require('./sale-header');
  const rows = [];
  for (const line of lines) {
    const sellingPrice = money.fromMinor(money.toMinor(line.unit_price, currency), currency);
    const priced = computeLineTax({
      currencyFactor: currency.factor,
      itemAmount: line.qty * sellingPrice,
      sellingPrice,
      itemQuantity: line.qty,
      itemTax: line.tax_value,
      taxType: line.tax_type,
      discountAmount: line.discount_amount || 0,
      discountPercentage: line.discount_percentage || 0,
      gstAmount: 0,
    });
    if (priced.total < 0) fail('Check the discounted price for ' + line.item_name + '.');
    rows.push({ name: line.item_name, quantity: line.qty, total: priced.total, tax: priced.tax });
  }
  return { amount: sumSaleLines(rows, 'total'), tax: sumSaleLines(rows, 'tax'), rows };
}

async function currentRegister(req, db, branch) {
  let registerId = '';
  if (branch?.cash_register_enable !== false && branch?.register?.length) {
    const sessions = await db
      .collection('cashregister')
      .find(
        {
          license: req.tenantContext.licenseId,
          branch_id: req.tenantContext.branchId,
          current_user_id: req.user._id,
          ...localRegister,
          register_status: REGISTER_STATUS.OPENED,
          lock_device_id: String(getRequestDeviceId(req) || 'unknown'),
        },
        { projection: { _id: 1, register_id: 1 } }
      )
      .limit(2)
      .toArray();
    if (
      sessions.length !== 1 ||
      !branch.register.some(
        (r) => String(r.register_id || r.id || r._id) === String(sessions[0].register_id)
      )
    )
      return null;
    registerId = String(sessions[0]._id);
  }
  return registerId;
}
// Only a pending review may carry a manual SKU discount. Product defaults stay
// authoritative and the same permission check runs again at confirmation.
function lineDiscounts(review, edits) {
  const values = new Map();
  for (const line of review?.bill.lines || []) {
    if (line.manual_discount) values.set(line.item_id, line.discount_percentage);
  }
  if (edits === undefined) return values;
  if (!review || review.offer || !Array.isArray(edits) || edits.length > review.bill.lines.length)
    fail('Choose items on the current editable bill to discount.');
  const seen = new Set();
  for (const edit of edits) {
    const id = edit?.item_id,
      percent = edit?.percent;
    if (
      typeof id !== 'string' ||
      seen.has(id) ||
      review.bill.lines.filter((line) => line.item_id === id).length !== 1
    )
      fail('Choose one matching product on the current bill.');
    if (
      typeof percent !== 'number' ||
      !Number.isFinite(percent) ||
      percent < 0 ||
      percent > 100 ||
      Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-8
    )
      fail('Enter an item discount from 0 to 100 with up to two decimal places.');
    seen.add(id);
    if (percent) values.set(id, percent);
    else values.delete(id);
  }
  return values;
}

function splitOptions(enabled) {
  // A split is persisted as method → amount. Ambiguous or reserved keys cannot identify a tender.
  const options = new Map();
  for (const name of enabled) {
    const key = name.toLowerCase();
    if (['mixed', '__proto__', 'constructor', 'prototype'].includes(key)) continue;
    options.set(key, options.has(key) ? null : name);
  }
  return [...options.values()].filter(Boolean);
}
async function snapshot(
  req,
  linesText,
  discountPercent = 0,
  tender,
  discounts = new Map(),
  {
    choices,
    splitChoices,
    previousSplit,
    pricing,
    priceCustomer,
    discountOnly,
    discountQuote,
    editingBasket,
  } = {}
) {
  const model = await dashboard.ensureContext(req),
    db = await Base.getDb();
  const branch = await db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        default_customer: 1,
        time_zone: 1,
        currencyDigits: 1,
        currency_digits: 1,
        currencyCode: 1,
        currency_code: 1,
        currency: 1,
        license: 1,
        payment_methods_initialized: 1,
        country: 1,
        sortname: 1,
        country_id: 1,
        roundOff: 1,
        cash_register_enable: 1,
        register: 1,
      },
    }
  );
  const registerId = await currentRegister(req, db, branch);
  if (registerId === null)
    fail('Open or resume your cash register on this device before recording a cash sale.');
  if (tender?.creditCustomer) await requireCreditAccess(req);
  if (priceCustomer) requireCustomerPricing(req);
  const named = priceCustomer || tender?.creditCustomer;
  const customer = named
    ? await new (require('../repositories/customer.repository'))().findById(named)
    : branch?.default_customer &&
      ObjectId.isValid(String(branch.default_customer)) &&
      (await db.collection('customers').findOne(
        {
          is_deleted: { $ne: true },
          _id: new ObjectId(String(branch.default_customer)),
          license: req.tenantContext.licenseId,
          branch_id: req.tenantContext.branchId,
        },
        { projection: { name: 1, state: 1, country: 1, gst_number: 1, gst_type: 1 } }
      ));
  if (priceCustomer && (!customer || String(customer._id) === String(branch?.default_customer)))
    fail('Choose an active named customer in this outlet for saved pricing.');
  if (
    tender?.creditCustomer &&
    (!customer || String(customer._id) === String(branch?.default_customer))
  )
    fail('Choose a named customer available in this outlet for a credit sale.');
  if (!customer) throw new WalkInUnavailable();
  const { priceList } = await require('./pricing-authority').loadContext(db, {
    license: req.tenantContext.licenseId,
    branch_id: req.tenantContext.branchId,
    customer_id: customer._id,
  });
  if (priceCustomer && !priceList)
    fail('No saved price list is available for this customer. The bill is unchanged.');
  let draft;
  try {
    draft = await drafts.prepare(model, { lines_text: linesText }, true, 'pos', {
      paymentReview: !editingBasket,
      customerPricing: { branch, priceList, discountOnly },
    });
  } catch (error) {
    if (error.picker) {
      const { currency, label } = outletCurrency(branch);
      error.picker.currency = label;
      error.picker.currencyDigits = currency.currencyDigits;
    }
    throw Object.assign(error, { statusCode: error.statusCode || 400 });
  }
  for (const line of draft.lines) {
    const percent = discounts.get(line.item_id);
    if (!percent) continue;
    if (line.discount_percentage || line.discount_amount)
      fail('A product discount already applies to ' + line.item_name + '. Review it in checkout.');
    line.discount_percentage = percent;
    line.manual_discount = true;
  }
  const {
    currency,
    label: currencyLabel,
    amount,
    tax,
    header,
  } = priceBasket(branch, draft.lines, discountPercent);
  if (
    discountQuote &&
    (Array.isArray(discountQuote.basis)
      ? !isDeepStrictEqual(discountQuote.basis, basketBasis(branch, draft.lines, currency))
      : draft.lines.length !== 1 ||
        !isDeepStrictEqual(discountQuote.basis, quoteBasis(branch, draft.lines[0], currency)))
  )
    fail('The quoted item or its pricing changed. Ask for a fresh quote before checkout.', 409);
  if (pricing)
    Object.assign(pricing, {
      subtotal: header.beforeManualDiscountForDoc,
      discount: money.fromMinor(money.toMinor(header.salesExtraDiscount, currency), currency),
      rounding: header.roundOffForDoc,
    });
  const manual = draft.lines.filter((line) => line.manual_discount);
  if (
    (discountPercent || manual.length) &&
    sales.discountNeedsApproval(
      req,
      {
        sales_sub_total: amount,
        extra_discount: discountPercent,
        extra_discount_type: 'percent',
        items: manual,
      },
      { discounts: [discountPercent, ...manual.map((line) => line.discount_percentage)] }
    )
  )
    fail('This discount needs manager approval in checkout.', 403);
  const total = header.salesTotalForDoc;
  if (tender?.creditCustomer) {
    const credit = await sales.checkCustomerCreditLimit(req, {
      customer_id: String(customer._id),
      sales_total: total,
      unpaid: 'true',
    });
    if (credit.blocked) fail(credit.error, credit.statusCode || 400);
  }
  let allocation, splitDraft;
  const methods = require('./payment-methods');
  const enabled = await methods.read(db, branch, true);
  const availableSplit = splitOptions(enabled);
  const available = ['Cash', 'Card', 'Upi'].filter((value) => enabled.includes(value));
  function unavailable(method) {
    const label = method === 'Upi' ? 'UPI' : method;
    const message =
      method === 'Cash'
        ? 'Cash payments are disabled at this outlet.'
        : 'Payment method unavailable at this outlet: ' + label;
    throw Object.assign(new Error(message), { statusCode: 400, paymentChoices: available });
  }
  if (!tender?.creditCustomer) splitChoices?.push(...availableSplit);
  if (!tender?.split && !tender?.creditCustomer) {
    const method = tender?.method || 'Cash';
    if (!available.includes(method)) unavailable(method);
    choices?.push(...available);
  }
  if (tender?.split) {
    allocation = {};
    let paidMinor = 0;
    const due = money.toMinor(total, currency);
    const count = tender.split.length;
    if (tender.even && (count < 2 || due < count))
      fail('Each payment must receive at least one minor currency unit.');
    for (const [index, part] of tender.split.entries()) {
      const key = methods.canonical(part.method) || part.method;
      const name = availableSplit.find((val) => val.toLowerCase() === key.toLowerCase());
      if (!name) unavailable(key);
      if (Object.hasOwn(allocation, name)) fail('Enter one amount per payment method.');
      if (part.rupees && !/^(?:INR|Rs\.?|₹)$/iu.test(currency.currencyCode || currencyLabel))
        fail('Check the currency of this outlet.');
      // Distribute any indivisible minor units in the operator's method order.
      const minor = tender.even
        ? Math.floor(due / count) + (index < due % count ? 1 : 0)
        : part.remainder
          ? due - paidMinor
          : tenderMinor(part.amount, currency);
      if (!Number.isSafeInteger(minor) || minor <= 0)
        fail('Each payment must have a positive amount.');
      allocation[name] = minor / currency.factor;
      paidMinor += minor;
      if (!Number.isSafeInteger(paidMinor)) fail('Payment total exceeds supported precision.');
    }
    if (paidMinor !== due) {
      // Only an existing allocation inherited during a cart edit can become a draft.
      // Newly entered amounts and final checkout always require an exact match.
      if (!previousSplit)
        fail(
          'Split payments must add up to ' +
            currencyLabel +
            ' ' +
            total.toFixed(currency.currencyDigits) +
            '.'
        );
      if (
        previousSplit.currency !== currencyLabel ||
        (previousSplit.currencyDigits ?? 2) !== currency.currencyDigits
      )
        fail('The currency changed. Reopen checkout before entering payments.', 409);
      splitDraft = allocation;
      allocation = undefined;
      choices?.push(...available);
    }
  }
  return {
    ...(priceCustomer ? { priceCustomer } : {}),
    ...(tender?.creditCustomer ? { credit: true } : {}),
    ...(tender?.method && tender.method !== 'Cash' ? { payment_method: tender.method } : {}),
    ...(allocation ? { allocation } : {}),
    ...(splitDraft ? { split_draft: splitDraft } : {}),
    ...(discountPercent
      ? {
          discountPercent,
          subtotal: header.beforeManualDiscountForDoc,
          discountValue: money.fromMinor(
            money.toMinor(header.salesExtraDiscount, currency),
            currency
          ),
        }
      : {}),
    lines: draft.lines,
    ...(header.roundOffForDoc ? { rounding: header.roundOffForDoc } : {}),
    total,
    tax: money.fromMinor(money.toMinor(tax, currency), currency),
    ...(currency.currencyDigits === 2 && money.policy(currencyLabel).currencyDigits === 2
      ? {}
      : { currencyDigits: currency.currencyDigits }),
    currency: currencyLabel,
    registerId,
    customerId: String(customer._id),
    customerName: customer.name,
    customerState: customer.state || '',
    customerCountry: customer.country || '',
    customerGst: customer.gst_number || '',
    customerGstType: customer.gst_type || '',
  };
}
async function preview(req, linesText) {
  const preferences = await authorize(req);
  return prepareReview(req, preferences, linesText, undefined, req.body?.review_id);
}
async function calculate(req) {
  const preferences = await authorize(req);
  const edit = req.body;
  if (
    !edit?.review_id ||
    !Number.isSafeInteger(edit.revision) ||
    edit.revision < 0 ||
    typeof edit.lines_text !== 'string' ||
    !edit.lines_text.trim()
  )
    fail('Choose an active receipt and enter the items to recalculate.');
  if (edit.line_pricing_version !== undefined && edit.line_pricing_version !== 1)
    fail('Unsupported line pricing version.');
  return prepareReview(
    req,
    preferences,
    edit.lines_text,
    undefined,
    edit.review_id,
    0,
    undefined,
    edit,
    { calculateOnly: true }
  );
}
// Repricing and permission checks can outlast a review. Evaluate the deadline
// on the database clock at the write, without blocking cleanup of a prior claim.
function liveReview() {
  return { expires: { $type: 'date' }, $expr: { $gt: ['$expires', '$$NOW'] } };
}
function revisionFilter(value) {
  if (value === undefined || value === 0) return { revision: { $exists: false } };
  if (!Number.isSafeInteger(value) || value < 1) fail('Invalid receipt revision.');
  return { revision: value };
}
// A basket has no tender yet. Use the same currency, tax and rounding
// rules as a walk-in checkout without opening a review or reserving stock.
function basketSummary(branch, lines) {
  const { currency, label, tax, header } = priceBasket(branch, lines);
  return checkoutSummary({
    lines,
    currency: label,
    currencyDigits: currency.currencyDigits,
    total: header.salesTotalForDoc,
    tax: money.fromMinor(money.toMinor(tax, currency), currency),
    rounding: header.roundOffForDoc,
  });
}

function checkoutSummary(bill, offer) {
  // Derive line amounts from the approved snapshot. Do not persist display
  // fields on sale lines or let the browser supply tax or price arithmetic.
  const currency = money.policy(bill);
  const { rows, amount } = pricedLines(currency, bill.lines);
  // Keep the difference between rounding the basket and rounding each
  // displayed line separate from a shop's whole-unit rounding policy.
  const lineMinor = rows.reduce((sum, row) => sum + money.toMinor(row.total, currency), 0);
  const subtotal =
    bill.subtotal ??
    require('./sale-header').calculateSaleHeader({}, amount, { branchSettings: bill })
      .beforeManualDiscountForDoc;
  const difference = money.toMinor(subtotal, currency) - lineMinor;
  const rounded = (value) => money.fromMinor(money.toMinor(value, currency), currency);
  return {
    pricing_version: 1,
    rounding: bill.rounding ?? 0,
    line_adjustment: money.fromMinor(difference, currency),
    ...(offer ? { bundle_offer: true } : {}),
    ...(offer?.name && offer.count ? { bundle_name: offer.name, bundle_count: offer.count } : {}),
    ...(bill.payment_method ? { payment_method: bill.payment_method } : {}),
    ...(bill.allocation ? { allocation: bill.allocation } : {}),
    ...(bill.split_draft ? { split_draft: bill.split_draft } : {}),
    currency: bill.currency,
    currencyDigits: bill.currencyDigits ?? 2,
    ...(bill.discountPercent
      ? {
          discount_percent: bill.discountPercent,
          subtotal: bill.subtotal,
          discount_value: bill.discountValue,
        }
      : {}),
    total: bill.total,
    tax: bill.tax,
    lines: bill.lines.map(
      (
        {
          item_id,
          item_name,
          qty,
          unit,
          unit_price,
          discount_amount,
          discount_percentage,
          manual_discount,
          price_rule,
        },
        index
      ) => ({
        line_total: rounded(rows[index].total),
        line_tax: rounded(rows[index].tax),
        ...(price_rule ? { customer_price: true } : {}),
        ...(manual_discount ? { manual_discount: true } : {}),
        item_id,
        item_name,
        ...(typeof unit === 'string' && unit.trim() ? { unit: unit.trim().slice(0, 48) } : {}),
        qty,
        unit_price,
        discount_amount,
        discount_percentage,
      })
    ),
  };
}

async function prepareReview(
  req,
  preferences,
  linesText,
  quotedRupees,
  reviewId,
  discountPercent = 0,
  tender,
  edit = req.body,
  {
    offer,
    calculateOnly = false,
    editingBasket = false,
    selectedCustomer,
    discountOnly,
    discountQuote,
    pieces,
    expectedUnit,
  } = {}
) {
  if (reviewId !== undefined && (typeof reviewId !== 'string' || !/^[a-f0-9]{24}$/i.test(reviewId)))
    fail('Invalid cash-sale review.');
  let original;
  if (reviewId) {
    const reviews = (await Base.getDb()).collection('assist_cash_reviews');
    const review = await reviews.findOne({
      _id: new ObjectId(reviewId),
      session: access.session(req),
      cancelled: { $exists: false },
      started: { $exists: false },
      expires: { $gt: new Date() },
      ...revisionFilter(edit.revision),
    });
    if (!review)
      fail('This receipt was changed, expired or already submitted. Review it again.', 409);
    original = review;
    offer = review.offer;
    linesText ??= review.linesText;
    tender ??= review.tender;
    discountPercent = edit.discount_percent ?? review.bill.discountPercent ?? 0;
  } else if (edit?.discount_percent !== undefined) fail('Choose a current cash sale to discount.');
  if (
    typeof discountPercent !== 'number' ||
    !Number.isFinite(discountPercent) ||
    discountPercent < 0 ||
    discountPercent > 100 ||
    Math.abs(discountPercent * 100 - Math.round(discountPercent * 100)) > 1e-8
  )
    fail('Enter a discount between 0 and 100 percent with at most two decimal places.');
  if (edit?.payment_method !== undefined) {
    if (
      !original ||
      original.bill.credit ||
      (original.bill.allocation &&
        (edit.replace_split !== true ||
          !Number.isSafeInteger(edit.revision) ||
          calculateOnly ||
          offer ||
          linesText !== original.linesText ||
          edit.discount_percent !== undefined ||
          edit.line_discounts !== undefined)) ||
      !['Cash', 'Card', 'Upi'].includes(edit.payment_method)
    )
      fail('Select one available payment method on a current bill.');
    tender = { method: edit.payment_method };
  }
  const discounts = lineDiscounts(original, edit?.line_discounts);
  if (edit?.split_payments !== undefined) {
    const parts = edit.split_payments;
    if (
      !original ||
      original.bill.credit ||
      offer ||
      calculateOnly ||
      linesText !== original.linesText ||
      !Number.isSafeInteger(edit.revision) ||
      edit.revision < 0 ||
      edit.payment_method !== undefined ||
      edit.discount_percent !== undefined ||
      edit.line_discounts !== undefined ||
      !Array.isArray(parts) ||
      parts.length < 2 ||
      !parts.every(
        (part) =>
          typeof part?.method === 'string' &&
          part.method.trim() &&
          typeof part.amount === 'string' &&
          /^\d+(?:\.\d{1,4})?$/.test(part.amount)
      )
    )
      fail('Choose an active bill and enter one amount per payment method.');
    tender = { split: parts.map(({ method, amount }) => ({ method, amount })) };
  }
  const choices = [],
    splitChoices = [];
  const inheritedSplit =
    original && tender === original.tender && tender?.split && !offer ? original.bill : undefined;
  const pricing = calculateOnly && edit.line_pricing_version === 1 ? {} : null;
  // Bind the customer to the review, independent of payment method edits.
  // Only the explicit chat action can select one, never a preview payload.
  const priceCustomer = selectedCustomer ?? original?.bill.priceCustomer;
  // Walk-in receipts and customer-specific prices both require the original
  // operator grants and an editable session, including calculation-only requests.
  const verifyPricing = require('./ai-assist-verified-read').beforeWrite(
    req,
    preferences,
    tender?.creditCustomer ? creditEnabled : undefined
  );
  const bill = await snapshot(req, linesText, discountPercent, tender, discounts, {
    choices,
    splitChoices,
    previousSplit: inheritedSplit,
    editingBasket,
    pricing,
    priceCustomer,
    discountOnly,
    discountQuote,
  }).catch(async (error) => {
    // A failed lookup can still disclose names, prices and available variants.
    // Check access before either the error or a choice list leaves checkout.
    await verifyPricing();
    throw error;
  });
  if (
    expectedUnit &&
    (bill.lines.length !== 1 || drafts.sellingUnit(bill.lines[0].unit || '')?.[0] !== expectedUnit)
  )
    fail('The selling unit changed. Choose the item again before checkout.', 409);
  if (calculateOnly || quotedRupees !== undefined || discountQuote) await verifyPricing();
  if (
    pieces &&
    (bill.lines.length !== 1 ||
      (bill.lines[0].unit &&
        !/^qty$/i.test(bill.lines[0].unit) &&
        drafts.sellingUnit(bill.lines[0].unit)?.[0] !== 'piece'))
  ) {
    await verifyPricing();
    fail(
      'Check the selling unit. Enter the quantity in the item’s own unit before reviewing the sale.'
    );
  }
  // Freeze actual amounts for approval and subsequent cart edits. Never
  // redistribute an existing split when the basket or a catalogue price changes.
  if (tender?.even || tender?.split?.some((part) => part.remainder)) {
    if (
      original &&
      (original.bill.currency !== bill.currency ||
        original.bill.total !== bill.total ||
        original.bill.currencyDigits !== bill.currencyDigits)
    )
      fail('The sale changed. Review the new total before splitting.', 409);
    tender = {
      split: Object.entries(bill.allocation).map(([method, value]) => ({
        method,
        amount: value.toFixed(bill.currencyDigits ?? 2),
      })),
    };
  }
  if (
    (edit?.split_payments || edit?.replace_split || edit?.correctingSplit) &&
    (bill.currency !== original.bill.currency ||
      bill.total !== original.bill.total ||
      bill.currencyDigits !== original.bill.currencyDigits)
  )
    fail('The sale changed. Review the new total before splitting.', 409);
  if (
    edit?.line_discounts?.some(
      (change) => change.percent && !bill.lines.some((line) => line.item_id === change.item_id)
    )
  )
    fail('The discounted product is no longer in this bill.');
  if (offer) await require('./product-bundles').verifyOffer(req, offer, linesText, bill);
  if (tender?.rupees && !/^(?:INR|Rs\.?|₹)$/iu.test(bill.currency.trim()))
    fail('The cash amount is in rupees. Check the currency of this outlet.');
  if (tender?.amount !== undefined) tenderMinor(tender.amount, bill);
  if (quotedRupees !== undefined) {
    if (!/^(?:INR|Rs\.?|₹)$/iu.test(bill.currency.trim()))
      fail('The stated price is in rupees. Check the currency of this outlet.');
    let line;
    if (reviewId && edit.quotedItem) {
      // A repeated SKU is combined with its earlier quantity. Verify the final
      // snapshot by ID, never by row position or the first line's price.
      line = bill.lines.find((row) => String(row.item_id) === edit.quotedItem);
      if (!line) fail('The selected product changed. Review the cart again.', 409);
    } else {
      if (linesText.includes('\n') || bill.lines.length !== 1)
        fail('Give the unit price for one item at a time.');
      line = bill.lines[0];
    }
    if (line.unit_price !== quotedRupees || line.discount_amount || line.discount_percentage) {
      const prices = `You quoted ₹${quotedRupees.toFixed(2)} each for ${line.item_name}. The outlet price is ₹${line.unit_price.toFixed(2)} each.`;
      if (line.discount_amount || line.discount_percentage) {
        const discount = line.discount_amount
          ? `₹${line.discount_amount.toFixed(2)} per item`
          : `${line.discount_percentage}%`;
        fail(
          `${prices} A discount of ${discount} applies. Review the discounted price in New Sale.`
        );
      }
      fail(`${prices} Repeat the request with the outlet price, or review the price in New Sale.`);
    }
  }
  // A keystroke must never save the cart, extend its lifetime or revise the conversation.
  const summary = checkoutSummary(bill, offer);
  if (calculateOnly)
    return {
      revision: edit.revision,
      currency: bill.currency,
      currencyDigits: bill.currencyDigits ?? 2,
      total: bill.total,
      tax: bill.tax,
      ...(pricing
        ? {
            line_pricing: {
              version: 1,
              ...pricing,
              lines: summary.lines,
              line_adjustment: summary.line_adjustment,
            },
          }
        : {}),
    };
  const db = await Base.getDb(),
    reviews = db.collection('assist_cash_reviews');
  await reviews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const _id = reviewId ? new ObjectId(reviewId) : new ObjectId();
  const detected = original?.commandLanguage || commandLanguage(req.body?.question);
  const language = checkoutLanguage(req, preferences, detected);
  const localized = localizedReview(language, bill, summary);
  const draft = {
    ...(detected ? { commandLanguage: detected } : {}),
    bill,
    linesText,
    ...(offer ? { offer } : {}),
    ...(tender ? { tender } : {}),
    expires: new Date(Date.now() + 15 * 60000),
  };
  const session = access.session(req);
  await verifyPricing();
  let revision = 0;
  if (reviewId) {
    const filter = {
      _id,
      session,
      ...liveReview(),
      cancelled: { $exists: false },
      started: { $exists: false },
      ...revisionFilter(edit.revision),
    };
    const changed = await reviews.updateOne(filter, { $set: draft, $inc: { revision: 1 } });
    if (!changed.modifiedCount)
      fail('This receipt was changed, expired or already submitted. Review it again.', 409);
    revision = (edit.revision || 0) + 1;
  } else await reviews.insertOne({ _id, session, ...draft });
  const items = bill.lines
    .map(
      (line) =>
        line.qty +
        ' × ' +
        line.item_name +
        (line.unit ? ' (' + line.unit + ')' : '') +
        ' @ ' +
        line.unit_price.toFixed(bill.currencyDigits ?? 2) +
        (line.price_rule ? ' (customer price)' : '') +
        (line.discount_amount
          ? ' (discount ' + line.discount_amount.toFixed(bill.currencyDigits ?? 2) + ' each)'
          : line.discount_percentage
            ? ' (' + line.discount_percentage + '% off)'
            : '')
    )
    .join('\n');
  const result = {
    revision,
    cash_review: String(_id),
    receipt_summary: {
      customer: bill.customerName,
      ...(choices.length > (bill.split_draft ? 0 : 1) && !offer
        ? { payment_choices: choices }
        : {}),
      ...(splitChoices.length > 1 && !offer ? { split_choices: splitChoices } : {}),
      ...(!offer && canHold(bill) ? { can_hold: true } : {}),
      customer_id: String(bill.customerId),
      ...(bill.credit ? { credit: true } : {}),
      ...(tender?.amount !== undefined ? { proposed_cash: tender.amount } : {}),
      ...summary,
      ...(localized && {
        payment_question: localized.payment_question,
        review_language: language,
        review_messages: {
          waiting: reviewCopy(localized).waiting,
          cancelled: reviewCopy(localized).cancelled,
        },
        ...(localized.cash_labels && { cash_labels: localized.cash_labels }),
      }),
    },
    answer:
      localized?.answer ??
      (bill.split_draft
        ? 'The total changed. Update the payment split or choose one payment method before confirming.\nCustomer: '
        : bill.credit
          ? 'Record the full amount as owed by '
          : bill.allocation
            ? 'Have you received all split payments from '
            : bill.payment_method
              ? 'Have you verified the ' +
                (bill.payment_method === 'Upi' ? 'UPI' : 'card') +
                ' payment from '
              : 'Have you received the cash from ') +
        bill.customerName +
        (bill.split_draft ? '\n' : '?\n') +
        items +
        (discountPercent
          ? '\nBill discount: ' + discountPercent + '%' + (bill.tax ? ' after tax' : '')
          : '') +
        (summary.line_adjustment
          ? '\nLine rounding: ' + summary.line_adjustment.toFixed(summary.currencyDigits)
          : '') +
        (summary.rounding
          ? '\nOutlet rounding: ' + summary.rounding.toFixed(summary.currencyDigits)
          : '') +
        '\nTotal ' +
        bill.currency +
        ' ' +
        bill.total.toFixed(bill.currencyDigits ?? 2) +
        ' including tax ' +
        bill.tax.toFixed(bill.currencyDigits ?? 2) +
        '.' +
        (bill.allocation
          ? '\n' +
            Object.entries(bill.allocation)
              .map(
                ([name, value]) =>
                  (name === 'Upi' ? 'UPI' : name) +
                  ': ' +
                  bill.currency +
                  ' ' +
                  value.toFixed(bill.currencyDigits ?? 2)
              )
              .join(' · ')
          : ''),
  };
  if (reviewId) {
    const lookup = { checkoutKey: 'assist-cash-' + reviewId };
    await db.collection('ask_posnic_conversations').updateOne(
      { ...platform.scope(req), 'messages.payload.checkoutKey': lookup.checkoutKey },
      {
        $set: {
          // All prior copies now show the same named bill. Keep their
          // customer access checks in sync with the replacement receipt.
          ...(bill.priceCustomer
            ? {
                'messages.$[m].payload.customer_id': bill.customerId,
                'messages.$[m].payload.scope.branch_id': String(req.tenantContext.branchId),
              }
            : {}),
          'messages.$[m].payload.receipt_summary': result.receipt_summary,
          'messages.$[m].payload.answer': result.answer,
          'messages.$[m].payload.revision': revision,
        },
      },
      {
        arrayFilters: [
          {
            'm.payload.checkoutKey': lookup.checkoutKey,
            $or: [
              { 'm.payload.revision': { $exists: false } },
              { 'm.payload.revision': { $lt: revision } },
            ],
          },
        ],
      }
    );
  }
  return result;
}
// Decide what to display without reading or saving conversation data.
function sizeChoices(picker, measuredSale) {
  const { quantity, query } = picker;
  const unit = measuredSale?.units?.[0];
  // Search by product, keeping the requested measure as a filter. Never
  // turn a loose weight into a count of packaged items.
  const label = unit ? measuredSale.query.replace(/^\S+\s+(?:of\s+)?/i, '').trim() : query;
  const choices = unit
    ? picker.choices.filter((row) => drafts.sellingUnit(row.unit || '')?.[0] === unit)
    : picker.choices;
  const sizes = choices.map(({ id, name }) =>
    unit ? { id, name } : { id, name, size: packSize(name) }
  );
  if (
    unit
      ? sizes.length
      : sizes.length > 1 &&
        sizes.every((row) => row.size) &&
        new Set(sizes.map((row) => row.size)).size === sizes.length
  ) {
    return { quantity, query, unit, label, choices, sizes };
  }
  return null;
}
async function propose(
  req,
  question,
  { orderText, tender, priced, addToCart, holdRequested, reviewOnly }
) {
  if ((addToCart || reviewOnly) && req.body.cart_review)
    fail(
      'Use Add item on the current bill to check its outlet price. Your existing cart is unchanged.',
      409
    );
  const preferences = await authorize(req);
  const measuredSale = addToCart && /^(?:please )?sell /i.test(question) && measure(orderText);
  const conversationalPicker =
    ['desktop', 'web'].includes(req.body.client?.surface) &&
    preferences.store_conversations &&
    !req.body.cart_review &&
    !req.body.checkout_draft &&
    !priced &&
    !holdRequested &&
    (!addToCart || measuredSale) &&
    !reviewOnly &&
    !tender;
  const verifyChoices = require('./ai-assist-verified-read').beforeWrite(req, preferences);
  const discount =
    /(?:[,.;]?\s+(?:with|less|(?:and\s+)?apply)\s+)(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:off|discount)$/i.exec(
      orderText
    );
  const discountPercent = discount ? Number(discount[1]) : 0;
  if (discount) orderText = orderText.slice(0, discount.index);
  const quoted = orderText.match(
    /(?:,\s*|\s+)(?:at\s+)?(?:₹|INR|Rs\.?)\s*(\d+(?:\.\d{1,4})?)\s+each$/iu
  );
  let review, bundle;
  try {
    bundle = await require('./product-bundles').saleLines(
      req,
      quoted ? orderText.slice(0, quoted.index) : orderText
    );
    if (bundle?.offer && discount) fail('Bundle offers cannot be combined with other discounts.');
    if (bundle && quoted)
      fail('A bundle uses its component prices. Remove the per-item price override to continue.');
    const linesText =
      bundle?.lines ??
      (await chatLines(req, quoted ? orderText.slice(0, quoted.index) : orderText, {
        shortPlurals: Boolean(reviewOnly),
        deferChoices: true,
        forSale: true,
        channel: 'pos',
      }));
    review = await prepareReview(
      req,
      preferences,
      linesText,
      quoted ? Number(quoted[1]) : undefined,
      undefined,
      bundle?.offer?.rate ?? discountPercent,
      tender,
      req.body,
      { offer: bundle?.offer }
    );
  } catch (error) {
    // Validate every failed lookup before using any of its outlet data.
    await verifyChoices();
    // Saving conversation history is asynchronous. Recheck before sending
    // stock guidance and product choices, including the walk-in fallback.
    const checkedReply = async (data) => {
      await verifyChoices();
      return data;
    };
    // Only a new chat request can fall back to directions. Confirmation,
    // edits and retries must still stop if the reviewed customer is gone.
    if (!bundle && error instanceof drafts.InsufficientStockError) {
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      const guide = {
        intent: 'help',
        answer: error.message + '\nReduce the quantity or check stock in Items. No sale was saved.',
      };
      await platform.saveMessage(req, conversation_id, 'assistant', guide);
      return checkedReply({ ...guide, conversation_id });
    }
    if (error instanceof WalkInUnavailable) {
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      const next = holdRequested
        ? 'In New Sale, choose a customer, add items and select Park Sale.'
        : reviewOnly
          ? 'In New Sale, choose a customer and review the items.'
          : 'Open New Sale and choose a customer before adding the items.';
      const guide = {
        intent: 'help',
        answer: 'No walk-in customer. No sale saved.\n' + next,
      };
      await platform.saveMessage(req, conversation_id, 'assistant', guide);
      return checkedReply({ ...guide, conversation_id });
    }
    if (error.picker) {
      error.picker.quoted = quoted ? quoted[1] : null;
      if (priced) {
        if (tender) error.picker.tender = tender;
        const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
          question,
        });
        const data = {
          intent: 'sale_item_search',
          conversation_id,
          answer:
            'Choose the outlet item for ' +
            error.picker.quantity +
            ' × ' +
            error.picker.query +
            '. I will check the quoted price of ₹' +
            quoted[1] +
            ' each before checkout.',
        };
        await platform.saveMessage(req, conversation_id, 'assistant', data);

        return checkedReply({ ...data, item_picker: error.picker });
      }
      const selection =
        conversationalPicker &&
        !discount &&
        !quoted &&
        !error.picker.requestedUnit &&
        error.picker.lines.length === 1
          ? sizeChoices(error.picker, measuredSale)
          : null;
      if (selection) {
        const { quantity, query, unit, label, choices, sizes } = selection;
        const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
          question,
        });
        const data = {
          intent: 'sale_item_search',
          conversation_id,
          answer: unit
            ? 'Which ' +
              label +
              ' for ' +
              quantity +
              ' ' +
              unit +
              '? Choose an item or type its full name.'
            : 'Which size of ' + query + '? Choose an item or type its size.',
        };
        await platform.saveMessage(req, conversation_id, 'assistant', {
          ...data,
          pending_size: {
            branch: String(req.tenantContext.branchId),
            quantity,
            ...(unit ? { unit } : {}),
            sizes,
            until: Date.now() + 300000,
          },
        });

        return checkedReply({ ...data, item_picker: { ...error.picker, choices } });
      }
      error.picker.discountPercent = discountPercent;
      if (tender) error.picker.tender = tender;
    }
    throw error;
  }
  if (holdRequested) {
    if (!review.receipt_summary.can_hold)
      fail('This bill cannot be held. No payment was taken.', 409);
    review.receipt_summary.hold_requested = true;
    review.answer = 'Review the items before you confirm the hold. No payment taken.';
  }
  if (reviewOnly) {
    review.receipt_summary.review_items = true;
    review.answer = 'Review this cash bill. No payment has been recorded.';
  }
  return saveReview(req, question, review, tender);
}

// Resolved references must never be reparsed as product names or bundle offers.
async function reviewSelection(req, question, linesText, discountQuote, method, pieces) {
  const tender = method && method !== 'Cash' ? { method } : undefined;
  const preferences = await authorize(req);
  const review = await prepareReview(
    req,
    preferences,
    linesText,
    undefined,
    undefined,
    discountQuote?.rate,
    tender,
    req.body,
    { discountQuote, pieces }
  );
  return saveReview(req, question, review, tender);
}

async function saveReview(req, question, review, tender) {
  const { cash_review, answer, receipt_summary } = review;
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = { intent: 'cash_sale_action', conversation_id, answer };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    receipt_summary,
    ...(tender?.creditCustomer
      ? {
          customer_id: tender.creditCustomer,
          scope: { branch_id: String(req.tenantContext.branchId) },
        }
      : {}),
    checkoutKey: 'assist-cash-' + cash_review,
  });
  return { ...data, cash_review, receipt_summary };
}
function cartEdit(question) {
  const weight =
    /^(?:actually[, ]+)?(?:it|that|this) (?:weighed|weighs|weighs in at) (\d{1,12}(?:\.\d{1,12})?|\.\d{1,12})\s*(kg|kilos?|kilograms?|g|grams?)?(?: actually)?[.!]?$/i.exec(
      question.trim()
    );
  if (weight) {
    // The scale reading replaces one quantity in the displayed selling unit.
    const count = /\.\d{4}/.test(weight[1]) ? 0 : Number(weight[1]);
    return { text: 'it', count, weight: true, unit: weight[2] && drafts.sellingUnit(weight[2])[0] };
  }
  // A correction with a selling unit applies to one reviewed line only.
  const corrected =
    /^(?:actually[, ]+|(?:please )?make (?:it|that) )(.+?)\s+([a-z]+)(?: instead)?[.!]?$/i.exec(
      question.trim()
    );
  if (corrected) {
    const unit = drafts.sellingUnit(corrected[2])?.[0];
    const quantity = unit && cartQuantity('make it ' + corrected[1]);
    if (quantity && quantity.text === 'it') return { ...quantity, unit };
  }
  const correction = cartQuantity(question);
  if (correction) return correction;
  const match =
    /^(?:please )?(add|remove|drop|take off)\s+([\s\S]+?)(?:\s+(?:to|from|off)\s+(?:this|the|my|our|current|the current)\s+(?:bill|cart|sale|basket))?[.!?]?$/i.exec(
      question
    );
  if (!match) return null;
  const text = match[2].trim();
  const adding = match[1].toLowerCase() === 'add';
  const scoped = /\b(?:bill|cart|sale|basket)[.!?]?$/i.test(question);
  if (!scoped && adding && !startsWithQuantity(text) && !hasTrailingSpokenQuantity(text))
    return null;
  if (
    /\b(?:discount|percent|customer|employee|supplier|reference|note|coupon|payment)\b|%/i.test(
      text
    )
  )
    return null;
  return { adding, text };
}

// A cart question is about the displayed lines, never stock on hand.
// Do not infer a basket from an older chat or create a payment review to read one.
function cartSubject(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const match =
    /^(?:(?:have (?:i|we) (?:already )?got|do (?:i|we) (?:already )?have|is there|is|are there|are) (.{1,100}?)|how (?:many|much) (.{1,100}?) (?:is|are)) (?:already )?(?:in|on) (?:(?:my|our|the|this|that) )?(?:current )?(?:cart|basket|bill)(?: already)?$/i.exec(
      text
    );
  if (!match) return null;
  const subject = match[1] || match[2];
  // Questions about bill totals and counts belong to checkout, not item lookup.
  if (
    /^(?:(?:the|a|any|my) )?(?:(?:sales |service )?(?:tax(?:es)?|gst|vat|discount|charges?|fees?|total|balance|payment|change|cash|customer|items?|products?|lines?|units?))(?: |$)/i.test(
      subject
    )
  )
    return null;
  return subject;
}

async function previewOutlet(req) {
  const outlet = await req.db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        currency: 1,
        currencyCode: 1,
        currency_code: 1,
        currencyDigits: 1,
        currency_digits: 1,
        time_zone: 1,
        roundOff: 1,
      },
    }
  );
  if (!outlet) throw new Error('Outlet unavailable.');
  return outlet;
}

async function previewBasket(req, linesText) {
  const model = await dashboard.ensureContext(req);
  const outlet = await previewOutlet(req);
  const payload = await drafts.prepare(model, { lines_text: linesText }, true, 'pos', {
    branch: outlet,
  });
  const receipt_summary = basketSummary(outlet, payload.lines);

  return { payload, receipt_summary };
}

const discountRange = 'Use a discount above 0% and up to 100%, with at most two decimal places.';
function validDiscount(percent) {
  return (
    Number.isFinite(percent) &&
    percent > 0 &&
    percent <= 100 &&
    Math.abs(percent * 100 - Math.round(percent * 100)) <= 1e-8
  );
}

function discountGuide(question) {
  const rate = basketQuestion(question)?.discount;
  if (rate === undefined) return;
  if (!validDiscount(rate)) return discountRange;
  const remaining = (10000 - Math.round(rate * 100)) / 100;
  return (
    'With ' +
    rate +
    '% off, you pay ' +
    remaining +
    '% of the bill before rounding.\nCheck the total in New Sale. No discount was applied.'
  );
}

async function discountPreview(req, bill, lines, percent) {
  if (!validDiscount(percent)) return discountRange;
  const outlet = await previewOutlet(req);
  const { currency, label, header } = priceBasket(outlet, lines, percent);
  if (
    label !== bill.currency ||
    currency.currencyDigits !== (bill.currencyDigits ?? 2) ||
    priceBasket(outlet, lines, bill.discountPercent || 0).header.salesTotalForDoc !== bill.total
  )
    return 'The bill or outlet settings changed. Review the current prices before comparing discounts.';
  const format = (amount) => label + ' ' + amount.toFixed(currency.currencyDigits);
  return (
    'With ' +
    percent +
    '% off, the total would be ' +
    format(header.salesTotalForDoc) +
    '.\n' +
    (bill.discountPercent ? 'This would replace the current bill discount. ' : '') +
    'The bill stays at ' +
    format(bill.total) +
    '.'
  );
}

function asksBillTax(question) {
  const text = question
    .trim()
    .replace(/[?!.]+$/, '')
    .trimEnd()
    .replace(/\s+/g, ' ');
  return (
    /^(?:is )?(?:the )?(?:tax|gst|vat) (?:included|extra|added)(?: or (?:extra|added|included))?(?: (?:in|on|to) (?:the|this|my) (?:bill|cart|basket|total))?$/i.test(
      text
    ) ||
    /^does (?:the|this|my) (?:bill|cart|basket|total) include (?:the )?(?:tax|gst|vat)$/i.test(text)
  );
}

function billTaxBasis(lines) {
  // Match the checkout engine: only an explicit exclusive rate is added.
  const taxed = lines.filter((line) => line.tax_value > 0);
  if (!taxed.length) return 'No tax applies to the items on this bill.';
  const extra = taxed.filter((line) => line.tax_type === 'exclusive');
  if (!extra.length) return 'Tax is already included in the taxable item prices.';
  if (extra.length === taxed.length) return 'Tax is added to the taxable item prices.';
  const included = taxed.filter((line) => line.tax_type !== 'exclusive');
  const describe = (group) =>
    group.length === 1 && group[0].item_name.length <= 32
      ? group[0].item_name.replace(/\s+/g, ' ').trim()
      : group.length + (group.length === 1 ? ' line' : ' lines');
  return 'Tax included for ' + describe(included) + ', added for ' + describe(extra) + '.';
}

function basketQuestion(question) {
  if (asksBillTax(question)) return 'tax_basis';
  if (require('./ai-assist-product-price-question').payableFollowUp(question)) return 'total';
  const q = question
    .trim()
    .toLowerCase()
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ');
  if (
    /^(?:how much(?: (?:is|does) (?:that|this|it|the (?:cart|bill|basket))(?: cost)?)?|(?:(?:what is|what's|show me) )?(?:(?:my|the|this|cart|basket|bill|grand) )?(?:total|tax|gst|vat))(?: (?:now|with tax|including tax|after tax|in total))?$/.test(
      q
    )
  )
    return 'total';
  if (
    /^(?:please )?(?:round (?:the |this )?(?:bill|total)(?: (?:as per|using|according to) (?:the )?(?:shop|outlet) settings)?|(?:what is|what's|show) (?:the )?(?:bill |outlet )?rounding)$/.test(
      q
    )
  )
    return 'rounding';
  const estimate =
    /^(?:what is|what's|what would (?:the |this )?(?:total|bill) be (?:with|after)|how much (?:with|after)) (.+)$/.exec(
      q
    );
  if (estimate) {
    const deal = billDiscount(estimate[1]);
    if (deal && !/\b(?:complete|finish|finali[sz]e)\b/.test(estimate[1]))
      return { discount: Number(deal[1]) };
  }
  const rate = /^(?:(?:what is|what's) (?:the )?)?(?:rate|price) per ([a-z]+)$/.exec(q);
  const unit = rate && drafts.sellingUnit(rate[1])?.[0];
  if (unit) return { rate: unit };
  if (
    /^how many (?:items|products|lines)(?: (?:are )?(?:in|on) (?:my|the|this) (?:cart|bill|basket))?$/.test(
      q
    )
  )
    return 'items';
  if (
    /^(?:what is|what's|show me the items) (?:in|on) (?:my|the|this) (?:cart|basket|bill)$/.test(q)
  )
    return 'items';
}

function billLineReply(question) {
  if (
    !startsWithQuantity(question) ||
    /^an?\s/i.test(question.trim()) ||
    /[?%@₹$€£\r\n]|\b(?:rs|inr|rupees?|price|cost|tax|gst|sales?|report|stock|inventory|discount|cash|refund|return|today|yesterday|instead|remove|ago|weeks?|months?|years?)\b/i.test(
      question
    )
  )
    return;
  const row = require('./ai-assist-order-lines').countedItem(question.trim());
  if (
    row &&
    row.quantity > 0 &&
    row.quantity <= 100000 &&
    Number.isFinite(row.quantity) &&
    /^[\p{L}\p{M}\d][\p{L}\p{M}\d .’'_-]{0,79}$/u.test(row.name)
  )
    return row;
}

function pricedOrderLine(question) {
  const line = question
    .trim()
    .replace(/^(?:(?:please|can you|could you|would you)\s+)*add\s+/i, '');
  if (
    line === question.trim() ||
    /\b(?:catalog(?:ue)?|products?|items?|cost|purchase|supplier|stock|inventory|customer|expense|payment|refund|discount|coupon)\b/i.test(
      line
    )
  )
    return false;
  const amount =
    /\s+(?:@\s*(?:(?:rs\.?|inr|[₹$€£])\s*)?\d|(?:rs\.?|inr|[₹$€£])\s*\d|\d+(?:\.\d+)?\s*(?:rs\.?|inr|rupees?)\b)/i.exec(
      line
    );
  if (!amount) return false;
  const product = line.slice(0, amount.index).trim();
  return (
    /\b(?:to|into) (?:the |my |this |our )?(?:cart|basket|bill)$/i.test(product) ||
    (!/^an?\s/i.test(product) && !!require('./ai-assist-order-lines').countedItem(product))
  );
}

// Without a displayed bill, explain the relevant New Sale controls. Never
// infer a count, tax basis or successful add from the conversation alone.
function manualBasket(question, previousBill) {
  const q = question
    .trim()
    .replace(/[.!?]+$/, '')
    .trimEnd()
    .replace(/\s+/g, ' ');
  if (/\b(?:cart|basket|bill)$/i.test(q) && basketQuestion(q) === 'items')
    return 'In New Sale, Items shows the total quantity and Lines counts the rows.\nCheck Qty beside each item for the breakdown.';
  if (asksBillTax(q) && (previousBill || /\b(?:bill|cart|basket|total)\b/i.test(q)))
    return 'In New Sale, check Tax and the total before payment.\nInclusive tax is included in the price. Exclusive tax is added on top.';
  const add =
    /^(?:(?:please|can you|could you|would you) )*add (.{1,96}) (?:to|into) (?:the |my |this |our )?(?:cart|basket|bill)$/i.exec(
      q
    );
  if (
    !add ||
    !/^[\p{L}\p{M}\d .’'_-]+$/u.test(add[1]) ||
    /\b(?:and|plus|tax|gst|vat|price|discount|payment|cash|customer|stock|coupon|rs|inr)\b/i.test(
      add[1]
    )
  )
    return;
  const line = billLineReply(add[1]);
  if (!line && startsWithQuantity(add[1])) return;
  return (
    'In New Sale, search for “' +
    (line?.name || add[1]) +
    '” and select it.\n' +
    (line ? 'Set Qty to ' + line.quantity + '.' : 'Check Qty and the price.') +
    ' Nothing was added.'
  );
}

async function cartPresence(req, question) {
  const subject = cartSubject(question);
  const { cart_review: cart, checkout_draft: draft, conversation_id: chat } = req.body || {};
  const summary = (cart || draft) && basketQuestion(question);
  // On an open bill, "add" with a price may describe a line rather than a
  // new product. Keep the basket unless the user explicitly names the catalog.
  const community = !cart && !draft && req.assistAccess?.state === 'community';
  const pricedAdd =
    (cart || draft || (community && chat)) &&
    /^(?:(?:please|can you|could you|would you)\s+)*add\s+/i.test(question.trim()) &&
    !/\b(?:to|into)\s+(?:(?:my|the|our)\s+)?(?:items?|products?|catalog(?:ue)?)\b/i.test(
      question
    ) &&
    (/\s@\s*(?:(?:rs\.?|inr|[₹$€£])\s*)?\d/i.test(question) ||
      (require('./ai-assist-catalog').parse(question)?.kind === 'create' && /\d/.test(question)));
  const ambiguousPrice = (cart || draft) && pricedAdd;
  const counted = community && chat && billLineReply(question);
  const previousBill =
    community &&
    chat &&
    (pricedAdd || counted || asksBillTax(question)) &&
    (await platform.previousAnswer(req, chat, { requireLastMessage: true }))?.manual_bill_line ===
      String(req.tenantContext.branchId);
  const continuing = previousBill && (pricedAdd || counted);
  const manualLine = community && (continuing || pricedOrderLine(question));
  const steps = community && !manualLine && manualBasket(question, previousBill);
  if (!subject && !summary && !ambiguousPrice && !manualLine && !steps) return null;
  let context;
  let answer = manualLine
    ? (continuing && counted
        ? 'In New Sale, select “' +
          counted.name +
          '” and set the quantity to ' +
          counted.quantity +
          '.'
        : 'Open New Sale, select the item and enter the quantity.') +
      '\nCheck the price and tax before payment. No sale was saved.'
    : steps || 'No open bill is visible here.\nOpen your cart in New Sale to check its items.';
  if (cart || draft) {
    if (cart && draft) fail('Choose one current bill.', 409);
    await authorize(req, !!cart || !!summary);
    if (!allowed(req.user, 'sales', 'read') || !allowed(req.user, 'item', 'read'))
      fail('Your role cannot check bill items.', 403);
    let lines, bill;
    if (cart) {
      const key = /^([a-f\d]{24}):(\d+)$/i.exec(cart);
      if (!key) fail('Review the current bill.', 409);
      const review = await req.db.collection('assist_cash_reviews').findOne(
        {
          _id: new ObjectId(key[1]),
          session: access.session(req),
          ...revisionFilter(Number(key[2])),
          cancelled: { $exists: false },
          started: { $exists: false },
          ...liveReview(),
        },
        {
          projection: {
            'bill.lines': 1,
            'bill.currency': 1,
            'bill.currencyDigits': 1,
            'bill.tax': 1,
            'bill.rounding': 1,
            'bill.discountPercent': 1,
            'bill.total': 1,
          },
        }
      );
      if (!review) fail('This receipt changed or closed. Review the current bill.', 409);
      bill = review.bill;
      lines = bill.lines;
    } else {
      const last = await platform.previousAnswer(req, chat, { requireLastMessage: true });
      if (!last) fail('Review the current basket again.', 409);
      const text = checkoutLines(req, last);
      context = text.split('\n').map((line) => {
        const [qty, id] = line.split(' x ');
        return { qty, id };
      });
      if (summary) {
        const priced = await previewBasket(
          req,
          context.map(({ qty, id }) => qty + ' x @item:' + id).join('\n')
        );
        bill = priced.receipt_summary;
        lines = priced.payload.lines;
      } else {
        const model = await dashboard.ensureContext(req);
        const selected = await drafts
          .resolveItems(
            model,
            context.map(({ qty, id }) => qty + ' x @item:' + id).join('\n'),
            'pos'
          )
          .catch(() => fail('An item or quantity has changed. Review the current basket.', 409));
        lines = selected.map(({ item, qty }) => ({
          item_id: String(item._id),
          item_name: item.name,
          qty,
        }));
      }
    }
    if (ambiguousPrice) {
      answer =
        'Nothing was added. Give the quantity and item name to use the saved price on this bill.\nFor a new product, say “Create item” with its name and price.';
    } else if (summary) {
      const digits = bill.currencyDigits ?? 2;
      const total =
        'Total ' +
        bill.currency +
        ' ' +
        bill.total.toFixed(digits) +
        ' including tax ' +
        bill.tax.toFixed(digits) +
        '.';
      const entries =
        lines
          .slice(0, 5)
          .map((l) => l.qty + ' × ' + l.item_name)
          .join(', ') + (lines.length > 5 ? ' and ' + (lines.length - 5) + ' more' : '');
      const qty = lines.reduce((n, l) => n + Number(l.qty), 0);
      const count =
        (lines.every((l) => Number.isSafeInteger(l.qty)) && Number.isSafeInteger(qty)
          ? qty + (qty === 1 ? ' item across ' : ' items across ')
          : '') +
        lines.length +
        (lines.length === 1 ? ' line' : ' lines');
      if (summary === 'tax_basis') {
        answer = billTaxBasis(lines) + '\n' + total;
      } else if (summary.discount !== undefined) {
        answer = await discountPreview(req, bill, lines, summary.discount);
      } else if (summary === 'rounding') {
        answer =
          'Outlet rounding on this bill is ' +
          bill.currency +
          ' ' +
          (bill.rounding ?? 0).toFixed(digits) +
          '.\n' +
          total;
      } else if (summary.rate) {
        const matches = lines.filter(
          (line) => drafts.sellingUnit(line.unit || '')?.[0] === summary.rate
        );
        answer =
          matches.length > 3
            ? 'Several items use this unit. Check the unit prices on this bill.'
            : matches.length
              ? matches
                  .map(
                    (line) =>
                      line.item_name +
                      ' — ' +
                      bill.currency +
                      ' ' +
                      line.unit_price.toFixed(digits) +
                      ' per ' +
                      summary.rate +
                      ' on this bill.'
                  )
                  .join('\n')
              : 'No item on this bill is sold per ' + summary.rate + '.';
      } else answer = summary === 'total' ? total : count + ' — ' + entries + '.\n' + total;
    } else {
      const keys = await cartKeys(req, lines);
      const find = (name) => lines.filter((_, i) => keys[i].includes(name.toLowerCase()));
      let matches = find(subject);
      if (!matches.length) matches = find(subject.replace(/^(?:an?|the|any) /i, ''));
      answer =
        matches.length === 1
          ? matches[0].qty + ' × ' + matches[0].item_name + ' on this bill.'
          : matches.length
            ? 'Several items match on this bill. Enter the item code.'
            : 'No exact match for “' + subject + '” on this bill.';
    }
  }
  const conversation_id = await platform.saveMessage(req, chat, 'user', { question });
  const response = {
    intent: 'receipt_help',
    answer,
    conversation_id,
    ...(context ? { checkout_draft_active: true } : {}),
  };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...response,
    ...(summary === 'tax_basis' && cart
      ? { bill_tax_review: { branch: String(req.tenantContext.branchId), review: cart } }
      : {}),
    ...(manualLine || steps ? { manual_bill_line: String(req.tenantContext.branchId) } : {}),
    ...(ambiguousPrice
      ? { awaiting_bill_line: { branch: String(req.tenantContext.branchId), review: cart || null } }
      : {}),
    ...(context
      ? {
          cart_presence: true,
          basket_context: context,
          scope: { branch_id: String(req.tenantContext.branchId) },
        }
      : {}),
  });
  return response;
}

async function cartKeys(req, lines) {
  const rows = await req.db
    .collection('items')
    .find(
      {
        license: req.tenantContext.licenseId,
        _id: { $in: lines.map((line) => new ObjectId(line.item_id)) },
      },
      { projection: { itemid: 1, sku: 1, barcode_id: 1 } }
    )
    .toArray();
  return lines.map((line) => {
    const row = rows.find((item) => String(item._id) === line.item_id);
    return [line.item_id, line.item_name, row?.itemid, row?.sku, row?.barcode_id]
      .filter(Boolean)
      .map((key) => String(key).toLowerCase());
  });
}

function encodeLines(rows) {
  return rows.map((line) => line.qty + ' x @item:' + line.item_id).join('\n');
}

async function editCartLines(req, bill, change, allowEmpty = false) {
  const lines = bill.lines.map((line) => ({ ...line }));
  if (change.adding) {
    const extra =
      change.resolved ||
      (await chatLines(req, change.text, { deferChoices: true, forSale: true, channel: 'pos' }));
    return lines.length ? encodeLines(lines) + '\n' + extra : extra;
  }
  const keys = await cartKeys(req, lines);
  if (change.replacements) {
    // Names can include the separator itself. Only accept a unique source on the bill.
    const matches = change.replacements.flatMap(({ source, target }) =>
      lines.filter((_, i) => keys[i].includes(source)).map((line) => ({ line, target }))
    );
    if (matches.length !== 1) fail('Choose one item on this bill by its exact name or code.');
    const { line, target } = matches[0];
    const replacement = await chatLines(req, target, {
      deferChoices: true,
      forSale: true,
      channel: 'pos',
      defaultQty: line.qty,
    });
    if (drafts.parse(replacement).length !== 1) fail('Choose one replacement product at a time.');
    return lines.map((row) => (row === line ? replacement : encodeLines([row]))).join('\n');
  }
  if (Object.hasOwn(change, 'count')) {
    if (!(change.count > 0 && change.count <= 100000))
      fail('Enter a positive quantity with up to three decimal places.');
    const target = change.text.toLowerCase();
    const matches = lines.filter((_, index) => keys[index].includes(target));
    const implicit = /^(it|that|this|the quantity|quantity|qty)$/.test(target);
    let focused;
    if (implicit && lines.length > 1 && req.body.cart_review && req.body.conversation_id) {
      const previous = await platform.previousAnswer(req, req.body.conversation_id, {
        requireLastMessage: true,
      });
      const focus = previous?.bill_line_focus;
      if (
        focus?.branch === String(req.tenantContext.branchId) &&
        focus.review === req.body.cart_review
      ) {
        const selected = lines.filter((row) => row.item_id === focus.item);
        if (selected.length === 1) focused = selected[0];
      }
    }
    if (implicit && lines.length > 1 && !focused)
      fail('Which item should change? Give its exact name or code and the new quantity.');
    const line = implicit ? (focused ?? lines[0]) : matches.length === 1 ? matches[0] : null;
    if (!line) fail('Choose an item on this bill by its exact name or code.');
    const unit = drafts.sellingUnit(line.unit || '')?.[0];
    if ((change.weight && unit !== 'kg' && unit !== 'g') || (change.unit && unit !== change.unit))
      fail('Check the selling unit on the bill. The quantity is unchanged.');
    const units = Math.round(change.count * 1000);
    const next = change.direction ? Math.round(line.qty * 1000) + change.direction * units : units;
    if (next <= 0) fail('This would leave no units. Use Remove to take the item off the bill.');
    if (next > 100000000) fail('The revised quantity is too large.');
    line.qty = next / 1000;
    return encodeLines(lines);
  }
  let query = change.text.toLowerCase(),
    qty;
  if (!keys.some((names) => names.includes(query))) {
    const parsed = drafts.parse(
      await chatLines(req, change.text, { forSale: true, channel: 'pos' })
    );
    if (parsed.length !== 1) fail('Remove one item line at a time.');
    query = parsed[0].query.toLowerCase();
    if (startsWithQuantity(change.text) || hasTrailingSpokenQuantity(change.text))
      qty = parsed[0].qty;
  }
  const indexes = keys
    .map((names, index) => (names.includes(query) ? index : -1))
    .filter((index) => index >= 0);
  if (indexes.length !== 1) fail('Choose an item on this bill by its exact name or code.');
  const index = indexes[0];
  if (qty > lines[index].qty) fail('The quantity to remove exceeds the quantity on the bill.');
  if (qty === undefined || qty === lines[index].qty) lines.splice(index, 1);
  else lines[index].qty = Math.round((lines[index].qty - qty) * 1000) / 1000;
  if (!lines.length && !allowEmpty) fail('This is the last item. Cancel the bill to discard it.');
  return encodeLines(lines);
}

// Only method lists can introduce a split this way. Keep the original
// message for history and never infer a payment amount or approval.
function splitMethodList(question) {
  const match =
    /^(?:please\s+)?(?:pay|use)(?:\s+(?:with|by|via))?\s+(.+?)\s+for\s+(?:the\s+|a\s+)?split\s+payment[.!?]?$/iu.exec(
      question.trim()
    );
  if (!match) return;
  const parts = splitParts(match[1]);
  if (
    parts.length >= 2 &&
    parts.every((part) => /^(?:cash|upi|(?:(?:credit|debit) )?card)$/i.test(part))
  )
    return match;
}

function requestsSplit(question) {
  if (splitMethodList(question)) return true;
  return /^(?:please\s+)?split\s+(?:the\s+)?(?:bill|payment)(?:\s+(?:between|across|among)\s+.+)?[.!?]?$/iu.test(
    question.trim()
  );
}

function billDiscount(question) {
  const text = question.trim().replace(/\s+/g, ' ');
  if (
    text.endsWith('?') &&
    !/^(?:please |can you |could you |would you |apply |give |take |knock |discount |reduce )/i.test(
      text
    )
  )
    return null;
  const request = text
    .replace(/^(?:please |can you |could you |would you ){1,2}/i, '')
    .replace(/(?:,? please)?[?!.]?$/i, '')
    .replace(/^(?:give me|knock) /i, 'take ')
    .replace(
      /^(?:discount|reduce) (?:the |this |my )?(?:whole |entire |current )?(?:bill|sale|cart|basket) by ([a-z]+(?:[ -][a-z]+)?|\d+(?:\.\d+)?) ?(%|per ?cent)$/i,
      'apply $1 $2 off'
    )
    .replace(/\bper cent\b/i, 'percent')
    .replace(/\b(the|this|my) (?:whole|entire) (bill|sale|cart|basket)$/i, 'the $2')
    .replace(
      /^(?:(?:apply|give|add|set|take) )?(?:a )?([a-z]+(?:[ -][a-z]+)?) ?(?:per ?cent|%)(?= |$)/i,
      (original, word) => {
        const rate = spokenNumber(word);
        return rate === undefined ? original : rate + '%';
      }
    );
  return /^(?:(?:please|apply|add|give|set|take)\s+)*(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:discount|off)(?:\s+(?:(?:on|to|for)\s+)?(?:this|the|current|the current)\s+(?:sale|bill|cart|basket))?(?:(?:[,;]\s*|\s+and\s+)(?:complete|finish|finali[sz]e)\s+(?:(?:this|the|my)\s+)?(?:sale|bill|checkout))?[.!]?$/i.exec(
    request
  );
}

function replacementStep(text) {
  const match = /^(?:(?:please|could you|can you)\s+)?(replace|swap)\s+(.+?)[?!.]?$/i.exec(
    text.trim()
  );
  if (!match) return null;
  const separator = match[1].toLowerCase() === 'replace' ? /\s+with\s+/gi : /\s+for\s+/gi;
  const replacements = Array.from(match[2].matchAll(separator), (hit) => ({
    source: match[2].slice(0, hit.index).toLowerCase(),
    target: match[2].slice(hit.index + hit[0].length),
  }));
  return replacements.length ? { replacements } : null;
}

// A series of edits has one approval boundary. Resolve intermediate products
// in memory and let prepareReview price and persist only the final basket.
function cartPlan(question, visible) {
  const parts = question
    .trim()
    .split(
      /(?:\s*[,;]\s*(?:(?:and|then)\s+)?|\s+(?:and(?:\s+then)?|then)\s+)(?=(?:please\s+)?(?:replace|swap|add|remove|drop|take|apply|give|set|change|increase|reduce|decrease|make)\s)/i
    );
  const replacement = visible && replacementStep(parts[0]);
  if (!replacement && (parts.length < 2 || !(cartEdit(parts[0]) || billDiscount(parts[0]))))
    return null;
  const steps = [];
  let discount;
  if (parts.length > 8) return { invalid: true };
  for (const part of parts) {
    const deal = billDiscount(part);
    if (deal && !discount) discount = deal;
    else {
      const step = (visible && replacementStep(part)) || cartEdit(part);
      if (!step || pricedBasket(part)) return { invalid: true };
      steps.push(step);
    }
  }
  return { steps, discount };
}

async function planLines(req, bill, plan) {
  if (plan.invalid)
    fail('Use up to eight item changes with one bill discount. The bill is unchanged.');
  let lines = bill.lines;
  for (const step of plan.steps) {
    const text = await editCartLines(req, { lines }, step, true);
    if (!text) {
      lines = [];
      continue;
    }
    try {
      const resolved = await drafts.resolveItems(
        await dashboard.ensureContext(req),
        text,
        'pos',
        true
      );
      lines = resolved.map(({ item, qty }) => ({
        item_id: String(item._id),
        item_name: item.name,
        qty,
      }));
    } catch (error) {
      if (error.picker)
        fail(
          'Use the exact name or SKU for ' +
            error.picker.query +
            ' and repeat the changes. The bill is unchanged.'
        );
      throw error;
    }
  }
  if (!lines.length) fail('Keep at least one item or cancel the bill.');
  return encodeLines(lines);
}

function customerPriceRequest(question, visible = true) {
  const namedPrice =
    /^(?:(?:please|can you|could you)\s+)*(?:use|apply|refresh)\s+(?:the\s+)?(?:saved|existing)\s+(?:pricing|prices|discount|price list)\s+for\s+(?:customer|client|member)\s+([\p{L}\p{M} .’'-]{1,100}|\+?\d{7,15})[!?]?$/iu.exec(
      question.trim().replace(/\.$/, '')
    ) ||
    (visible &&
      !/\b(?:customer|client|member)['’]s\s/i.test(question) &&
      /^(?:(?:please|can you|could you)\s+)*(?:use|apply|refresh)\s+([\p{L}\p{M} .’'-]{1,100})['’]s\s+(?:saved|existing)\s+(?:discount|pricing|prices|price list)[.!?]?$/iu.exec(
        question.trim()
      ));
  const customerPrice =
    !!namedPrice ||
    /^(?:(?:please|can you|could you)\s+)*(?:apply|use|refresh)\s+(?:(?:a|the|this|selected|saved)\s+)*(?:customer|client|member)(?:['’]s|[- ]specific)?\s+(?:saved\s+)?(?:discount|pricing|price list|prices)(?:\s+(?:on|to|for)\s+(?:this|the|my)\s+(?:sale|bill|cart))?[.!?]?$/i.test(
      question.trim()
    );
  return { namedPrice, customerPrice };
}

// A saved price on a bill is separate from configuring an ongoing price list.
// Ask for the buyer before creating a payment review, and only accept a short
// answer on the same displayed basket or revision.
async function priceForCustomer(
  req,
  preferences,
  question,
  { draftLines, review, id, revision, namedPrice, pending }
) {
  requireCustomerPricing(req);
  if (review?.bill.credit || review?.offer)
    fail('Review this customer or offer in New Sale before changing pricing.');
  const { branchId, licenseId } = req.tenantContext;
  const discountOnly = pending ? pending.discountOnly : /\bdiscount\b/i.test(question);
  const target = pending ? question.trim() : namedPrice?.[1]?.trim();
  let selectedCustomer = req.body.customer_context || review?.bill.priceCustomer;
  if (target) {
    const matches = await require('./ai-assist-group-pricing').matchCustomers(
      req.db,
      { branch_id: branchId, license: licenseId },
      target
    );
    // Let a new question or command leave the customer prompt normally.
    if (
      !matches.length &&
      pending &&
      /^(?:show|find|list|check|what|when|which|where|how|why|can|calculate|cancel|stop|never mind|create|sell|add|remove|apply|use|give|pay|print|open|help|stock|sales)\b/i.test(
        target
      )
    )
      return null;
    if (matches.length !== 1)
      fail(
        matches.length
          ? 'Several customers match. Choose the customer record or use their unique phone number.'
          : 'No active customer matches in this outlet. Check the name or phone number.'
      );
    selectedCustomer = String(matches[0]._id);
    if (req.body.customer_context && req.body.customer_context !== selectedCustomer)
      fail('The selected customer is different. Open the matching customer record first.');
  }
  if (!selectedCustomer) {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    const response = {
      intent: 'receipt_help',
      answer:
        conversation_id && (draftLines || req.body.cart_review)
          ? 'Which customer? Enter their exact name or phone number.\nI’ll use their saved ' +
            (discountOnly ? 'discount' : 'pricing') +
            ' for this bill only.'
          : 'Who is this bill for? Say “Use the saved ' +
            (discountOnly ? 'discount' : 'pricing') +
            ' for customer” followed by their name.',
      ...(draftLines ? { checkout_draft_active: true } : {}),
    };
    await platform.saveMessage(req, conversation_id, 'assistant', {
      ...response,
      scope: { branch_id: String(branchId) },
      customer_pricing: { discountOnly, ...(id ? { cart: id + ':' + revision } : {}) },
      ...(draftLines
        ? {
            basket_context: draftLines.split('\n').map((line) => {
              const [qty, id] = line.split(' x ');
              return { qty: Number(qty), id };
            }),
          }
        : {}),
    });
    return { ...response, conversation_id };
  }
  if (typeof selectedCustomer !== 'string' || !/^[a-f0-9]{24}$/i.test(selectedCustomer))
    fail('Open the customer record, then ask to use their saved pricing on this bill.');
  const edited = await prepareReview(
    req,
    preferences,
    draftLines,
    undefined,
    id,
    undefined,
    undefined,
    { revision },
    { selectedCustomer, discountOnly }
  );
  return saveEditedReview(req, question, edited, true);
}

// Before a basket exists, keep only validated payment choices in this
// conversation. Never create a cash review until the operator picks items.
async function splitSetup(req, text, expected) {
  await authorize(req, true);
  const methods = require('./payment-methods');
  const branch = await req.db.collection('branches').findOne({
    _id: req.tenantContext.branchId,
    license: req.tenantContext.licenseId,
  });
  if (!branch) fail('Outlet unavailable.');
  const enabled = await methods.read(req.db, branch);
  const equal = /^(?:equally|evenly)[.!]?$/i.test(text);
  const entered = equal ? null : splitTender(text);
  const names = equal
    ? expected
    : (entered ? entered.split.map((p) => p.method) : splitParts(text)).map((part) =>
        methods.canonical(part)
      );
  const valid =
    names?.length >= 2 &&
    new Set(names).size === names.length &&
    names.every((name) => enabled.includes(name)) &&
    (!expected ||
      (expected.length === names.length && expected.every((name) => names.includes(name))));
  if (
    !valid ||
    entered?.split.some((p) => p.remainder || (!entered.even && !(Number(p.amount) > 0)))
  ) {
    const display = (name) => (name === 'Upi' ? 'UPI' : name);
    const missing = names?.find((name) => name && !enabled.includes(name));
    return {
      intent: 'receipt_help',
      answer:
        'No open bill. ' +
        (missing ? display(missing) + ' is unavailable.' : 'Check the split.') +
        '\n' +
        (enabled.length < 2
          ? 'Splitting needs two enabled methods.'
          : 'Choose at least two from ' + enabled.map(display).join(', ') + '.'),
      ...(enabled.length >= 2 ? { pending_split: { branch: String(branch._id) } } : {}),
    };
  }
  const label = names.map((x) => (x === 'Upi' ? 'UPI' : x)).join(' + ');
  const tender =
    equal || entered?.even
      ? { even: true, split: names.map((method) => ({ method })) }
      : entered
        ? { split: entered.split.map((part, i) => ({ ...part, method: names[i] })) }
        : undefined;
  return {
    intent: 'receipt_help',
    answer: tender
      ? (tender.even ? 'Equal split' : 'Split') +
        ' · ' +
        label +
        '\nChoose a product or type quantities and names.'
      : 'No open bill. ' + label + '\nEnter amounts by method or say “equally”.',
    pending_basket: {
      branch: String(branch._id),
      discount: 0,
      methods: names,
      ...(tender ? { tender } : {}),
    },
  };
}

// A printed pack size identifies a variant, never a quantity or a conversion.
const sizeLabel = /\b(\d+(?:\.\d+)?)\s*(ml|l|g|kg|oz)\b/gi;
function packSize(label) {
  const matches = Array.from(label.matchAll(sizeLabel));
  return matches.length === 1 ? matches[0][1] + matches[0][2].toLowerCase() : null;
}
async function itemChoiceReply(req, question) {
  if (
    !req.body.conversation_id ||
    req.body.cart_review ||
    req.body.checkout_draft ||
    question.length > 200
  )
    return null;
  const prior = await platform.previousAnswer(req, req.body.conversation_id, {
    requireLastMessage: true,
  });
  const pending = prior?.intent === 'sale_item_search' && prior.pending_size;
  if (!pending || pending.branch !== String(req.tenantContext.branchId)) return null;
  const sizeOnly =
    /^(?:the\s+)?\d+(?:\.\d+)?\s*(?:ml|l|g|kg|oz)(?:\s+one)?(?:\s+please)?[.!]?$/i.test(
      question.trim()
    );
  if (!pending.unit && !sizeOnly) return null;
  const normalize = (label) =>
    label
      .trim()
      .toLowerCase()
      .replace(/[,\s]+/g, ' ');
  const size = packSize(question);
  const matches = pending.sizes.filter((row) =>
    pending.unit ? normalize(row.name) === normalize(question) : row.size === size
  );
  if (pending.unit && !matches.length) return null;
  const preferences = await authorize(req, true);
  if (pending.unit && (matches.length !== 1 || pending.until <= Date.now()))
    fail('Choose the item from a fresh search. No sale was recorded.');
  const selected = matches[0];
  if (pending.until <= Date.now() || !selected)
    fail('Choose an available size from a fresh item search. No sale was recorded.');
  const lines = pending.quantity + ' x @item:' + selected.id;
  const [row] = await drafts
    .resolveItems(await dashboard.ensureContext(req), lines, 'pos')
    .catch((error) => {
      if (error.unavailableLine)
        fail('That item is no longer available. Choose another item.', 409);
      throw error;
    });
  if (
    !row ||
    String(row.item._id) !== selected.id ||
    (pending.unit && drafts.sellingUnit(row.item.unit || '')?.[0] !== pending.unit) ||
    drafts.choice(row.item, 'pos').name !== selected.name
  )
    fail('The item changed. Choose the item again before checkout.', 409);
  const review = await prepareReview(
    req,
    preferences,
    lines,
    undefined,
    undefined,
    0,
    undefined,
    req.body,
    { expectedUnit: pending.unit }
  );
  return saveReview(req, question, review);
}

async function reviseFromChat(req, question) {
  const selectedItem = await itemChoiceReply(req, question);
  if (selectedItem) return selectedItem;
  const splitRequest = requestsSplit(question);
  // Never substitute a saved receipt for a missing draft or silently start
  // a second bill. Only explicit checkout edits belong to this recovery flow.
  const scoped = /\b(?:bill|sale|checkout|basket|cart)[.!?]?$/i.test(question.trim());
  const deal = scoped && billDiscount(question);
  const target = scoped && !deal && cartEdit(question);
  const unnamed =
    target && /^(?:(?:another|an?|one(?: more)?)\s+)?(?:item|product)$/i.test(target.text);
  const saveSetup = async (response) => {
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    if (conversation_id) await platform.saveMessage(req, conversation_id, 'assistant', response);
    const item_picker = response.pending_basket &&
      (!response.pending_basket.methods || response.pending_basket.tender) && {
        newDraft: true,
        ...(response.pending_basket.tender ? { tender: response.pending_basket.tender } : {}),
        quantity: 1,
        query: '',
        line: 0,
        lines: [''],
        choices: [],
        discountPercent: response.pending_basket.discount,
      };
    return { ...response, conversation_id, ...(item_picker ? { item_picker } : {}) };
  };
  const missingBill = async () => {
    if (!splitRequest && !deal && !unnamed) return null;
    if (splitRequest) {
      const parts =
        splitMethodList(question) || /\b(?:between|across|among)\s+(.+)$/i.exec(question.trim());
      return saveSetup(await splitSetup(req, parts?.[1] || ''));
    }
    await authorize(req);
    const rate = deal ? Number(deal[1]) : 0;
    if (
      !Number.isFinite(rate) ||
      rate > 100 ||
      Math.abs(rate * 100 - Math.round(rate * 100)) > 1e-8
    )
      fail('Enter a discount between 0 and 100 percent with at most two decimal places.');
    const remove = unnamed && !target.adding;
    return saveSetup({
      intent: 'receipt_help',
      page: 'sales/new',
      answer: remove
        ? 'No open bill. Remove items in New Sale.\nFor a paid bill, use Sales History → Return Sale.'
        : (deal ? 'New bill · ' + rate + '% off' : 'No open bill. Start a new draft here.') +
          '\nChoose a product or type quantities and names.',
      ...(!remove
        ? { pending_basket: { branch: String(req.tenantContext.branchId), discount: rate } }
        : {}),
    });
  };
  if (!req.body.conversation_id && !req.body.cart_review && !req.body.checkout_draft)
    return missingBill();
  const cancelSetup =
    /^(?:cancel(?: (?:bill setup|checkout|sale))?|never mind|nevermind)[.!]?$/i.test(
      question.trim()
    );
  const methodParts = /^(?:cash|upi|(?:(?:credit|debit) )?card)\b/i.test(question.trim())
    ? splitParts(question)
    : [];
  const methodList =
    methodParts.length >= 2 &&
    methodParts.every((part) =>
      ['Cash', 'Card', 'Upi'].includes(require('./payment-methods').canonical(part))
    );
  const compact = spokenParts(question);
  const splitReply =
    compact ||
    /^(?:equally|evenly)[.!]?$/i.test(question.trim()) ||
    (/^(?:[₹0-9]|rs\.?\s|inr\s|cash\s|(?:debit |credit )?card\s|upi\s)/i.test(question.trim()) &&
      /\d/.test(question) &&
      splitParts(question).length >= 2 &&
      /\b(?:cash|card|upi)\b/i.test(question));
  let last;
  if (
    !req.body.cart_review &&
    !req.body.checkout_draft &&
    (cancelSetup ||
      methodList ||
      splitReply ||
      (startsWithQuantity(question) &&
        !/\b(?:sales?|discount|off|instead|unless|if|without|not|orders?|purchase|stock|inventory|suppliers?|refund|remove|return|yesterday|today|last)\b|[%?]/i.test(
          question
        )))
  ) {
    const previous = (last = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    }));
    const pending = previous?.pending_basket;
    const choosingMethods = previous?.pending_split?.branch === String(req.tenantContext.branchId);
    if (
      previous?.intent === 'receipt_help' &&
      (choosingMethods || pending?.branch === String(req.tenantContext.branchId))
    ) {
      if (cancelSetup) {
        const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
          question,
        });
        const response = {
          intent: 'receipt_help',
          answer: 'Bill setup cancelled. No sale or payment was recorded.',
        };
        await platform.saveMessage(req, conversation_id, 'assistant', response);
        return { ...response, conversation_id };
      }
      if (choosingMethods) {
        if (methodList || splitReply)
          return saveSetup(await splitSetup(req, compact || question.trim()));
        return null;
      }
      if (methodList)
        return pending.methods
          ? saveSetup(await splitSetup(req, compact || question.trim()))
          : null;
      if (pending.methods && splitReply)
        return saveSetup(await splitSetup(req, compact || question.trim(), pending.methods));
      if (splitReply && !startsWithQuantity(question)) return null;
      if (pending.methods && !pending.tender)
        return saveSetup(await splitSetup(req, pending.methods.join(' and '), pending.methods));
      const draft = parse('Sell ' + question);
      const basket = draft || parse('Add ' + question);
      if (basket && !basket.priced)
        return propose(req, question, {
          ...basket,
          ...(pending.tender && !basket.tender ? { tender: pending.tender } : {}),
          orderText: pending.discount
            ? basket.orderText + ' with ' + pending.discount + '% off'
            : basket.orderText,
        });
    }
  }
  const plan = cartPlan(question, req.body.cart_review || req.body.checkout_draft);
  const discount = plan ? plan.discount : billDiscount(question);
  const itemDeal = plan
    ? null
    : !discount &&
      !/\boff (?:the |our )?(?:entire |whole )?menu[.!?]?$/i.test(question.trim()) &&
      !/\b(?:all (?:catalog )?(?:items|products)|coupon|item defaults)\b/i.test(question) &&
      /^(?:(?:please|apply|give|add|take)\s+)*(?:a\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:discount|off)\s+(?:(?:on|to|for)\s+)?(.+?)[!?]?$/i.exec(
        question
      );
  const priced = plan ? null : pricedBasket(question);
  let change = plan
    ? null
    : priced?.addToCart
      ? { adding: true, text: priced.product, quote: priced.quote }
      : !discount && !itemDeal && !priced && cartEdit(question);
  const pay = !plan && /^(?:please\s+)?pay(?:ing)?\s+(.+)$/iu.exec(question);
  let split = plan
    ? null
    : /^(?:please\s+)?split(?:\s+(?:the\s+)?(?:bill|payment))?(?:\s+(?:between|across|among))?\s+(.+)$/iu.exec(
        question
      ) ||
      splitMethodList(question) ||
      (pay && allocationClause(pay[1]) ? pay : null);
  const switchMethod = plan
    ? null
    : /^(?:(?:please|actually)\s+)*(?:pay(?:ing)?(?:\s+(?:by|via|with))?|(?:switch|change|set)(?:\s+(?:the\s+)?(?:payment|payment method))?\s+to|use)\s+((?:(?:credit|debit)\s+)?card|upi|cash)(?:\s+instead)?[.!?]?$/i.exec(
        question
      );
  const visible = req.body.cart_review || req.body.checkout_draft;
  const { namedPrice, customerPrice } = customerPriceRequest(question, !!visible);
  const correction = req.body.cart_review && !req.body.checkout_draft && splitCorrection(question);
  let edit =
    correction || customerPrice || plan || discount || itemDeal || change || split || switchMethod;
  // Consume only the immediate reply to a priced-line clarification. The normal
  // checkout path below verifies the displayed lines or cash review revision.
  const countedReply = visible && req.body.conversation_id && !edit && billLineReply(question);
  let answeredLine = false;
  if (countedReply) {
    last = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    const pendingLine = last?.awaiting_bill_line;
    if (
      pendingLine?.branch === String(req.tenantContext.branchId) &&
      pendingLine.review === (req.body.cart_review || null) &&
      (req.body.cart_review || last.checkout_draft_active)
    ) {
      change = cartEdit('Add ' + question.trim());
      answeredLine = !!change?.adding;
      edit = change;
    }
  }
  const candidate =
    !edit &&
    visible &&
    req.body.conversation_id &&
    /^(?:[\p{L}\p{M} .’'-]{1,100}|\+?\d{7,15})$/u.test(question.trim());
  const reply =
    !req.body.checkout_draft &&
    req.body.conversation_id &&
    (compact || (/^(?:equally|evenly)[.!]?$/i.test(question.trim()) && question.trim()));
  if (!edit && !candidate && !reply) return null;
  const previous =
    last ||
    (await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: !!candidate || !!reply || !!change?.unit,
    }));
  const prompt =
    previous?.intent === 'split_payment_amounts' &&
    previous.pendingTender?.branch === String(req.tenantContext.branchId) &&
    previous.pendingTender;
  if (reply && prompt) {
    if (req.body.cart_review && req.body.cart_review !== prompt.id + ':' + prompt.revision)
      fail('This receipt changed or closed. Review the current bill.', 409);
    split = [question, spokenSplit(reply, prompt.methods)];
  }
  const pending =
    candidate &&
    previous?.intent === 'receipt_help' &&
    previous.scope?.branch_id === String(req.tenantContext.branchId) &&
    (req.body.cart_review
      ? previous.customer_pricing?.cart === req.body.cart_review
      : previous.checkout_draft_active === true) &&
    previous.customer_pricing;
  if (!edit && !pending && !split) return null;
  const displayed = /^([a-f\d]{24}):(\d+)$/i.exec(req.body.cart_review || '');
  const prior =
    previous?.intent === 'cash_sale_action' &&
    /^assist-cash-([a-f\d]{24})$/.exec(previous.checkoutKey || '');
  if (change?.unit && !prior && !displayed) return null;
  if (req.body.cart_review && !displayed) fail('Review the current bill before changing it.', 409);
  // Every checkout edit requires both permissions, including edits to an
  // existing review after the outlet administrator changes its settings.
  const preferences = await authorize(req, true);
  // A checkout basket has no payment review yet. Reprice the displayed IDs
  // in this outlet only for a recognised edit. Never revive it from chat text.
  // A tax explanation is read-only. Keep the verified review available
  // for the immediate split, with the same session and revision checks below.
  const taxReply =
    split &&
    !req.body.checkout_draft &&
    !displayed &&
    previous?.intent === 'receipt_help' &&
    previous.bill_tax_review?.branch === String(req.tenantContext.branchId) &&
    /^([a-f\d]{24}):(\d+)$/i.exec(previous.bill_tax_review.review);
  let id = displayed?.[1] || prior?.[1] || prompt?.id || taxReply?.[1];
  let revision = displayed
    ? Number(displayed[2])
    : taxReply
      ? Number(taxReply[2])
      : (prompt?.revision ?? previous?.revision ?? 0);
  const draftLines =
    !displayed && req.body.checkout_draft ? checkoutLines(req, previous) : undefined;
  if (draftLines && (customerPrice || pending))
    return priceForCustomer(req, preferences, question, { draftLines, namedPrice, pending });
  if (draftLines) {
    const draft = await prepareReview(
      req,
      preferences,
      draftLines,
      undefined,
      undefined,
      0,
      undefined,
      req.body,
      { editingBasket: true }
    );
    id = draft.cash_review;
    revision = draft.revision || 0;
  }
  if (!id) return missingBill();
  const review = await req.db.collection('assist_cash_reviews').findOne({
    _id: new ObjectId(id),
    session: access.session(req),
    ...revisionFilter(revision),
    cancelled: { $exists: false },
    started: { $exists: false },
    expires: { $gt: new Date() },
  });
  if (!review) fail('This receipt changed or closed. Review the current bill.', 409);
  if (correction) {
    if (!review.bill.allocation || Object.keys(review.bill.allocation).length < 2)
      fail('Choose Split payment and enter the amounts first.');
    if (correction.move) {
      const allocation = shiftSplit(review.bill, correction.move);
      const revised = await prepareReview(
        req,
        preferences,
        undefined,
        undefined,
        id,
        undefined,
        undefined,
        { revision, ...allocation }
      );
      return saveEditedReview(req, question, revised, review.bill.priceCustomer);
    }
    split = [question, correction.parts];
  }
  if (customerPrice || pending)
    return priceForCustomer(req, preferences, question, {
      review,
      id,
      revision,
      namedPrice,
      pending,
    });
  let lineEdit;
  if (itemDeal) {
    const keys = await cartKeys(req, review.bill.lines);
    const target = itemDeal[2].trim().toLowerCase();
    const matches = review.bill.lines.filter((_, i) => keys[i].includes(target));
    if (matches.length !== 1) fail('Choose an item on this bill by its exact name or code.');
    lineEdit = [{ item_id: matches[0].item_id, percent: Number(itemDeal[1]) }];
  }
  let revisedTender;
  if (split) {
    if (review.bill.credit) fail('This is a credit sale. Start a paid sale to split the payment.');
    revisedTender = splitTender(split[1]);
    if (!revisedTender) {
      const methods = require('./payment-methods');
      const branch = await req.db
        .collection('branches')
        .findOne({ _id: req.tenantContext.branchId, license: req.tenantContext.licenseId });
      if (!branch) fail('Outlet unavailable.');
      const enabled = await methods.read(req.db, branch, true);
      const names = splitParts(split[1]).map((part) => {
        const key = methods.canonical(part) || part;
        return enabled.find((name) => name.toLowerCase() === key.toLowerCase());
      });
      if (names.length < 2 || names.some((name) => !name) || new Set(names).size !== names.length)
        fail(
          'Choose at least two different enabled payment methods and enter one amount for each.'
        );
      const answer = 'How much was received by each payment method?';
      const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
        question,
      });
      if (conversation_id)
        await platform.saveMessage(req, conversation_id, 'assistant', {
          intent: 'split_payment_amounts',
          answer,
          pendingTender: {
            id,
            revision,
            methods: names,
            branch: String(req.tenantContext.branchId),
          },
        });
      return {
        intent: 'split_payment_amounts',
        conversation_id,
        ...(!review.offer ? { split_choices: splitOptions(enabled) } : {}),
        answer,
        split_amounts: {
          methods: names,
          review: id + ':' + revision,
          total: review.bill.total,
          currency: review.bill.currency,
          digits: review.bill.currencyDigits ?? 2,
        },
      };
    }
  }
  // Validate the same outlet and permissions after resolving any cart change,
  // including choices returned early and lookups that fail before pricing.
  const verifyChoices = require('./ai-assist-verified-read').beforeWrite(req, preferences);
  let quotedItem, lines;
  try {
    if (
      change &&
      !Object.hasOwn(change, 'count') &&
      !change.quote &&
      /^(?:(?:another|an?|one(?: more)?)\s+)?(?:item|product)$/i.test(change.text)
    ) {
      return {
        intent: 'cart_item_choice',
        conversation_id: req.body.conversation_id,
        answer: change.adding ? 'Which product should I add?' : 'Which item should I remove?',
        cart_item_choice: {
          adding: change.adding,
          review: id + ':' + revision,
          choices: change.adding
            ? []
            : review.bill.lines.map((line) => ({
                id: line.item_id,
                name: line.item_name,
                qty: line.qty,
              })),
        },
      };
    }
    if (change?.quote) {
      const extra = await chatLines(req, change.text, {
        deferChoices: true,
        forSale: true,
        channel: 'pos',
      });
      if (extra.includes('\n')) fail('Give the unit price for one item at a time.');
      let selected;
      try {
        selected = await drafts.resolveItems(
          await dashboard.ensureContext(req),
          extra,
          'pos',
          true
        );
      } catch (error) {
        if (error.picker) {
          const picker = {
            ...error.picker,
            quoted: change.quote,
            cart_review: id + ':' + revision,
          };
          return {
            intent: 'sale_item_search',
            conversation_id: req.body.conversation_id,
            item_picker: picker,
            answer:
              'Choose ' +
              picker.quantity +
              ' × ' +
              picker.query +
              ' for this bill. I’ll check ₹' +
              change.quote +
              ' each before adding it.',
          };
        }
        throw Object.assign(error, { statusCode: 400 });
      }
      if (selected.length !== 1) fail('Give the unit price for one item at a time.');
      quotedItem = String(selected[0].item._id);
      change.resolved = selected[0].qty + ' x ' + quotedItem;
    }
    lines = plan
      ? await planLines(req, review.bill, plan)
      : change
        ? await editCartLines(req, review.bill, change)
        : undefined;
  } finally {
    await verifyChoices();
  }
  let edited;
  try {
    edited = await prepareReview(
      req,
      preferences,
      lines,
      quotedItem ? Number(change.quote) : undefined,
      id,
      undefined,
      revisedTender,
      {
        revision,
        quotedItem,
        ...(correction ? { correctingSplit: true } : {}),
        ...(switchMethod
          ? { payment_method: require('./payment-methods').canonical(switchMethod[1]) }
          : {}),
        ...(lineEdit ? { line_discounts: lineEdit } : {}),
        ...(discount ? { discount_percent: Number(discount[1]) } : {}),
      }
    );
  } catch (error) {
    if (change?.adding && error.picker) {
      const kept = review.bill.lines.length;
      if (error.picker.line < kept) {
        delete error.picker;
        fail(
          'An existing item is unavailable. Remove it or cancel the bill before adding products.'
        );
      }
      error.picker.lines = error.picker.lines.slice(kept);
      error.picker.line -= kept;
      error.picker.cart_review = id + ':' + revision;
      if (quotedItem) error.picker.quoted = change.quote;
    }
    throw error;
  }
  // Bind a short correction to the item just added, even if a duplicate
  // merged into an earlier row. Never infer the target from display order.
  let focus;
  if (answeredLine) {
    const before = new Map(review.bill.lines.map((row) => [row.item_id, row.qty]));
    const increased = edited.receipt_summary.lines.filter(
      (row) => row.qty > (before.get(row.item_id) ?? 0)
    );
    if (increased.length === 1)
      focus = {
        item: increased[0].item_id,
        branch: String(req.tenantContext.branchId),
        review: edited.cash_review + ':' + edited.revision,
      };
  }
  return saveEditedReview(
    req,
    question,
    edited,
    review.bill.credit || review.bill.priceCustomer,
    focus
  );
}

async function saveEditedReview(req, question, edited, withCustomer, focus) {
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const { cash_review, ...summary } = edited;
  const reply = { ...summary, conversation_id, intent: 'cash_sale_action' };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...reply,
    checkoutKey: 'assist-cash-' + cash_review,
    ...(focus ? { bill_line_focus: focus } : {}),
    ...(withCustomer
      ? {
          customer_id: reply.receipt_summary.customer_id,
          scope: { branch_id: String(req.tenantContext.branchId) },
        }
      : {}),
  });
  if (focus) reply.receipt_summary = { ...reply.receipt_summary, can_correct_last_item: true };
  return { ...reply, cash_review };
}

async function cancel(req, res) {
  const preferences = await authorize(req);
  if (!ObjectId.isValid(req.params.id)) fail('Invalid cash-sale review.');
  const beforeWrite = require('./ai-assist-verified-read').beforeWrite(req, preferences);
  const db = await Base.getDb();
  await beforeWrite();
  const result = await db.collection('assist_cash_reviews').updateOne(
    {
      _id: new ObjectId(req.params.id),
      session: access.session(req),
      started: { $exists: false },
      ...liveReview(),
      ...revisionFilter(req.body?.revision),
    },
    { $set: { cancelled: true } }
  );
  if (!result.matchedCount)
    fail('This checkout changed, expired or was already submitted. Check Sales History.', 409);
  // Each conversational edit may add another turn for the same checkout.
  // None of those turns should ask for payment after cancellation.
  const checkoutKey = 'assist-cash-' + req.params.id;
  await db.collection('ask_posnic_conversations').updateMany(
    { ...platform.scope(req), 'messages.payload.checkoutKey': checkoutKey },
    {
      $set: {
        'messages.$[turn].payload.answer': 'Checkout cancelled.',
        'messages.$[turn].payload.checkout_status': 'cancelled',
      },
    },
    { arrayFilters: [{ 'turn.payload.checkoutKey': checkoutKey }] }
  );
  return res.json({ type: 'success', data: { cancelled: true } });
}
function canHold(bill) {
  return (
    !bill.priceCustomer &&
    !bill.split_draft &&
    !bill.allocation &&
    !bill.credit &&
    !bill.payment_method &&
    !bill.discountPercent &&
    !bill.lines.some((line) => line.discount_amount || line.discount_percentage)
  );
}
async function lookupCheckout(req, hold, { statusOnly = false } = {}) {
  const prefs = await authorize(req, !statusOnly);
  if (!ObjectId.isValid(req.params.id)) fail('Invalid cash-sale review.');
  const db = await Base.getDb(),
    reviews = db.collection('assist_cash_reviews');
  const key = {
    _id: new ObjectId(req.params.id),
    session: access.session(req),
    expires: { $gt: new Date() },
  };
  Object.assign(key, revisionFilter(req.body?.revision), { cancelled: { $exists: false } });
  const review = await reviews.findOne(key);
  if (!review) fail('Cash-sale review expired or unavailable.', 403);
  const beforeWrite = require('./ai-assist-verified-read').beforeWrite(
    req,
    prefs,
    review.tender?.creditCustomer ? creditEnabled : undefined
  );
  if (review.tender?.creditCustomer) await requireCreditAccess(req);
  if (review.bill?.priceCustomer) requireCustomerPricing(req);
  if (hold && (!canHold(review.bill) || review.offer || req.body?.cash_received !== undefined))
    fail('Use the New Sale screen to park this checkout.');
  if (review.started && Boolean(review.held) !== hold)
    fail('This checkout was already submitted. Check Sales History before starting another.', 409);
  const transaction = (hold ? 'assist-hold-' : 'assist-cash-') + key._id.toHexString();
  const record = require('./ai-assist-checkout-record');
  const existing = await db.collection('sales').findOne(
    {
      license: req.tenantContext.licenseId,
      branch_id: req.tenantContext.branchId,
      billing_transaction_id: transaction,
    },
    { projection: { ...record.projection, date: 1 } }
  );
  let dates;
  if (review.started || existing) {
    const times = existing ? [review.started, existing.date] : [review.started];
    const window = await require('./ai-assist-recorded-sales').recoveryWindow(req, db, times);
    if (!allowed(req.user, 'sales', 'read') || !window.allowed)
      fail(
        'Receipt access changed. Ask a manager to verify the sale before taking payment again.',
        403
      );
    dates = window.dates;
  }
  if (existing?.assist_posting_pending) {
    if (!review.started) fail('Check Sales History before retrying checkout.', 409);
    return { receipt: null, reviews, key, review, transaction, dates, pending: true, beforeWrite };
  }
  if (
    existing &&
    (!review.started ||
      !record.matches(existing, review.bill, platform.scope(req).user_id, hold) ||
      (review.receivedMinor !== undefined &&
        (!Number.isFinite(existing.cash_received) ||
          money.toMinor(existing.cash_received, review.bill) !== review.receivedMinor)))
  )
    fail(
      'The saved receipt does not match this checkout. Check Sales History before continuing.',
      409
    );
  // A sale may exist while its inventory postings still need reconciliation.
  const receipt =
    existing && !review.verifyStock
      ? {
          sales_id: String(existing._id),
          sale_number: existing.sales_id,
          duplicate: true,
          ...(existing.cash_received !== undefined
            ? { cash_received: existing.cash_received, change_due: existing.change_due }
            : {}),
        }
      : null;
  // A parked bill has no payment audit to flush, but its receipt still belongs
  // to the original operator and requires current access on every replay.
  if (receipt) await beforeWrite();
  if (receipt && !hold) {
    await require('./checkout-audit').flush(db, {
      license: req.tenantContext.licenseId,
      branch_id: req.tenantContext.branchId,
      _id: existing._id,
    });
  }
  return { receipt, reviews, key, review, transaction, dates, beforeWrite };
}
// Only replay server-captured movement records. This endpoint cannot submit
// a sale, charge a customer, or apply a second stock deduction.
async function repairStock(req, res) {
  if (
    !Number.isSafeInteger(req.body?.revision) ||
    (req.body.hold !== undefined && typeof req.body.hold !== 'boolean') ||
    Object.keys(req.body).some((k) => !['revision', 'hold'].includes(k))
  )
    fail('Invalid stock review.');
  const hold = req.body.hold === true;
  const { receipt, review, reviews, key, transaction, dates, beforeWrite } = await lookupCheckout(
    req,
    hold
  );
  if (receipt) return res.json({ type: 'success', data: receipt });
  const plan = review.repair;
  if (!review.verifyStock || !review.started || !plan?.movements?.length)
    fail('No stock history can be safely restored. Check Sales History.', 409);
  const db = await Base.getDb();
  const scope = {
    license: req.tenantContext.licenseId,
    branch_id: req.tenantContext.branchId,
    billing_transaction_id: transaction,
  };
  const record = require('./ai-assist-checkout-record');
  const sale = await db.collection('sales').findOne(
    {
      ...scope,
      _id: plan.saleId,
      ...(dates ? { date: dates } : {}),
      sales_id: review.reviewNumber,
      is_deleted: { $nin: [true, 1, '1'] },
    },
    { projection: { ...record.projection, assist_stock_repaired_at: 1 } }
  );
  const actor = platform.scope(req).user_id;
  if (
    !sale ||
    (!sale.assist_posting_pending && !sale.assist_stock_repaired_at) ||
    !record.matches({ ...sale, assist_posting_pending: false }, review.bill, actor, hold) ||
    (review.receivedMinor !== undefined &&
      (!Number.isFinite(sale.cash_received) ||
        money.toMinor(sale.cash_received, review.bill) !== review.receivedMinor))
  )
    fail('The saved bill changed. Check Sales History before continuing.', 409);
  const StockLogs = require('../repositories/stock-log.repository');
  const logs = new StockLogs();
  await beforeWrite();
  for (const movement of plan.movements) {
    if (
      !movement.checkoutMovementId ||
      movement.reference !== sale.sales_id ||
      String(movement.branch_id) !== String(scope.branch_id) ||
      String(movement.changed_by_userid) !== String(actor) ||
      !sale.items.some((item) => String(item.item_id) === String(movement.view_item_id))
    )
      fail('The movement does not match this bill.', 409);
    const result = await logs.createStockLog(movement);
    if (!result.status)
      fail('Stock history is still unavailable. Do not take another payment.', 503);
  }
  if (!(await require('../repositories/sale.repository').finishMovementRepair(sale, scope)))
    fail('The saved bill changed during verification.', 409);
  await reviews.updateOne(
    { ...key, started: review.started, 'repair.saleId': sale._id },
    { $unset: { repair: '', verifyStock: '', reviewNumber: '' } }
  );
  const verified = await lookupCheckout(req, hold);
  if (!verified.receipt) fail('Check Sales History before continuing.', 409);
  return res.json({ type: 'success', data: verified.receipt });
}

function creditAttempt(req, review, transaction) {
  return {
    license: req.tenantContext.licenseId,
    branchId: req.tenantContext.branchId,
    customerId: review.bill.customerId,
    checkout: transaction,
    reviewStarted: review.started,
  };
}

// This endpoint never claims a review or invokes checkout. A missing receipt
// after the claim may still be in flight and is never a reason to start over.
async function checkoutStatus(req, res) {
  res.set('Cache-Control', 'private, no-store');
  const { receipt, review, pending, transaction, beforeWrite } = await lookupCheckout(req, false, {
    statusOnly: true,
  });
  let retryCredit = false,
    reservedStock = false;
  if (
    !receipt &&
    !pending &&
    !review.verifyStock &&
    review.started &&
    review.tender?.creditCustomer &&
    review.bill.credit
  ) {
    const credit = require('./credit.service'),
      db = await Base.getDb();
    const attempt = creditAttempt(req, review, transaction);
    reservedStock = await credit.recoverReservations(db, attempt);
    retryCredit = reservedStock || (await credit.canRetryCheck(db, attempt));
  }
  await beforeWrite();
  const state = receipt
    ? 'recorded'
    : review.verifyStock
      ? 'verify_stock'
      : review.started
        ? 'processing'
        : review.bill.split_draft
          ? 'payment_required'
          : 'ready';
  return res.json({
    type: 'success',
    data: {
      state,
      ...(retryCredit ? { credit_retry: true } : {}),
      ...(reservedStock ? { reserved_stock: true } : {}),
      ...(review.repair ? { can_repair_stock: true } : {}),
      ...(review.verifyStock && review.reviewNumber ? { review_number: review.reviewNumber } : {}),
      receipt_summary: checkoutSummary(review.bill, review.offer),
      ...(receipt ? { receipt } : {}),
    },
  });
}
async function confirm(req, res, next, hold = false) {
  const { receipt, reviews, key, review, transaction, pending, beforeWrite } = await lookupCheckout(
    req,
    hold
  );
  if (receipt) return res.json({ type: 'success', data: receipt });
  if (review.verifyStock)
    return res.status(409).json({
      type: 'error',
      code: 'CHECKOUT_VERIFY_STOCK',
      review_number: review.reviewNumber,
      can_repair_stock: !!review.repair,
      message: 'Check inventory and Sales History before retrying this checkout.',
    });
  if (pending) fail('Checkout is still processing. Check Sales History before retrying.', 409);
  if (review.bill.split_draft)
    fail('The total changed. Review the split payments before confirming.', 409);
  // Restore proven debits before repricing, including the last available unit.
  if (review.started && !hold && review.tender?.creditCustomer && review.bill.credit) {
    await beforeWrite();
    const credit = require('./credit.service');
    try {
      await credit.recoverReservations(
        await Base.getDb(),
        creditAttempt(req, review, transaction),
        true
      );
    } catch {
      fail('Stock recovery could not be verified. Check the receipt before retrying.', 503);
    }
  }
  let bill;
  try {
    bill = await snapshot(
      req,
      review.linesText,
      review.bill.discountPercent,
      review.tender,
      lineDiscounts(review),
      { priceCustomer: review.bill.priceCustomer }
    );
  } catch (error) {
    // Only an unclaimed review can offer a different tender. Recovery for an
    // earlier attempt must check that receipt before any other payment.
    if (!review.started && !hold && Array.isArray(error.paymentChoices)) {
      await beforeWrite();
      return res.status(400).json({
        type: 'error',
        code: 'CHECKOUT_PAYMENT_CHANGED',
        message: error.message,
        payment_choices: review.offer ? [] : error.paymentChoices,
      });
    }
    // This check precedes the claim. A failed check can only be refreshed or cancelled.
    if (error instanceof drafts.CatalogReviewError && error.statusCode === 400)
      return res
        .status(400)
        .json({ type: 'error', code: 'CHECKOUT_CATALOG_BLOCKED', message: error.message });
    throw error;
  }
  if (review.offer)
    await require('./product-bundles').verifyOffer(req, review.offer, review.linesText, bill);
  const previous = { ...review.bill };
  if (previous.line) {
    previous.lines = [previous.line];
    delete previous.line;
  }
  if (!isDeepStrictEqual(bill, previous))
    return res.status(400).json({
      type: 'error',
      code: 'CHECKOUT_REVIEW_CHANGED',
      message: 'Sale details changed. Review the updated sale before confirming.',
    });
  const received = hold
    ? undefined
    : req.body?.cash_received === undefined
      ? review.tender?.amount
      : req.body.cash_received;
  if (received !== undefined) {
    if (bill.credit) fail('Cash cannot be received on a fully unpaid credit sale.');
    if (bill.allocation) fail('Confirm the reviewed split amounts.');
    if (bill.payment_method) fail('Cash cannot be received on this payment method.');
    const minor = tenderMinor(received, bill);
    if (minor < money.toMinor(bill.total, bill)) fail('Enter enough cash to cover the total.');
    req.cashReceivedMinor = minor;
    req.cashReceivedDigits = bill.currencyDigits ?? 2;
  }
  // The shop may revoke checkout during basket repricing. Recheck before claiming it.
  await beforeWrite();
  let expectedStart = { $exists: false };
  if (review.started && !hold && review.tender?.creditCustomer && bill.credit) {
    const retired = await require('./credit.service').retireCheck(
      await Base.getDb(),
      creditAttempt(req, review, transaction)
    );
    if (retired) expectedStart = review.started;
  }
  const started = new Date();
  const claimed = await reviews.updateOne(
    { ...key, ...liveReview(), started: expectedStart },
    {
      $set: {
        started,
        held: hold,
        ...(received !== undefined ? { receivedMinor: req.cashReceivedMinor } : {}),
      },
    }
  );
  if (!claimed.modifiedCount)
    fail(
      'This checkout expired or was already submitted. Check Sales History before starting another.',
      409
    );
  req.createSalePayload = {
    billing_transaction_id: transaction,
    ...(bill.discountPercent
      ? { extra_discount_type: 'percent', extra_discount: bill.discountPercent }
      : {}),
    sales_total: bill.total,
    payment_mode: hold
      ? ''
      : bill.credit
        ? 'Credit'
        : bill.allocation
          ? 'Mixed'
          : bill.payment_method || 'Cash',
    ...(bill.credit ? { unpaid: 'true' } : {}),
    ...(bill.allocation ? { multi_payment: bill.allocation } : {}),
    register_id: bill.registerId,
    customer_id: bill.customerId,
    customer_name: bill.customerName,
    customer_state: bill.customerState,
    customer_country: bill.customerCountry,
    customer_gst_number: bill.customerGst,
    customer_gst_type: bill.customerGstType,
    items: bill.lines.map((l) => ({
      item_id: l.item_id,
      item_name: l.item_name,
      item_quantity: l.qty,
      item_price_total: l.unit_price,
      tax: l.tax_value,
      tax_type: l.tax_type,
      item_discount: l.discount_amount || 0,
      item_discount_percentage: l.discount_percentage || 0,
      item_unit: l.unit,
    })),
  };
  req.assistCheckoutKey = transaction;
  if (review.tender?.creditCustomer) {
    req.verifyAssistCheckout = beforeWrite;
    req.assistCreditStarted = started;
  }
  req.markStockUncertain = (number, repair) =>
    reviews.updateOne(
      { ...key, started, held: hold },
      {
        $set: {
          verifyStock: true,
          ...(repair ? { repair } : {}),
          ...(number ? { reviewNumber: number } : {}),
        },
      }
    );
  // Only release the claim after a verified refusal and successful stock rollback.
  req.releaseRejectedStock = async () => {
    const result = await reviews.updateOne(
      { ...key, started, held: hold },
      { $unset: { started: '', held: '', receivedMinor: '' } }
    );
    return result.modifiedCount === 1;
  };
  if (hold) {
    req.body = req.createSalePayload;
    return sales.holdSale(req, res, next);
  }
  return sales.create(req, res, next);
}
async function search(req, res) {
  await authorize(req);
  const model = await dashboard.ensureContext(req);
  const data = await drafts.searchPage(
    model,
    await model.getCollection('items'),
    req.body?.query,
    'pos',
    req.body?.after
  );
  return res.json({ type: 'success', data });
}
module.exports = {
  cartPresence,
  requestsSplit,
  spokenParts,
  splitCorrection,
  customerPriceRequest,
  billDiscount,
  discountGuide,
  basketSummary,
  previewBasket,
  repairStock,
  currentRegister,
  checkoutStatus,
  priceBasket,
  parse,
  creditRequest,
  propose,
  reviewSelection,
  quoteBasis,
  basketBasis,
  reviseFromChat,
  preview,
  calculate,
  confirm,
  cancel,
  search,
};
