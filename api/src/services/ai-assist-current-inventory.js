'use strict';

const ItemService = require('./item.service');
const platform = require('./ask-posnic-platform.service');
const { allowed } = require('./ai-assist-operator');

// Only an unqualified outlet snapshot. Named items, movement periods,
// valuation, stock cover and low-stock lists have their own workflows.
function matches(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .replace(/^(?:please |can you |could you )+/, '')
    .replace(/^wha tis /, 'what is ')
    .replace(/ (?:right now|now|currently)$/, '');
  return (
    /^(?:(?:show(?: me)?|check|give me|can i see|what(?:['’]?s| is)) )?(?:(?:the|our|my|this outlet['’]s) )?(?:current )?(?:inventory(?: levels?| summary| status)?|stock (?:levels?|summary|status))$/.test(
      text
    ) ||
    /^count (?:(?:my|our|the) )?(?:items|products|skus)$/.test(text) ||
    /^how many(?: (?:catalog|catalogue))? (?:items|products|skus) (?:do (?:i|we) have|are there)(?: (?:in (?:my|our|the) (?:catalog|catalogue)|at this (?:outlet|branch)))?$/.test(
      text
    )
  );
}

async function answer(req, preferences) {
  if (
    !allowed(req.user, 'item', 'read') ||
    !platform.capabilityAllowed(preferences, 'insights', req.user)
  )
    throw Object.assign(new Error('Item read access and AI Assist insights are required.'), {
      statusCode: 403,
    });
  const { branchId, licenseId } = req.tenantContext;
  const result = await new ItemService().getAllItems({
    branchId,
    licenseId,
    includeSummary: true,
    options: { limit: 1 },
  });
  if (!result.status || !result.data?.summary) throw new Error('Could not read current inventory.');
  const { total, low, out } = result.data.summary;
  return {
    intent: 'current_inventory',
    mode: 'direct',
    scope: { branch_id: String(branchId) },
    link: '#/items',
    answer: total
      ? total +
        ' catalog item' +
        (total === 1 ? '' : 's') +
        ' at this outlet.\n' +
        low +
        ' low on stock · ' +
        out +
        ' out of stock.'
      : 'The item catalog for this outlet is empty.',
  };
}
module.exports = { matches, answer };
