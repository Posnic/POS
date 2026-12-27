'use strict';
const { allowed } = require('./ai-assist-operator');
const { customerFilter } = require('./ai-assist-largest-bill');

function parse(text) {
  const head =
    /^(?:(?:please|can you|could you)\s+)?(?:(?:make|create|draft|prepare|give me)\s+)?(?:a\s+)?(?:sales\s+)?(?:quotation|quote|estimate)\s+(.+?)\s*[?.!]?$/i.exec(
      text
    );
  if (
    !head ||
    require('./ask-posnic-reorder.service').outletForecast(text) ||
    /\b(?:cash|payment|paid|print|checkout|convert|invoice|send|email|discount)\b/i.test(head[1])
  )
    return;
  // A customer placeholder supplies no sellable line. Keep it out of
  // catalog matching even if a product happens to share the same name.
  if (/^(?:for|to) (?:(?:a|the|this|an existing|a new|my) )?customer$/i.test(head[1]))
    return { needsCustomer: true };
  const first = /^(?:for|to) (?:customer )?(.+?) (?:for|with|including|containing|of) (.+)$/i.exec(
    head[1]
  );
  const last = /^(?:(?:for|of) )?(.+?) (?:for|to) (?:customer )?(.+)$/i.exec(head[1]);
  if (!first && !last) {
    const recipient = /^(?:for|to) customer (.{1,200})$/i.exec(head[1]);
    if (recipient) return { name: recipient[1].trim(), needsItems: true };
    // A walk-in quote can contain the same basket as a named customer's.
    // Require an explicit quantity so help and history requests stay separate.
    const basket = head[1].replace(/^(?:for|of|with|including|containing)\s+/i, '');
    if (!/^\d+(?:\.\d{1,3})?(?:\s*[x×]\s+|\s+)/i.test(basket)) return;
    return { lines_text: quotationLines(basket) };
  }
  const [customer, items] =
    first && !/^\d/.test(first[1]) ? [first[1], first[2]] : last ? [last[2], last[1]] : [];
  if (!customer || customer.length > 200 || /^\d+\s/.test(customer)) return;
  return { name: customer.trim(), lines_text: quotationLines(items) };
}

function quotationLines(items) {
  const lines = items
    .split(/\s*(?:,|;|\band\b)\s*(?=\d+(?:\.\d{1,3})?(?:\s*[x×]\s+|\s+))/i)
    .map((part) => {
      const m = /^(\d+(?:\.\d{1,3})?)\s*(?:[x×]\s*|\s+)(.+)$/i.exec(part);
      return m ? m[1] + ' x ' + m[2] : '1 x ' + part;
    });
  return lines.join('\n');
}

async function resolve(req, model, name) {
  if (!allowed(req.user, 'customer', 'read') || req.user?.access?.customer?.read === false)
    throw Object.assign(new Error('Customer read access is required for a named quotation.'), {
      statusCode: 403,
    });
  const filter = await customerFilter(req.tenantContext, {
    name,
    del_status: { $nin: [true, 1, '1'] },
  });
  const records = await (
    await model.getCollection('customers')
  )
    .find(filter, { projection: { name: 1 } })
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (records.length !== 1)
    throw new Error(
      records.length
        ? 'Several customers have that name. Choose the customer in Quotations before saving.'
        : 'No active customer matches that name. Check the full name in Customers.'
    );
  return { customer_id: String(records[0]._id), customer_name: records[0].name };
}

async function fromChat(req, question, allowName = false) {
  const quote = parse(question);
  if (quote || !req.body.conversation_id || req.body.cart_review) return quote;
  // A name alone can select a customer, but cannot create a review or sale.
  const nameOnly =
    allowName &&
    question.length <= 210 &&
    /^(?:customer\s+)?[\p{L}][\p{L}\p{M} .’'-]{0,199}$/iu.test(question) &&
    !/^(?:cancel|stop|no|not|yes|help|back|skip|clear|reset|undo|exit|close|discard|never mind|do not|don't)\b/i.test(
      question
    );
  // Reuse normal identity, pricing, review and approval handling.
  const counted = /^\d+(?:\.\d{1,3})?(?:\s*[x×]\s+|\s+)\S/.test(question);
  if (
    !counted &&
    !nameOnly &&
    (!/^(?:customer )?.{1,200}? (?:with|for|including|containing) \d+(?:\.\d{1,3})?(?:\s*[x×]\s+|\s+)/i.test(
      question
    ) ||
      /^(?:create|make|prepare|draft|sell|buy|add|record|show|find|remove|delete|refund|cancel|do not|don't|no|not)\b/i.test(
        question
      ))
  )
    return;
  const previous = await require('./ask-posnic-platform.service').previousAnswer(
    req,
    req.body.conversation_id,
    { requireLastMessage: true }
  );
  if (
    previous?.intent !== 'quotation_customer_prompt' ||
    previous.outlet_id !== String(req.tenantContext.branchId)
  )
    return;
  if (nameOnly && !previous.customer_id) {
    const name = question.replace(/^customer\s+/i, '').trim();
    // Unrelated questions still go through normal routing. Only treat a bare
    // name as a reply when the operator can see a matching local customer.
    if (
      !name ||
      /^customer$/i.test(name) ||
      !allowed(req.user, 'customer', 'read') ||
      req.user?.access?.customer?.read === false
    )
      return;
    const filter = await customerFilter(req.tenantContext, {
      name,
      del_status: { $nin: [true, 1, '1'] },
    });
    const match = await req.db
      .collection('customers')
      .findOne(filter, { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } });
    if (match) return { name, needsItems: true, expectedCustomer: String(match._id) };
    return;
  }
  if (counted && previous.customer_id && previous.customer_name) {
    const items = parse('Quotation for ' + question);
    if (items?.lines_text && !items.name)
      return { ...items, name: previous.customer_name, expectedCustomer: previous.customer_id };
    return;
  }
  const next = parse('Quotation for ' + question);
  if (next?.name) return next;
}

// History can span a rename or a customer moving to another outlet. A prior
// quotation is a snapshot. Do not attach it to a new owner of the same name.
function visibleInHistory(req, payload, { quoteNames }) {
  // Older anonymous drafts only carry the enclosing chat's outlet.
  if (
    !payload.outlet_id &&
    payload.intent === 'sale_draft_action' &&
    !payload.customer_id &&
    !payload.customer_name
  )
    return true;
  if (payload.outlet_id !== String(req.tenantContext.branchId)) return false;
  if (!payload.customer_id && !payload.customer_name) return true;
  return Boolean(
    payload.customer_name && quoteNames.get(payload.customer_id) === payload.customer_name
  );
}

module.exports = { parse, resolve, fromChat, visibleInHistory };
