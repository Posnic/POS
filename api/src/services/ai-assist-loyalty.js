'use strict';

// Limit the report to a current wallet. Spending or changing points belongs to checkout.
const subject = '(?:(?:loyalty|reward|rewards|membership) )?points?(?: balance)?';
const byName = new RegExp(
  '^(?:(?:please |can you |show |check |get |find |tell |me |the |current |what is |how many )*)' +
    subject +
    ' (?:for|of|does|has) (?:customer |member )?(.+?)(?: have| has)?$',
  'i'
);
const possessive = new RegExp(
  "^(?:(?:please |show |check |me |what is |customer |member )*)(.+?)['’]s " + subject + '$',
  'i'
);
const unnamed =
  /^(?:(?:please|show|me|check|the|current|what about|how many|their|his|her|customer|customer['’]s|what is) )*(?:loyalty|reward|rewards|membership) points?(?: balance)?$/i;
const nameFirst = new RegExp(
  "^([\\p{L}][\\p{L} .’'-]{0,79}?) (?:has how many |how many |has |current )?(?:loyalty|rewards?|membership) points?(?: balance)?$",
  'iu'
);
const phoneEnding =
  /^(?:(?:(?:phone|mobile) )?(?:ending|ends|last four digits)(?: in| are)? )?(\d{4})$/i;
const unsupported =
  /\b(?:yesterday|last (?:week|month|year)|as of|before|after|between|since|transfer|deduct|add|adjust|redeem|spend|remove|delete|award|issue|send|expire|expiring)\b/i;

function parse(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  if (unsupported.test(text)) return null;
  if (unnamed.test(text)) return {};
  const name = (byName.exec(text) || possessive.exec(text) || nameFirst.exec(text))?.[1];
  if (!name) return null;
  const suffix = /^(.+?) (?:with )?phone ending (?:in )?(\d{4})$/i.exec(name);
  return suffix ? { name: suffix[1], digits: suffix[2] } : { name };
}

function canRead(req) {
  return (
    require('../controllers/loyalty.controller')._customerAccess(req, 'read') &&
    require('../utils/mobile-pos-access').allowed(req.user, 'customer', 'read')
  );
}

function follow(question, previous) {
  const text = question.trim().replace(/[?.!]+$/, '');
  if (previous?.intent === 'loyalty_points') {
    if (
      previous.awaiting_name &&
      /^[\p{L}][\p{L} .’'-]{0,79}$/u.test(text) &&
      !/\b(?:show|how|what|who|check|sale|sales|inventory|purchase|report|help|customer|cancel|stop|points|give|list|find|open|print|stock|today|yesterday)\b/i.test(
        text
      ) &&
      !unsupported.test(text)
    )
      return { name: text };
    const digits = phoneEnding.exec(text);
    if (digits && previous.match_name) return { name: previous.match_name, digits: digits[1] };
    if (/^(?:refresh|check again|what about now|and now)$/i.test(text) && previous.customer_id)
      return { id: previous.customer_id };
  }
  if (
    unnamed.test(text) &&
    ['customer_revenue', 'loyalty_points'].includes(previous?.intent) &&
    previous.customer_id
  )
    return { id: previous.customer_id };
}

function needsContext(question) {
  return (
    unnamed.test(question.trim().replace(/[?.!]+$/, '')) ||
    phoneEnding.test(question.trim().replace(/[?.!]+$/, '')) ||
    /^(?:refresh|check again|what about now|and now)[?.!]*$/i.test(question.trim())
  );
}

async function read(req, query) {
  const { ObjectId } = require('mongodb');
  const { customerFilter } = require('./ai-assist-largest-bill');
  const scope = { branch_id: String(req.tenantContext.branchId), as_of: new Date().toISOString() };
  const prompt = (answer) => ({ scope, answer, metrics: [] });
  if (!query?.id && !query?.name)
    return {
      ...prompt('Whose points should I check? Enter the customer’s full name.'),
      awaiting_name: true,
    };
  const identity = query.id ? { _id: new ObjectId(query.id) } : { name: query.name };
  if (query.digits) {
    if (!/^\d{4}$/.test(query.digits))
      return prompt('Enter the last four digits of the phone number.');
    identity.phone = { $regex: query.digits.split('').join('[ ().-]*') + '[ ().-]*$' };
  }
  const customers = await req.db
    .collection('customers')
    .find(await customerFilter(req.tenantContext, identity), { projection: { name: 1 } })
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (!customers.length)
    return query.digits
      ? {
          ...prompt(
            'Those digits did not match. Try the last four digits again or check the customer record.'
          ),
          match_name: query.name,
        }
      : {
          ...prompt(
            'No matching customer is available in this outlet. Check the name and try again.'
          ),
          awaiting_name: true,
        };
  if (customers.length > 1)
    return query.digits
      ? prompt(
          'More than one customer still matches. Check their records in Customers before choosing a wallet.'
        )
      : {
          ...prompt(
            'Several customers have this name. What are the last four digits of their phone number?'
          ),
          match_name: query.name,
        };
  const account = customers[0];
  const result = await require('../controllers/loyalty.controller').service.summary(
    account._id,
    req.tenantContext.branchId,
    { limit: 1 }
  );
  if (!result.status)
    return prompt('This customer is no longer available. Check their record in Customers.');
  const { balance, lifetime, tier, nextTier, enabled } = result.data;
  const answer =
    account.name + ' has ' + balance + (balance === 1 ? ' loyalty point.' : ' loyalty points.');
  const note = !enabled
    ? 'Loyalty is off at this outlet. This is the saved balance.'
    : nextTier
      ? nextTier.needs + ' more points to reach ' + nextTier.name + '.'
      : 'Highest configured tier reached.';
  return {
    scope,
    customer_id: String(account._id),
    answer,
    summary: answer,
    metrics: [],
    presentation: {
      version: 1,
      title: account.name + ' · Loyalty',
      columns: ['Account', 'Points'],
      rows: [],
      note,
      stats: [
        ['Points balance', balance],
        ['Lifetime earned', lifetime],
        ['Tier', tier],
        ['Loyalty', enabled ? 'On' : 'Off'],
      ],
    },
  };
}

module.exports = { parse, canRead, needsContext, follow, read, unsupported };
