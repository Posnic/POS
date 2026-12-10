'use strict';
const { ObjectId } = require('mongodb');
const { isDeepStrictEqual } = require('node:util');
const Base = require('../models/base.model');
const access = require('./ai-assist-access');
const platform = require('./ask-posnic-platform.service');
const drafts = require('./ask-posnic-sale-draft.service');
const { chatLines } = require('./ai-assist-order-lines');
const { allowed } = require('../utils/mobile-pos-access');
const { computeLineTax } = require('./tax-engine');
const dashboard = require('../controllers/dashboard.controller');
const sales = require('../controllers/sales.controller');
const { getRequestDeviceId } = require('../utils/device-id.util');
const { REGISTER_STATUS } = require('../constants/registers.constants');
const fail = (message, statusCode = 400) => {
  throw Object.assign(new Error(message), { statusCode });
};

function parse(question) {
  const match = question
    .trim()
    .match(
      /^(?:(?:please|can you|could you|would you)\s+)*(?:(?:add|create|record|make|do|ring up)\s+(?:(?:a|one|new)\s+)?sales?(?:\s+(?:of|for))?|sell|ring up)\s+([\s\S]+?)(?:,\s*|\s+)(?:(?:and\s+)?(?:pay|paid|payment)\s+(?:in\s+|by\s+)?cash|(?:for|in|by|with)\s+cash|(?:and\s+)?cash\s+payment|cash)(?:\s+(?:done|over))?[.!?]?$/i
    );
  return match?.[1].trim() || null;
}
async function authorize(req) {
  await access.requireMode(req, 'write');
  if (req.assistAccess.restaurant) fail('Use KOT and settle the existing ticket.', 403);
  const prefs = await platform.getPreferences(req);
  if (
    !allowed(req.user, 'sales', 'write') ||
    !platform.capabilityAllowed(prefs, 'actions', req.user) ||
    !prefs.allowed_actions.includes('sale_draft')
  )
    fail('Your role cannot record sales through AI Assist.', 403);
}
async function snapshot(req, linesText) {
  const model = await dashboard.ensureContext(req),
    db = await Base.getDb();
  let draft;
  try {
    draft = await drafts.prepare(model, { lines_text: linesText }, true);
  } catch (error) {
    throw Object.assign(error, { statusCode: 400 });
  }
  const branch = await db.collection('branches').findOne(
    { _id: req.tenantContext.branchId, license: req.tenantContext.licenseId },
    {
      projection: {
        default_customer: 1,
        currency: 1,
        roundOff: 1,
        cash_register_enable: 1,
        register: 1,
      },
    }
  );
  let registerId = '';
  if (branch?.cash_register_enable !== false && branch?.register?.length) {
    const sessions = await db
      .collection('cashregister')
      .find(
        {
          license: req.tenantContext.licenseId,
          branch_id: req.tenantContext.branchId,
          current_user_id: req.user._id,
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
      fail('Open or resume your cash register on this device before recording a cash sale.');
    registerId = String(sessions[0]._id);
  }
  const customer =
    branch?.default_customer &&
    ObjectId.isValid(String(branch.default_customer)) &&
    (await db.collection('customers').findOne(
      {
        _id: new ObjectId(String(branch.default_customer)),
        license: req.tenantContext.licenseId,
        branch_id: req.tenantContext.branchId,
      },
      { projection: { name: 1, state: 1, country: 1, gst_number: 1, gst_type: 1 } }
    ));
  if (!customer)
    fail(
      'Choose a default walk-in customer for this outlet, or use New Sale to choose a customer.'
    );
  let amount = 0,
    tax = 0;
  for (const line of draft.lines) {
    const priced = computeLineTax({
      itemAmount: line.qty * line.unit_price,
      sellingPrice: line.unit_price,
      itemQuantity: line.qty,
      itemTax: line.tax_value,
      taxType: line.tax_type,
      discountAmount: line.discount_amount || 0,
      discountPercentage: line.discount_percentage || 0,
      gstAmount: 0,
    });
    if (priced.total < 0) fail('Check the discounted price for ' + line.item_name + '.');
    amount += priced.total;
    tax += priced.tax;
  }
  const total = branch.roundOff === true ? Math.round(amount) : Math.round(amount * 100) / 100;
  return {
    lines: draft.lines,
    total,
    tax: Math.round(tax * 100) / 100,
    currency: branch.currency || '',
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
  await authorize(req);
  return prepareReview(req, linesText, undefined, req.body?.review_id);
}
function revisionFilter(value) {
  if (value === undefined || value === 0) return { revision: { $exists: false } };
  if (!Number.isSafeInteger(value) || value < 1) fail('Invalid receipt revision.');
  return { revision: value };
}
async function prepareReview(req, linesText, quotedRupees, reviewId) {
  if (reviewId !== undefined && (typeof reviewId !== 'string' || !/^[a-f0-9]{24}$/i.test(reviewId)))
    fail('Invalid cash-sale review.');
  const bill = await snapshot(req, linesText);
  if (quotedRupees !== undefined) {
    if (!/^(?:INR|Rs\.?|₹)$/iu.test(bill.currency.trim()))
      fail('The stated price is in rupees. Check the currency of this outlet.');
    if (linesText.includes('\n') || bill.lines.length !== 1)
      fail('Give the unit price for one item at a time.');
    const line = bill.lines[0];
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
  const db = await Base.getDb(),
    reviews = db.collection('assist_cash_reviews');
  await reviews.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const _id = reviewId ? new ObjectId(reviewId) : new ObjectId();
  const draft = { bill, linesText, expires: new Date(Date.now() + 15 * 60000) };
  const session = access.session(req);
  let revision = 0;
  if (reviewId) {
    const filter = {
      _id,
      session,
      expires: { $gt: new Date() },
      started: { $exists: false },
      ...revisionFilter(req.body.revision),
    };
    const changed = await reviews.updateOne(filter, { $set: draft, $inc: { revision: 1 } });
    if (!changed.modifiedCount)
      fail('This receipt was changed, expired or already submitted. Review it again.', 409);
    revision = (req.body.revision || 0) + 1;
  } else await reviews.insertOne({ _id, session, ...draft });
  const items = bill.lines
    .map(
      (line) =>
        line.qty +
        ' × ' +
        line.item_name +
        ' @ ' +
        line.unit_price.toFixed(2) +
        (line.discount_amount
          ? ' (discount ' + line.discount_amount.toFixed(2) + ' each)'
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
      currency: bill.currency,
      total: bill.total,
      tax: bill.tax,
      lines: bill.lines.map(
        ({ item_id, item_name, qty, unit_price, discount_amount, discount_percentage }) => ({
          item_id,
          item_name,
          qty,
          unit_price,
          discount_amount,
          discount_percentage,
        })
      ),
    },
    answer:
      'Have you received the cash from ' +
      bill.customerName +
      '?\n' +
      items +
      '\nTotal ' +
      bill.currency +
      ' ' +
      bill.total.toFixed(2) +
      ' including tax ' +
      bill.tax.toFixed(2) +
      '.',
  };
  if (reviewId) {
    const lookup = { checkoutKey: 'assist-cash-' + reviewId };
    await db
      .collection('ask_posnic_conversations')
      .updateOne(
        { ...platform.scope(req), 'messages.payload.checkoutKey': lookup.checkoutKey },
        {
          $set: {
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
async function propose(req, question, orderText) {
  await authorize(req);
  const quoted = orderText.match(
    /(?:,\s*|\s+)(?:at\s+)?(?:₹|INR|Rs\.?)\s*(\d+(?:\.\d{1,2})?)\s+each$/iu
  );
  const linesText = await chatLines(req, quoted ? orderText.slice(0, quoted.index) : orderText, {
    deferChoices: true,
  });
  let review;
  try {
    review = await prepareReview(req, linesText, quoted ? Number(quoted[1]) : undefined);
  } catch (error) {
    if (error.picker) error.picker.quoted = quoted ? quoted[1] : null;
    throw error;
  }
  const { cash_review, answer, receipt_summary } = review;
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  const data = { intent: 'cash_sale_action', conversation_id, answer };
  await platform.saveMessage(req, conversation_id, 'assistant', {
    ...data,
    receipt_summary,
    checkoutKey: 'assist-cash-' + cash_review,
  });
  return { ...data, cash_review, receipt_summary };
}
async function confirm(req, res, next) {
  await authorize(req);
  if (!ObjectId.isValid(req.params.id)) fail('Invalid cash-sale review.');
  const db = await Base.getDb(),
    reviews = db.collection('assist_cash_reviews');
  const key = {
    _id: new ObjectId(req.params.id),
    session: access.session(req),
    expires: { $gt: new Date() },
  };
  Object.assign(key, revisionFilter(req.body?.revision));
  const review = await reviews.findOne(key);
  if (!review) fail('Cash-sale review expired or unavailable.', 403);
  const transaction = 'assist-cash-' + req.params.id;
  const existing = await db.collection('sales').findOne(
    {
      license: req.tenantContext.licenseId,
      branch_id: req.tenantContext.branchId,
      billing_transaction_id: transaction,
    },
    { projection: { sales_id: 1 } }
  );
  if (existing)
    return res.json({
      type: 'success',
      data: { sales_id: String(existing._id), sale_number: existing.sales_id, duplicate: true },
    });
  const bill = await snapshot(req, review.linesText);
  const previous = { ...review.bill };
  if (previous.line) {
    previous.lines = [previous.line];
    delete previous.line;
  }
  if (!isDeepStrictEqual(bill, previous))
    fail('Sale details changed. Ask again to review the current total.');
  const claimed = await reviews.updateOne(
    { ...key, started: { $exists: false } },
    { $set: { started: new Date() } }
  );
  if (!claimed.modifiedCount)
    fail('This checkout was already submitted. Check Sales History before starting another.', 409);
  req.createSalePayload = {
    billing_transaction_id: transaction,
    sales_total: bill.total,
    payment_mode: 'Cash',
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
  return sales.create(req, res, next);
}
async function search(req, res) {
  await authorize(req);
  const model = await dashboard.ensureContext(req);
  const choices = await drafts.searchChoices(
    model,
    await model.getCollection('items'),
    req.body?.query
  );
  return res.json({ type: 'success', data: { choices } });
}
module.exports = { parse, propose, preview, confirm, search };
