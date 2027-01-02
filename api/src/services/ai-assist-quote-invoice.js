'use strict';

const jwt = require('jsonwebtoken');
const approvalDeadline = require('./ai-assist-approval-deadline');
const { invoicesEnabled } = require('./ai-assist-invoice-access');
const { ObjectId } = require('mongodb');
const platform = require('./ask-posnic-platform.service');
const { currentSecret } = require('../db/tenant-context');
const { allowed } = require('./ai-assist-operator');
const { recordId } = require('./ask-posnic-action-identity');

function request(question) {
  const orderMatch = orders.request(question);
  if (orderMatch) return { orderMatch };
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:please|can you|could you) )+/i, '')
    .replace(/[.!?]+$/, '');
  const source =
    /^(?:convert|turn|change) (.+?) (?:in)?to (?:an? )?(?:draft )?invoice$/i.exec(text)?.[1] ||
    /^(?:create|make|prepare|generate) (?:an? )?(?:draft )?invoice (?:from|for|using) (.+)$/i.exec(
      text
    )?.[1] ||
    /^make (.+?) (?:an? )?invoice$/i.exec(text)?.[1] ||
    /^invoice (.+)$/i.exec(text)?.[1];
  if (!source) return null;
  const named = /^(?:(?:this|that|the|my) )?(?:quote|quotation)(?: #?(QUO-[\w-]+))?$/i.exec(source);
  return named || /^#?(QUO-[\w-]+)$/i.exec(source);
}

function reject(message, statusCode) {
  throw Object.assign(new Error(message), { statusCode });
}

async function authorize(req) {
  await require('./ai-assist-access').requireMode(req, 'write');
  const prefs = await platform.getPreferences(req);
  if (
    !allowed(req.user, 'sales', 'read') ||
    !allowed(req.user, 'sales', 'write') ||
    !prefs.allowed_actions.includes('sale_draft') ||
    !platform.capabilityAllowed(prefs, 'actions', req.user)
  )
    reject('Your account needs sales access and permission to prepare sales drafts.', 403);
  if (!invoicesEnabled(req.assistFeatureValues))
    reject('Enable Invoices for this outlet before creating an invoice.', 403);
  return prefs;
}

const orders = require('./ai-assist-order-invoice');
const previews = require('./ai-assist-invoice-conversion');
const audience = 'posnic-assist-quote-invoice';
const secret = () =>
  currentSecret('SESSION_SECRET', process.env.ASK_POSNIC_ACTION_SECRET || undefined);

async function prepare(req, match) {
  await authorize(req);
  const scope = platform.scope(req);
  if (match.orderMatch)
    return orders.prepare(req, match.orderMatch, (fields) =>
      jwt.sign({ ...scope, ...fields }, secret(), {
        algorithm: 'HS256',
        audience,
        expiresIn: '10m',
      })
    );
  const wall = { branch_id: new ObjectId(scope.branch_id), license: new ObjectId(scope.license) };
  let identity;
  if (match[1]) identity = { quote_id: match[1].toUpperCase() };
  else if (/^[a-f\d]{24}$/i.test(req.body.quote_context || ''))
    identity = { _id: new ObjectId(req.body.quote_context) };
  else {
    const last = await platform.previousAnswer(req, req.body.conversation_id);
    if (/^[a-f\d]{24}$/i.test(last?.quote_conversion_context || ''))
      identity = { _id: new ObjectId(last.quote_conversion_context) };
    else if (last?.quotation_draft_id)
      identity = { _id: recordId(last.quotation_draft_id, 0, 'quotes') };
  }
  const quotes = identity
    ? await req.db
        .collection('quotes')
        .find({ ...wall, ...identity })
        .limit(2)
        .toArray()
    : [];
  if (quotes.length !== 1)
    return {
      intent: 'receipt_help',
      needs_quote_number: true,
      answer: 'Which quotation should I use? Open it or reply with its quote number.',
    };
  const quote = quotes[0];
  if (quote.status === 'invoiced' && quote.invoice_id)
    return {
      intent: 'invoice_lookup',
      answer: 'This quotation already has an invoice.',
      invoice_id: String(quote.invoice_id),
      quote_conversion_context: String(quote._id),
    };
  if (!['draft', 'open', 'sent', 'accepted'].includes(quote.status))
    return {
      intent: 'receipt_help',
      answer: 'This quotation is closed. Choose an open or accepted quotation.',
    };
  const conversion = previews.review(req, 'quote', quote, quote);
  const token = jwt.sign(
    {
      ...scope,
      quote: String(quote._id),
      sourceDigest: previews.sourceDigest(quote),
      preview: previews.digest(conversion),
      version: String(quote.updated_date ? new Date(quote.updated_date).getTime() : ''),
    },
    secret(),
    { algorithm: 'HS256', audience, expiresIn: '10m' }
  );
  return {
    intent: 'quote_invoice_review',
    conversion,
    conversation_id: req.body.conversation_id,
    answer:
      'Create a draft invoice for ' +
      quote.quote_id +
      ' using its quoted items and total of ' +
      quote.total +
      ' in outlet currency?',
    invoice_review: token,
    quote_conversion_context: String(quote._id),
  };
}

async function confirm(req, res) {
  const prefs = await authorize(req);
  const verify = require('./ai-assist-verified-read').beforeWrite(req, prefs, invoicesEnabled);
  let review;
  try {
    review = jwt.verify(req.body.token, secret(), { algorithms: ['HS256'], audience });
  } catch {
    reject('Review the source document again before creating the invoice.', 400);
  }
  req.assistConversionClaim = {
    filter: approvalDeadline.filter(review),
    async verify() {
      await verify();
      if (!approvalDeadline.current(review))
        reject('Review the source document again before creating the invoice.', 409);
    },
  };
  const scope = platform.scope(req);
  if (Object.entries(scope).some(([key, value]) => review[key] !== value))
    reject('This review belongs to another operator or outlet.', 403);
  if (Object.hasOwn(req.body, 'conversion')) {
    if (!review.preview || previews.digest(req.body.conversion) !== review.preview)
      reject('Invoice details changed. Review the source document again.', 409);
    req.assistConversion = req.body.conversion;
  }
  if (review.order)
    return res.json({
      type: 'success',
      data: await previews.verified(req, await orders.confirm(req, review)),
    });
  req.params.quoteId = review.quote;
  req.assistQuoteVersion = review.version;
  req.assistQuoteDigest = review.sourceDigest;
  return require('../controllers/invoices.controller').fromQuote(req, res);
}

module.exports = { request, prepare, confirm };
