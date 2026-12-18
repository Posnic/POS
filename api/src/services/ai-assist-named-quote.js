'use strict';
const { allowed } = require('./ai-assist-operator');
const { customerFilter } = require('./ai-assist-largest-bill');

function parse(text) {
  const head = /^(?:(?:please|can you|could you)\s+)?(?:(?:make|create|draft|prepare|give me)\s+)?(?:a\s+)?(?:sales\s+)?(?:quotation|quote|estimate)\s+(.+?)\s*[?.!]?$/i.exec(text);
  if (!head || /\b(?:cash|payment|paid|print|checkout|convert|invoice|send|email|discount)\b/i.test(head[1])) return;
  const first = /^(?:for|to) (?:customer )?(.+?) (?:for|with|including|containing|of) (.+)$/i.exec(head[1]);
  const last = /^(?:(?:for|of) )?(.+?) (?:for|to) (?:customer )?(.+)$/i.exec(head[1]);
  if (!first && !last) {
    // A walk-in quote can contain the same basket as a named customer's.
    // Require an explicit quantity so help and history requests stay separate.
    const basket = head[1].replace(/^(?:for|of|with|including|containing)\s+/i, '');
    if (!/^\d+(?:\.\d{1,3})?(?:\s*[x×]\s+|\s+)/i.test(basket)) return;
    return {lines_text:quotationLines(basket)};
  }
  const [customer, items] = first && !/^\d/.test(first[1]) ? [first[1],first[2]] :
    last ? [last[2],last[1]] : [];
  if (!customer || customer.length > 200 || /^\d+\s/.test(customer)) return;
  return {name:customer.trim(),lines_text:quotationLines(items)};
}

function quotationLines(items) {
  const lines = items.split(/\s*(?:,|;|\band\b)\s*(?=\d+(?:\.\d{1,3})?(?:\s*[x×]\s+|\s+))/i).map(part => {
    const m = /^(\d+(?:\.\d{1,3})?)\s*(?:[x×]\s*|\s+)(.+)$/i.exec(part);
    return m ? m[1]+' x '+m[2] : '1 x '+part;
  });
  return lines.join('\n');
}

async function resolve(req, model, name) {
  if (!allowed(req.user,'customer','read') || req.user?.access?.customer?.read === false)
    throw Object.assign(new Error('Customer read access is required for a named quotation.'),{statusCode:403});
  const filter = await customerFilter(req.tenantContext,{name,del_status:{$nin:[true,1,'1']}});
  const records = await (await model.getCollection('customers')).find(filter,{projection:{name:1}})
    .collation({locale:'en',strength:2}).limit(2).toArray();
  if (records.length !== 1) throw new Error(records.length ?
    'Several customers have that name. Choose the customer in Quotations before saving.' :
    'No active customer matches that name. Check the full name in Customers.');
  return {customer_id:String(records[0]._id),customer_name:records[0].name};
}

module.exports = {parse, resolve};
